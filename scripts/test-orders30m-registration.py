#!/usr/bin/env python3
"""Гард 30-минутного тика заказов WB (режим orders30m, 2026-12-24): run_saas_collect.sh
(блок case исполняется с фейками, не читается текстом), общий flock с main, systemd,
CHECK run_kind, алерты/авторазбор, мягкий partial wb_orders только в orders30m.
Сеть и БД не нужны. Запуск: python3 scripts/test-orders30m-registration.py"""
import ast, os, re, subprocess, sys, tempfile
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCK = "/run/lock/saas-wb-orders.lock"
failed = 0


def check(name, cond, detail=""):
    global failed
    print(f"{'PASS' if cond else 'FAIL'}  {name}{'' if cond else '  ' + str(detail)}")
    if not cond:
        failed += 1


def read(p):
    with open(os.path.join(ROOT, p), encoding="utf-8") as f:
        return f.read()


# 1. run_saas_collect.sh — исполнением блока case.
sh = read("worker/run_saas_collect.sh")
block = sh[sh.index("# Списки сборщиков по группам."):sh.index("# Диапазон дат")]


def run_mode(mode, extra_env=None):
    script = (f"MODE={mode}\nDAYS_FROM=\nDAYS_TO_ARG=\nDAYS_TO=0\nLOCK=\n" + block +
              '\necho "COLLECTORS=$COLLECTORS"; echo "DAYS_FROM=$DAYS_FROM"; echo "DAYS_TO=$DAYS_TO";'
              ' echo "LOCK=$LOCK"; echo "TMO=${SAAS_COLLECTOR_TIMEOUT_SEC:-unset}"; echo "PY=${PY:-unset}"\n')
    with tempfile.NamedTemporaryFile("w", suffix=".sh", delete=False) as f:
        f.write(script)
    env = {k: v for k, v in os.environ.items() if k != "SAAS_COLLECTOR_TIMEOUT_SEC"}
    env.update(extra_env or {})
    r = subprocess.run(["bash", f.name], capture_output=True, text=True, env=env)
    os.unlink(f.name)
    return r, dict(line.split("=", 1) for line in r.stdout.strip().splitlines() if "=" in line)


r, v = run_mode("orders30m")
check("orders30m: режим известен (exit 0)", r.returncode == 0, r.stderr)
check("orders30m: заказы и реклама обеих площадок", v.get("COLLECTORS") == "wb_orders,ozon_orders,wb_ads,ozon_efficiency", v)
check("orders30m: окно вчера..сегодня", (v.get("DAYS_FROM"), v.get("DAYS_TO")) == ("1", "0"), v)
check("orders30m: замок без ожидания, код 75", v.get("LOCK") == f"flock -n -E 75 {LOCK}", v)
check("orders30m: таймаут сборщика 600 с по умолчанию", v.get("TMO") == "600", v)
check("orders30m: прежний интерпретатор воркера (не .venv-cabinet)", v.get("PY") == "unset", v)
r, v = run_mode("orders30m", {"SAAS_COLLECTOR_TIMEOUT_SEC": "300"})
check("orders30m: таймаут из юнита не перетирается", v.get("TMO") == "300", v)
r, v = run_mode("main")
check("main: ждёт тот же замок до 30 мин", v.get("LOCK") == f"flock -w 1800 -E 75 {LOCK}", v)
check("main: wb_orders на месте", "wb_orders" in v.get("COLLECTORS", "").split(","), v)
check("main: окно −2..сегодня", (v.get("DAYS_FROM"), v.get("DAYS_TO")) == ("2", "0"), v)
r, v = run_mode("metrics30m")
check("metrics30m: замка нет (в supplier/orders не ходит)", v.get("LOCK") == "", v)
check("подсказка неизвестного режима содержит orders30m", "|orders30m)" in sh)
check("пропуск по замку пишется в лог", 'пропуск: замок' in sh)

# 2. Реальный flock: занятый замок → orders30m сразу 75, main ждёт.
with tempfile.TemporaryDirectory() as d:
    lk = os.path.join(d, "l.lock")
    holder = subprocess.Popen(["flock", lk, "sleep", "3"])
    import time; time.sleep(0.3)
    t0 = time.time()
    r = subprocess.run(["flock", "-n", "-E", "75", lk, "true"])
    check("flock -n -E 75 при занятом замке → 75 сразу", r.returncode == 75 and time.time() - t0 < 1, r.returncode)
    r = subprocess.run(["flock", "-w", "10", "-E", "75", lk, "true"])
    check("flock -w дожидается освобождения → 0", r.returncode == 0, r.returncode)
    holder.wait()

# 3. Оркестратор (AST).
src = read("worker/orchestrator.py")
tree = ast.parse(src)
lits = {}
for node in ast.walk(tree):
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
        try:
            lits[node.targets[0].id] = ast.literal_eval(node.value)
        except Exception:  # noqa: BLE001
            pass
check("WB_COLLECTORS содержит wb_orders", "wb_orders" in lits.get("WB_COLLECTORS", []))
check("SOFT_PARTIAL_BY_KIND = {orders30m: {wb_orders, ozon_orders}}",
      lits.get("SOFT_PARTIAL_BY_KIND") == {"orders30m": {"wb_orders", "ozon_orders", "wb_ads"}},
      lits.get("SOFT_PARTIAL_BY_KIND"))
check("ozon_orders в OZON_COLLECTORS", "ozon_orders" in lits.get("OZON_COLLECTORS", []))
check("ozon_orders НЕ в глобальном SOFT_PARTIAL_COLLECTORS", "ozon_orders" not in lits.get("SOFT_PARTIAL_COLLECTORS", set()))
check("wb_orders НЕ в глобальном SOFT_PARTIAL_COLLECTORS", "wb_orders" not in lits.get("SOFT_PARTIAL_COLLECTORS", set()))
check("ветка partial зовёт _soft_partial", "if coll in CABINET_COLLECTORS or _soft_partial(coll):" in src)
check("--run-kind: orders30m в подсказке", "|orders30m)" in src)

# 4. wb_orders: exit 3 только в orders30m.
wo = read("worker/collectors/wb_orders.py")
check("wb_orders: FAST_RUN_KIND = orders30m", 'FAST_RUN_KIND = "orders30m"' in wo)
check("wb_orders: вне orders30m — raise (красный)",
      re.search(r'except TransientFetchError as e:\s*\n\s*if os\.getenv\("SAAS_RUN_KIND"\) != FAST_RUN_KIND:\s*\n\s*raise', wo)
      is not None)
check("wb_orders: в orders30m — sys.exit(3)", "sys.exit(3)" in wo)

# 4б. ozon_orders: быстрый режим (25.12.2026) — узкое окно, без досбора, exit 3 только тут.
oo = read("worker/collectors/ozon_orders.py")
check("ozon_orders: FAST_RUN_KIND = orders30m", 'FAST_RUN_KIND = "orders30m"' in oo)
check("ozon_orders: досбор незавершённых пропускается в быстром тике",
      re.search(r"if fast:\s*\n\s*print\([^\n]*пропущен[^\n]*\n\s*else:\s*\n\s*written \+= refresh_stale", oo) is not None)
check("ozon_orders: вне быстрого тика или не временная ошибка — raise",
      "if not (_fast() and _is_transient(e)):\n            raise" in oo)
# Поведение классификатора ошибок — импортом модуля (без сети/БД).
sys.path.insert(0, os.path.join(ROOT, "worker", "collectors")); sys.path.insert(0, os.path.join(ROOT, "worker"))
import ozon_orders as _oo, requests as _rq
check("ozon_orders: исчерпанные попытки — временная", _oo._is_transient(_oo.OzonError("Исчерпаны попытки запроса /v3/x: 429")))
check("ozon_orders: 403 ключа — НЕ временная", not _oo._is_transient(_oo.OzonError("Ozon API 403 [7]: Api-Key is missing")))
check("ozon_orders: обрыв сети — временная", _oo._is_transient(_rq.ConnectionError("reset")))
check("ozon_orders: прочее исключение — НЕ временная", not _oo._is_transient(ValueError("bug")))

# 4в. wb_ads (25.12.2026 вечер): в быстром тике — только кампании, способные тратить в окне.
import wb_ads as _wa
G = [{"status": 7, "advert_list": [{"advertId": 1, "changeTime": "2025-08-01T10:00:00+03:00"},
                                   {"advertId": 2, "changeTime": "2026-12-25T10:54:57+03:00"}]},
     {"status": 11, "advert_list": [{"advertId": 3, "changeTime": "2026-01-01T00:00:00+03:00"}]},
     {"status": 9, "advert_list": [{"advertId": 4}]}]
check("wb_ads: быстрый тик — пауза/идут + изменённые с начала окна", _wa.select_ids(G, "2026-12-24", True) == [2, 3, 4])
check("wb_ads: вне быстрого тика — все кампании", _wa.select_ids(G, "2026-12-24", False) == [1, 2, 3, 4])
check("wb_ads: FAST_RUN_KIND = orders30m", _wa.FAST_RUN_KIND == "orders30m")

# 5. Миграция 097.
mig = read("db/migrations/097_collector_runs_orders30m.sql")
chk = re.search(r"collector_runs_run_kind_check CHECK \(run_kind IN\s*\(([^)]*)\)", mig)
kinds = {k.strip().strip("'") for k in chk.group(1).split(",")} if chk else set()
check("097: CHECK run_kind = прежний список + orders30m",
      {"main", "stocks", "metrics30m", "references", "backfill", "systemd", "manual", "skuad", "fbsstatus",
       "cabinet", "wbdelivery", "orders30m"} == kinds, kinds)

# 6. systemd.
svc = read("deploy/systemd/saas-orders30m.service")
tmr = read("deploy/systemd/saas-orders30m.timer")
check("service зовёт режим orders30m", "run_saas_collect.sh orders30m" in svc)
check("service: OnFailure", "OnFailure=saas-failure@%n.service" in svc)
check("service: SuccessExitStatus=75 (пропуск по замку)", "SuccessExitStatus=75" in svc)
check("service: TZ=Europe/Moscow", "TZ=Europe/Moscow" in svc)
check("timer: :10 и :40", "OnCalendar=*:10/30" in tmr, tmr)
check("saas-worker.service БЕЗ SuccessExitStatus=75 (таймаут замка у main — сбой)",
      "SuccessExitStatus=75" not in read("deploy/systemd/saas-worker.service"))

# 7. Алерты и авторазбор знают юнит/режим.
ops = read("lib/opsAlerts.js")
check("opsAlerts: порог свежести orders30m", re.search(r"orders30m:\s*2 \* 3600 \* 1000", ops) is not None)
check("opsAlerts: юнит → orders30m", "'saas-orders30m.service': 'orders30m'" in ops)
check("triage_core: юнит → orders30m", '"unit:saas-orders30m.service": "orders30m"' in read("worker/triage_core.py"))

print("FAILED" if failed else "ALL PASS", failed)
sys.exit(1 if failed else 0)
