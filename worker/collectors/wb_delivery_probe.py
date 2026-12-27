"""Сборщик карты доставки WB: обещанный витриной срок доставки по 12 точкам × активные товары
с остатком на WB × размеры → tenant.wb_delivery_probe (миграция 094). Раз в сутки (таймер
saas-wb-delivery 04:30, режим `run_saas_collect.sh wbdelivery`).

Exit: 0 ok · 3 partial (точка заблокирована антиботом / товар не вернулся) · 1 ошибка
(WB поменял форму ответа; антибот не пустил ни на одну точку — последняя строка stderr
`WB_SITE_BLOCKED: …`). Запись — одна транзакция на точку ПОСЛЕ всех сетевых вызовов точки;
повтор за день перезаписывает точку.
SAAS_PROBE=1 — печать сводки по точкам без записи.
Спека docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md.
"""
import os
import statistics
import sys
import time
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wb_delivery_core import WbShapeError, missing_nms, parse_card  # noqa: E402,F401
from wb_site_client import BATCH, WbSiteBlocked, WbSiteClient  # noqa: E402

MSK = timezone(timedelta(hours=3))


def run(client_factory, points, nm_ids, day, writer, batch=BATCH):
    """Ядро прогона: по точкам → fetch_cards пакетами → parse_card → writer(day, code, rows).
    WbSiteBlocked на точке — точка пропущена (итог 3); не снята ни одна точка — WbSiteBlocked наружу.
    WbShapeError — наружу (точка не пишется). Возвращает exit-код 0/3."""
    if not nm_ids or not points:
        print(f"нечего замерять: товаров {len(nm_ids)}, точек {len(points)}")
        return 0
    chunks = [nm_ids[i:i + batch] for i in range(0, len(nm_ids), batch)]
    rc, done, blocked = 0, 0, []
    with client_factory() as cl:
        for pt in points:
            rows, missing = [], set()
            try:
                for ch in chunks:
                    resp = cl.fetch_cards(pt["dest"], ch)
                    rows += parse_card(resp, set(ch))
                    missing |= missing_nms(resp, set(ch))
            except WbSiteBlocked as e:
                print(f"[{pt['code']}] витрина не отдала карточку: {e} — точка пропущена")
                blocked.append(f"{pt['code']}: {e}")
                rc = 3
                continue
            if missing:
                print(f"[{pt['code']}] не вернулись товары: {sorted(missing)}")
                rc = 3
            writer(day, pt["code"], rows)
            done += 1
    if done == 0 and blocked:
        raise WbSiteBlocked("; ".join(blocked))
    return rc


def _summary_writer(day, code, rows):
    hrs = [r["hours"] for r in rows if r["in_stock"]]
    med = statistics.median(hrs) if hrs else None
    print(f"[{code}] {day}: строк {len(rows)}, в наличии {len(hrs)}, медиана {med} ч")


def main():
    import db_pg
    probe = os.environ.get("SAAS_PROBE") == "1"
    day = datetime.now(MSK).date().isoformat()
    nm_ids = db_pg.wb_delivery_targets()
    points = db_pg.wb_geo_points()
    # Второй тик таймера (07:45, 26.12.2026) — страховка от разового отказа витрины ночью:
    # все точки за сегодня уже сняты → выходим. Ручной запуск (--run-kind manual) переснимает.
    if not probe and os.environ.get("SAAS_RUN_KIND") == "wbdelivery" and points \
            and db_pg.wb_delivery_points_done(day) >= len(points):
        print(f"карта доставки WB: {day} уже снята по всем {len(points)} точкам — пропуск")
        return 0
    print(f"карта доставки WB: {day}, товаров {len(nm_ids)}, точек {len(points)}{' (PROBE, без записи)' if probe else ''}")
    total = {"rows": 0}

    def writer(d, code, rows):
        _summary_writer(d, code, rows)
        if not probe:
            total["rows"] += db_pg.replace_wb_delivery_point(d, code, rows)

    t0 = time.monotonic()
    try:
        rc = run(lambda: WbSiteClient(nm_ids[0]), points, nm_ids, day, writer)
    except WbSiteBlocked as e:
        print(f"WB_SITE_BLOCKED: {e}", file=sys.stderr)
        return 1
    except WbShapeError as e:
        print(f"WB поменял форму ответа витрины: {e}", file=sys.stderr)
        return 1
    print(f"записано строк: {total['rows']}, за {time.monotonic() - t0:.0f} с, exit {rc}")
    print(f"##OBS rows={total['rows']} from={day} to={day}")
    return rc


if __name__ == "__main__":
    sys.exit(main())
