"""
SaaS-сборщик РЕКЛАМЫ OZON ПО ТОВАРАМ → tenant.ozon_daily_sku_ad (+ пересчёт
tenant.ozon_daily_metrics.ad_* по product_id).

Источник: Performance API, async-отчёт POST /api/client/statistics с
groupBy=DATE → poll → download ZIP (CSV на кампанию, строки день×sku,
колонка «Расход, ₽, с НДС»). Доказано живой пробой 2026-08-21: суммы по
(кампания, день) сходятся с tenant.ozon_daily_campaign_ad до копейки на
закрытых днях; расходятся законно: текущий день (растёт), ретро-ревизии
(лечится lookback-окном), строки «Корректировка» без даты/sku (остаются
только в кампанийном итоге).

⚠️ Скачивание готового отчёта ТРЕБУЕТ Authorization: Bearer — без него 401.
⚠️ OAuth: JSON-тело (basic auth = 401, грабля 2026-08-02).
⚠️ Окно дат ≤60 дней, кампаний в отчёте ≤10, паузы ≥2с, 429 → 65с.
Без perf-creds — мягкий skip (как ozon_efficiency).
Кампании берём из tenant.ozon_daily_campaign_ad (их ведёт ozon_efficiency) —
отдельного похода в /api/client/campaign не нужно, и мы заведомо запрашиваем
только кампании, у которых в окне был расход.
"""
import os
import io
import re
import csv
import sys
import time
import hashlib
import zipfile
import requests
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db_pg

HOST = "https://api-performance.ozon.ru"
CHUNK_DAYS = 60          # >61 дня — HTTP 400 (грабля ozon_efficiency)
CHUNK_CAMPAIGNS = 10     # лимит кампаний на один async-отчёт
SLEEP = 2.0              # пауза между HTTP-запросами
SLEEP_429 = 65.0
POLL_SLEEP = 5.0
# ~10 минут на отчёт. Было 5 — первый плановый тик 2026-08-22 12:02 поймал
# partial: в дневной пик очередь отчётов Озона держит state=NOT_STARTED
# дольше 300с (вечерние бэкфиллы строились за десятки секунд). Потолок всего
# прогона считать как чанки × POLL_MAX×POLL_SLEEP против TimeoutStartSec=1h
# юнита — при ~6 чанках на кабинет 10 минут на отчёт уже впритык, выше не
# поднимать без пересмотра таймаута юнита.
POLL_MAX = 120
# Ночной тик (26.12.2026): 24.12 запущено ~80 кампаний → 9 отчётов вместо одного, а Ozon
# строит на кабинет по одному и ночью — до 14+ мин каждый; 25 и 26.12 тик убит по таймауту
# 1500 с, готовые отчёты терялись. Теперь: (1) отчёт сохраняется сразу; (2) ночью берём только
# кампании, где товарная сумма дня ≠ сумме кампании (вчерашний день и ретро-правки), полный
# пересбор 14 дней — вечером; (3) ждём отчёт дольше и сами останавливаемся до таймаута юнита
# (SAAS_COLLECTOR_TIMEOUT_SEC=5400, следующий тик main — 05:15).
POLL_MAX_NIGHT = 240
NIGHT_BUDGET_S = 55 * 60     # новые отчёты не заказываем позже; + ~28 мин на последний < 5400 с
# «Умный ритм»: наблюдения 2026-08-23 — дневные тики (05:15/09:00/12:00 MSK)
# стабильно упираются в таймаут воркера из-за структурно медленной дневной
# очереди async-отчётов Ozon (900с×2, потом даже 1500с), тогда как вечерний
# тик 17:00 проходит за ~10 мин (очередь к вечеру освобождается). Данные не
# теряются (lookback 14 дней), но каждый дневной тик жжёт ~25 минут и красит
# алерт впустую. Сервер работает в TZ=Europe/Moscow — datetime.now() уже даёт
# MSK (как и `yesterday` ниже в collect()), отдельного перевода не нужно.
SKIP_WINDOW_MSK = (4, 16)   # [4:00, 16:00) MSK — дневное окно медленной очереди
FORCE_RUN_KINDS = {"skuad"}  # ночной тик saas-sku-ad-night (03:30 MSK): окно и
                             # свежесть не смотрим — смысл тика в самом сборе.
                             # Догон таймера после простоя (Persistent=true)
                             # может попасть в SKIP_WINDOW_MSK — 06.09.2026 так
                             # и вышло, тик ушёл вхолостую. run_kind приходит
                             # из orchestrator._env_for_shop (SAAS_RUN_KIND).
STALE_FALLBACK_H = 26       # свежий РЕАЛЬНЫЙ ok старше этого — собираем несмотря
                             # на день. Страховка от вечных пропусков держится
                             # ТОЛЬКО если сам soft-skip не засчитывается себе же
                             # за «свежий ok» — см. rows_written IS NOT NULL в
                             # запросе ниже (без него, если вечерний тик тоже
                             # сорвётся, skip-прогон бесконечно продлевает себя
                             # самого — баг вскрыт ревью 2026-08-23, не запускался в проде)
# Переиспользование pending-отчёта между тиками (диагностика 2026-08-26:
# uuid ba1432a6 дошёл до state=OK за ~1182с — почти вдвое дольше окна поллинга
# POLL_MAX*POLL_SLEEP=600с; сборщик каждый тик заказывал НОВЫЙ отчёт и бросал
# почти готовый). Своей таблицы состояния у сборщика нет и заводить её через
# миграцию не нужно — ЖЕ механизм, что уже держит «умный ритм» выше
# (jobs.collector_runs, доступен сборщику только на SELECT — GRANT в
# 031_collector_runs.sql): при exit-коде 3 (PartialError) orchestrator._record_run
# (worker/orchestrator.py) пишет ПОСЛЕДНЮЮ строку стдаута/стдерр падения тика
# в jobs.collector_runs.error под ролью postgres (у сборщика такого доступа
# нет и не нужно). Поэтому pending-uuid не «сохраняется» отдельной записью —
# он ПРОСТО остаётся последним словом уже существующего PartialError-сообщения,
# а следующий тик вычитывает его оттуда через SELECT (тот же запрос, что и
# в SKIP_WINDOW_MSK ниже).
PENDING_TTL_H = 24           # старше — считаем протухшим, отчёт Ozon мог истечь
_PENDING_RE = re.compile(
    r"PENDING uuid=(?P<uuid>[0-9a-fA-F-]{20,36}) chunk=(?P<chunk>[0-9a-f]{12}) "
    r"created=(?P<created>\S+)")
_TOTAL_ROWS = ("всего", "итого")
_CORRECTION = "корректировка"
_DATE_DMY = re.compile(r"^(\d{2})\.(\d{2})\.(\d{4})$")


class PartialError(Exception):
    """Отчёт не собрался — кампании этого отчёта не трогаем (иначе DELETE снесёт больше,
    чем INSERT вернёт); уже сохранённые отчёты прогона остаются. Exit 3."""


def _num(s):
    try:
        return float(str(s or "0").replace("\xa0", "").replace(" ", "").replace(",", "."))
    except ValueError:
        return 0.0


def _norm_date(s):
    m = _DATE_DMY.match((s or "").strip())
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else None


def _request(method, url, token, *, body=None, params=None, stream_bytes=False):
    """HTTP с паузой и одним повтором на 429. Возвращает Response.
    Ошибки != 200 после повтора → PartialError (не пишем окно молча)."""
    for attempt in (1, 2):
        time.sleep(SLEEP)
        if method == "get":
            r = requests.get(url, headers={"Authorization": f"Bearer {token}"},
                             params=params, timeout=120)
        else:
            r = requests.post(url, headers={"Authorization": f"Bearer {token}"},
                              json=body or {}, timeout=120)
        if r.status_code == 429 and attempt == 1:
            print(f"  429 на {url[-40:]} — пауза {SLEEP_429}с", flush=True)
            time.sleep(SLEEP_429)
            continue
        return r
    return r


def _token():
    perf_id = os.environ.get("OZON_PERF_CLIENT_ID")
    perf_secret = os.environ.get("OZON_PERF_CLIENT_SECRET")
    if not (perf_id and perf_secret):
        return None
    tr = requests.post(HOST + "/api/client/token",
                       json={"client_id": perf_id, "client_secret": perf_secret,
                             "grant_type": "client_credentials"}, timeout=30)
    if tr.status_code != 200:
        print(f"  Performance token HTTP {tr.status_code}: {tr.text[:120]}", flush=True)
        return None
    return tr.json().get("access_token")


def _campaigns_in_window(since_s, to_s):
    rows = db_pg.query(
        "SELECT DISTINCT campaign_id FROM tenant.ozon_daily_campaign_ad "
        "WHERE date >= %s AND date <= %s AND spend > 0 ORDER BY campaign_id",
        (since_s, to_s))
    return [str(r["campaign_id"]) for r in rows]


def _campaigns_behind(since_s, to_s):
    """Кампании, у которых товарная разбивка дня не сходится с расходом кампании: сначала самые
    свежие дни и крупные суммы. Сюда же попадают ретро-правки Ozon и «Корректировки»."""
    rows = db_pg.query(
        "WITH c AS (SELECT campaign_id, date, SUM(spend)::numeric AS s FROM tenant.ozon_daily_campaign_ad "
        "           WHERE date >= %s AND date <= %s GROUP BY 1, 2), "
        "     k AS (SELECT campaign_id, date, SUM(spend) AS s FROM tenant.ozon_daily_sku_ad "
        "           WHERE date >= %s AND date <= %s GROUP BY 1, 2) "
        "SELECT campaign_id FROM c FULL JOIN k USING (campaign_id, date) "
        "WHERE ABS(COALESCE(c.s, 0) - COALESCE(k.s, 0)) > 0.01 "
        "GROUP BY campaign_id ORDER BY MAX(date) DESC, MAX(COALESCE(c.s, 0)) DESC, campaign_id",
        (since_s, to_s, since_s, to_s))
    return [str(r["campaign_id"]) for r in rows]


def _targets(campaigns, behind, night):
    """Очередь кампаний прогона: ночью — только отстающие, иначе все, отстающие первыми."""
    known = set(campaigns)
    first = [c for c in behind if c in known]
    return first if night else first + [c for c in campaigns if c not in set(first)]


def _chunk_key(campaign_ids, since_s, to_s):
    """Детерминированный короткий ключ чанка (дата-окно + набор кампаний) —
    им сверяем, что pending-отчёт из прошлого тика относится к ТОМУ ЖЕ
    запросу, а не к другому окну/чанку."""
    raw = f"{since_s}|{to_s}|{','.join(campaign_ids)}"
    return hashlib.sha1(raw.encode()).hexdigest()[:12]


def _pending_report(cid, chunk_key):
    """Последний партиальный тик этого сборщика для кабинета — читаем
    jobs.collector_runs.error (SELECT уже разрешён GRANT'ом 031, см.
    константы выше) и ищем маркер PENDING нашего chunk_key. Возвращает
    (uuid, created_at) или (None, None), если pending нет/протух/не тот чанк."""
    rows = db_pg.query(
        "SELECT error, finished_at FROM jobs.collector_runs "
        "WHERE collector = 'ozon_sku_ad' AND cabinet_id = %s AND status = 'partial' "
        "ORDER BY finished_at DESC LIMIT 1",
        (cid,))
    if not rows or not rows[0]["error"]:
        return None, None
    m = _PENDING_RE.search(rows[0]["error"])
    if not m or m.group("chunk") != chunk_key:
        return None, None
    try:
        created = datetime.fromisoformat(m.group("created"))
    except ValueError:
        return None, None
    age_h = (datetime.now(timezone.utc) - created).total_seconds() / 3600
    if age_h >= PENDING_TTL_H:
        return None, None
    return m.group("uuid"), created


def _download(link, token, campaign_ids):
    d = _request("get", link if link.startswith("http") else HOST + link, token)
    if d.status_code != 200:
        raise PartialError(f"download HTTP {d.status_code}")
    content = d.content
    if content[:2] != b"PK":
        # Один CSV без архива (одна кампания) — API так тоже умеет. Не-ZIP ответ
        # бывает только при одной кампании в запросе — имя восстанавливаем из
        # запрошенного списка, иначе _parse_member не извлечёт campaign_id и
        # кампания молча пропадёт.
        return [(f"{campaign_ids[0]}_single.csv", content.decode("utf-8-sig", errors="replace"))]
    zf = zipfile.ZipFile(io.BytesIO(content))
    return [(n, zf.read(n).decode("utf-8-sig", errors="replace")) for n in zf.namelist()]


def _fetch_report(token, campaign_ids, since_s, to_s, cid, poll_max=POLL_MAX):
    """(переиспользовать pending | create) → poll → download → список членов
    ZIP [(имя, текст)]. Любой сбой → PartialError; если отчёт остался
    незавершённым (ещё готовится / временная ошибка проверки статуса),
    PartialError несёт маркер `PENDING uuid=... chunk=... created=...`
    последней строкой — это то, что orchestrator._record_run запишет в
    jobs.collector_runs.error, и следующий тик подхватит его через
    _pending_report() вместо того чтобы заказывать новый отчёт заново."""
    chunk_key = _chunk_key(campaign_ids, since_s, to_s)
    uuid, created = _pending_report(cid, chunk_key)
    if uuid:
        age_s = (datetime.now(timezone.utc) - created).total_seconds()
        print(f"  чанк {chunk_key}: проверяю pending-отчёт {uuid} "
              f"(заказан {age_s:.0f}с назад на прошлом тике)", flush=True)
        p = _request("get", f"{HOST}/api/client/statistics/{uuid}", token)
        if p.status_code == 200:
            data = p.json() or {}
            state = (data.get("state") or "").upper()
            if state == "OK" and data.get("link"):
                print(f"  чанк {chunk_key}: pending-отчёт {uuid} готов — скачиваю", flush=True)
                return _download(data["link"], token, campaign_ids)
            if state not in ("ERROR", "FAILED"):
                # Ещё готовится — не поллим повторно (вежливость к API),
                # оставляем pending на следующий тик тем же uuid.
                raise PartialError(
                    f"отчёт {uuid} ещё готовится (state={state or '?'}) — "
                    f"PENDING uuid={uuid} chunk={chunk_key} "
                    f"created={created.isoformat(timespec='seconds')}")
            print(f"  отчёт {uuid} state={state} — закажу новый", flush=True)
        elif p.status_code == 404:
            print(f"  отчёт {uuid} 404 (истёк) — закажу новый", flush=True)
        else:
            # Транзиентная ошибка самой проверки статуса — не бросаем uuid,
            # тот же отчёт попробуем следующим тиком.
            raise PartialError(
                f"poll pending HTTP {p.status_code} — "
                f"PENDING uuid={uuid} chunk={chunk_key} "
                f"created={created.isoformat(timespec='seconds')}")
    # Pending нет (или протух/чужой чанк/ERROR/404) — заказываем новый отчёт.
    r = _request("post", HOST + "/api/client/statistics", token,
                 body={"campaigns": campaign_ids, "dateFrom": since_s,
                       "dateTo": to_s, "groupBy": "DATE"})
    if r.status_code != 200:
        raise PartialError(f"create HTTP {r.status_code}: {r.text[:120]}")
    uuid = (r.json() or {}).get("UUID")
    if not uuid:
        raise PartialError(f"create без UUID: {r.text[:120]}")
    created = datetime.now(timezone.utc)
    link = None
    for _ in range(poll_max):
        time.sleep(POLL_SLEEP)
        p = _request("get", f"{HOST}/api/client/statistics/{uuid}", token)
        if p.status_code != 200:
            raise PartialError(
                f"poll HTTP {p.status_code} — "
                f"PENDING uuid={uuid} chunk={chunk_key} "
                f"created={created.isoformat(timespec='seconds')}")
        data = p.json() or {}
        state = (data.get("state") or "").upper()
        if state == "OK":
            link = data.get("link")
            break
        if state in ("ERROR", "FAILED"):
            raise PartialError(f"отчёт {uuid} state={state}")
    if not link:
        raise PartialError(
            f"отчёт {uuid} не готов за {poll_max * POLL_SLEEP:.0f}с — "
            f"PENDING uuid={uuid} chunk={chunk_key} "
            f"created={created.isoformat(timespec='seconds')}")
    return _download(link, token, campaign_ids)


def _parse_member(name, text, sku_to_pid, counters):
    """CSV одной кампании → строки для upsert. campaign_id — из имени файла."""
    m = re.match(r"^(\d+)_", name)
    if not m:
        counters["bad_member"] += 1
        return []
    campaign_id = int(m.group(1))
    rows = list(csv.reader(io.StringIO(text), delimiter=";"))
    hdr_i = None
    for i, row in enumerate(rows[:5]):
        low = [c.strip().lower() for c in row]
        if "sku" in low and any("расход" in c for c in low):
            hdr_i = i
            break
    if hdr_i is None:
        counters["no_header"] += 1
        return []
    headers = [c.strip().lower() for c in rows[hdr_i]]
    def col(pred):
        for i, h in enumerate(headers):
            if pred(h):
                return i
        return None
    day_i = col(lambda h: h in ("день", "дата"))
    sku_i = col(lambda h: h == "sku")
    spend_i = col(lambda h: "расход" in h)
    views_i = col(lambda h: h == "показы")
    clicks_i = col(lambda h: h == "клики")
    sold_i = col(lambda h: h.startswith("продано товаров") and "модели" not in h)
    osum_i = col(lambda h: h.startswith("заказано на сумму"))
    if day_i is None or sku_i is None or spend_i is None:
        counters["no_header"] += 1
        return []
    out = []
    for row in rows[hdr_i + 1:]:
        if len(row) <= max(day_i, sku_i, spend_i):
            continue
        first = (row[0] or "").strip().lower()
        if first.startswith(_CORRECTION):
            counters["correction_sum"] += _num(row[spend_i])
            continue
        if any(first.startswith(t) for t in _TOTAL_ROWS):
            continue
        d = _norm_date(row[day_i])
        if not d:
            continue
        sku = (row[sku_i] or "").strip()
        if not sku:
            continue
        pid = sku_to_pid.get(sku)
        if pid is None:
            counters["unresolved_sku"] += 1
        out.append({
            "date": d, "campaign_id": campaign_id, "sku": sku, "product_id": pid,
            "spend": _num(row[spend_i]),
            "views": int(_num(row[views_i])) if views_i is not None and views_i < len(row) else None,
            "clicks": int(_num(row[clicks_i])) if clicks_i is not None and clicks_i < len(row) else None,
            "ordered_units": int(_num(row[sold_i])) if sold_i is not None and sold_i < len(row) else None,
            "ordered_amount": _num(row[osum_i]) if osum_i is not None and osum_i < len(row) else None,
        })
    return out


def _sku_map():
    rows = db_pg.query(
        "SELECT fbo_sku, product_id FROM tenant.ozon_products WHERE fbo_sku IS NOT NULL", ())
    return {str(r["fbo_sku"]): r["product_id"] for r in rows}


def collect(since=None, to=None):
    print("[ozon_sku_ad] реклама Ozon по товарам", flush=True)
    db_pg.init()
    cid = db_pg._cabinet_id()
    # «Умный ритм» (см. константы выше): в дневном окне и при свежем успешном
    # прогоне — мягкий skip, вечерний тик и так соберёт актуальные данные.
    now_msk = datetime.now()
    run_kind = os.getenv("SAAS_RUN_KIND", "")
    night = run_kind in FORCE_RUN_KINDS
    t0 = time.monotonic()
    if night:
        print(f"[ozon_sku_ad] тик {run_kind}: принудительный сбор, "
              f"дневное окно очереди не учитываем", flush=True)
    elif SKIP_WINDOW_MSK[0] <= now_msk.hour < SKIP_WINDOW_MSK[1]:
        # rows_written IS NOT NULL — отсекает сам soft-skip: реальный сбор всегда
        # печатает ##OBS (rows_written заполняется оркестратором из маркера),
        # skip-прогон ##OBS не печатает → rows_written NULL. Без этого фильтра
        # soft-skip засчитывал бы себя за «свежий ok» и продлевал сам себя
        # бесконечно, если вечерний тик тоже сорвётся.
        rows = db_pg.query(
            "SELECT max(finished_at) AS t FROM jobs.collector_runs "
            "WHERE collector = 'ozon_sku_ad' AND status = 'ok' "
            "AND rows_written IS NOT NULL AND cabinet_id = %s",
            (cid,))
        last_ok = rows[0]["t"] if rows else None
        if last_ok is not None:
            age_h = (datetime.now(timezone.utc) - last_ok).total_seconds() / 3600
            if age_h < STALE_FALLBACK_H:
                msk_tz = timezone(timedelta(hours=3))
                when = last_ok.astimezone(msk_tz).strftime("%Y-%m-%d %H:%M MSK")
                print(f"[ozon_sku_ad] дневное окно очереди Ozon и свежий ok "
                      f"({when}) — пропуск тика (вечерний соберёт)", flush=True)
                return 0
    yesterday = datetime.now() - timedelta(days=1)
    if to is None or to > yesterday:
        to = yesterday          # текущий день не пишем — растёт внутри дня
    if since is None:
        since = datetime.now() - timedelta(days=14)
    # Пол окна: ретро-ревизии закрытых дней доказаны пробой 2026-08-21;
    # расписание передаёт узкое окно, без пола ревизии молча замрут — грабля
    # F2 ozon_accruals.
    since = min(since, datetime.now() - timedelta(days=14))
    token = _token()
    if not token:
        print("  Performance credentials нет/токен не получен — skip "
              "(товарная реклама не обновится в этом прогоне)", flush=True)
        return 0
    sku_to_pid = _sku_map()
    counters = {"bad_member": 0, "no_header": 0, "unresolved_sku": 0, "correction_sum": 0.0}
    n = m = 0
    win_start = since
    while win_start <= to:
        win_end = min(win_start + timedelta(days=CHUNK_DAYS - 1), to)
        s, e = win_start.strftime("%Y-%m-%d"), win_end.strftime("%Y-%m-%d")
        campaigns = _campaigns_in_window(s, e)
        targets = _targets(campaigns, _campaigns_behind(s, e), night)
        chunks = [targets[i:i + CHUNK_CAMPAIGNS] for i in range(0, len(targets), CHUNK_CAMPAIGNS)]
        print(f"  окно {s}..{e}: кампаний со spend>0: {len(campaigns)}, "
              f"берём {len(targets)} ({len(chunks)} отчётов)", flush=True)
        for done, chunk in enumerate(chunks):
            progress = f"сохранено отчётов {done} из {len(chunks)}"
            if night and time.monotonic() - t0 > NIGHT_BUDGET_S:
                raise PartialError(f"время тика вышло, {progress}, остальное — следующий тик")
            try:
                members = _fetch_report(token, chunk, s, e, cid, POLL_MAX_NIGHT if night else POLL_MAX)
            except PartialError as ex:
                raise PartialError(f"{progress}; {ex}") from ex
            rows = []
            for name, text in members:
                rows.extend(_parse_member(name, text, sku_to_pid, counters))
            # Потеря целой кампании (bad_member) не должна коммититься молча.
            if counters["bad_member"] > 0:
                raise PartialError(f"{counters['bad_member']} членов отчёта без campaign_id в имени — "
                                   f"отчёт не пишем, {progress}")
            n += db_pg.upsert_ozon_sku_ad_many(rows, s, e, chunk)
            m = db_pg.recompute_ozon_daily_ad(s, e)
            print(f"  отчёт {done + 1}/{len(chunks)}: строк {len(rows)}, "
                  f"{time.monotonic() - t0:.0f}с от начала", flush=True)
        db_pg.drop_ozon_sku_ad_other_campaigns(s, e, campaigns)
        m = db_pg.recompute_ozon_daily_ad(s, e)
        win_start = win_end + timedelta(days=1)
    since_s, to_s = since.strftime("%Y-%m-%d"), to.strftime("%Y-%m-%d")
    # Видимые счётчики — не молчим (урок «молчаливое падение очистки»).
    if counters["unresolved_sku"]:
        print(f"  ⚠️ sku без товара в каталоге: {counters['unresolved_sku']} строк "
              f"(spend остаётся в сыром слое и кабинетном итоге)", flush=True)
    if counters["no_header"] or counters["bad_member"]:
        print(f"  ⚠️ членов ZIP без разбора: no_header={counters['no_header']} "
              f"bad_member={counters['bad_member']}", flush=True)
    if counters["correction_sum"]:
        print(f"  «Корректировка» (без даты/sku, в товары не пишется): "
              f"{counters['correction_sum']:.2f} ₽", flush=True)
    print(f"[ozon_sku_ad] записано строк {n}, товар-дней пересчитано {m}", flush=True)
    print(f"##OBS rows={n} from={since_s} to={to_s}", flush=True)
    return n


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    os.environ["NO_PROXY"] = "*"
    s = sys.argv[1] if len(sys.argv) > 1 else None
    t = sys.argv[2] if len(sys.argv) > 2 else None
    try:
        collect(datetime.fromisoformat(s) if s else None,
                datetime.fromisoformat(t) if t else None)
    except PartialError as e:
        print(f"[ozon_sku_ad] PARTIAL: {e}", flush=True)
        sys.exit(3)
