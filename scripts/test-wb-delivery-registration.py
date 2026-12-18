#!/usr/bin/env python3
"""Гард регистрации сборщика карты доставки WB (wb_delivery_probe): оркестратор И
run_saas_collect.sh И systemd И CHECK run_kind (урок 2026-08-15: регистрация в одном месте —
недостаточно). Блок case shell-скрипта исполняется с фейками, не читается текстом.
Запуск: python3 scripts/test-wb-delivery-registration.py"""
import ast, os, re, subprocess, sys, tempfile
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COLL = "wb_delivery_probe"
failed = 0


def check(name, cond, detail=""):
    global failed
    print(f"{'PASS' if cond else 'FAIL'}  {name}{'' if cond else '  ' + str(detail)}")
    if not cond:
        failed += 1


def read(p):
    with open(os.path.join(ROOT, p), encoding="utf-8") as f:
        return f.read()


# 1. Оркестратор (AST, без импорта).
src = read("worker/orchestrator.py")
tree = ast.parse(src)
lists = {}
for node in ast.walk(tree):
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
        try:
            lists[node.targets[0].id] = ast.literal_eval(node.value)
        except Exception:  # noqa: BLE001 — не литерал, пропускаем
            pass
check("WB_COLLECTORS содержит wb_delivery_probe", COLL in lists.get("WB_COLLECTORS", []), lists.get("WB_COLLECTORS"))
check("SITE_COLLECTORS = [wb_delivery_probe]", lists.get("SITE_COLLECTORS") == [COLL], lists.get("SITE_COLLECTORS"))
m = re.search(r'SAAS_PAUSE_EXEMPT",\s*"([^"]+)"', src)
check("PAUSE_EXEMPT по умолчанию включает wb_delivery_probe", m and COLL in m.group(1).split(","), m and m.group(1))


def fn_src(name):
    fn = next((n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == name), None)
    return ast.get_source_segment(src, fn) if fn else ""


cfm = fn_src("_collectors_for_marketplaces")
check("_collectors_for_marketplaces: WB-ветка без SITE_COLLECTORS (не в --all/онбординге)",
      "not in SITE_COLLECTORS" in cfm and "out += WB_COLLECTORS\n" not in cfm, cfm)
run_one = fn_src("_run_one")
check("_run_one: проверка WB_TOKEN пропускается для одних SITE_COLLECTORS",
      re.search(r"needs_wb_token\s*=\s*any\(c not in SITE_COLLECTORS", run_one) is not None
      and 'mp == "wb" and needs_wb_token and not env.get("WB_TOKEN")' in run_one, "")
check("_run_one: mark_ok ключа не от одних SITE_COLLECTORS (сборщик витрины ключ не проверяет)",
      re.search(r"elif ok and any\(c not in SITE_COLLECTORS for c in ok\):(\s*\n\s*#[^\n]*)*\s*\n\s*shop_auth\.mark_ok", run_one) is not None
      and re.search(r"elif ok:\s*\n\s*shop_auth\.mark_ok", run_one) is None, "")
main_src = fn_src("main")
check("--run-kind: wbdelivery в подсказке", "wbdelivery" in main_src)

# 2. run_saas_collect.sh: режим wbdelivery исполнением блока case.
sh = read("worker/run_saas_collect.sh")
main_list = re.search(r'^MAIN_COLLECTORS="([^"]*)"', sh, re.M).group(1).split(",")
check("wb_delivery_probe НЕ в MAIN_COLLECTORS", COLL not in main_list)
block = sh[sh.index("# Списки сборщиков по группам."):sh.index("# Диапазон дат")]
script = ("MODE=wbdelivery\nDAYS_FROM=\nDAYS_TO_ARG=\nDAYS_TO=0\n" + block +
          '\necho "COLLECTORS=$COLLECTORS"; echo "DAYS_FROM=$DAYS_FROM"; echo "DAYS_TO=$DAYS_TO"; echo "PY=$PY";'
          ' echo "DISPLAY=$DISPLAY"; echo "HTTP_PROXY=${HTTP_PROXY:-unset}"; echo "LOCK=$LOCK"\n')
with tempfile.NamedTemporaryFile("w", suffix=".sh", delete=False) as f:
    f.write(script)
r = subprocess.run(["bash", f.name], capture_output=True, text=True,
                   env={**os.environ, "HTTP_PROXY": "http://user:pw@proxy:3128"})
vals = dict(line.split("=", 1) for line in r.stdout.strip().splitlines() if "=" in line)
check("wbdelivery: режим известен (exit 0)", r.returncode == 0, r.stderr)
check("wbdelivery: COLLECTORS=wb_delivery_probe", vals.get("COLLECTORS") == COLL, vals)
check("wbdelivery: окно сегодня", (vals.get("DAYS_FROM"), vals.get("DAYS_TO")) == ("0", "0"), vals)
check("wbdelivery: интерпретатор .venv-cabinet", vals.get("PY", "").endswith("worker/.venv-cabinet/bin/python"), vals)
check("wbdelivery: DISPLAY=:99", vals.get("DISPLAY") == ":99", vals)
check("wbdelivery: прокси снят", vals.get("HTTP_PROXY") == "unset", vals)
check("wbdelivery: общий flock с кабинетом Ozon", vals.get("LOCK") == "flock -w 600 -E 75 /run/lock/saas-cabinet.lock", vals)

# 3. Миграция 094: CHECK run_kind.
mig = read("db/migrations/094_wb_delivery_probe.sql")
chk = re.search(r"collector_runs_run_kind_check CHECK \(run_kind IN\s*\(([^)]*)\)", mig)
kinds = {k.strip().strip("'") for k in chk.group(1).split(",")} if chk else set()
check("094: CHECK run_kind содержит wbdelivery и прежний список",
      {"main", "stocks", "metrics30m", "references", "backfill", "systemd", "manual", "skuad", "fbsstatus",
       "cabinet", "wbdelivery"} == kinds, kinds)

# 4. systemd.
svc = read("deploy/systemd/saas-wb-delivery.service")
tmr = read("deploy/systemd/saas-wb-delivery.timer")
check("service зовёт режим wbdelivery", "run_saas_collect.sh wbdelivery" in svc, svc)
check("service: OnFailure", "OnFailure=saas-failure@%n.service" in svc)
check("service: SuccessExitStatus=75", "SuccessExitStatus=75" in svc)
check("service: таймаут сборщика 2700 с", "SAAS_COLLECTOR_TIMEOUT_SEC=2700" in svc)
check("service: TZ=Europe/Moscow", "TZ=Europe/Moscow" in svc)
check("timer: 04:30", "OnCalendar=*-*-* 04:30:00" in tmr, tmr)

print("FAILED" if failed else "ALL PASS", failed)
sys.exit(1 if failed else 0)
