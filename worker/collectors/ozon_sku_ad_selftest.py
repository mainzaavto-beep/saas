"""Селф-тест ozon_sku_ad без сети и БД: каждый отчёт сохраняется сразу, ночью — только отстающие
кампании, обрыв не теряет готовое. Запуск: python3 worker/collectors/ozon_sku_ad_selftest.py"""
import os, sys
from datetime import datetime, timedelta
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ozon_sku_ad as m

failed = 0
def check(name, cond, detail=""):
    global failed
    print(f"{'PASS' if cond else 'FAIL'}  {name}{'' if cond else '  ' + str(detail)}")
    failed += 0 if cond else 1

CSV = "День;SKU;Показы;Клики;Расход, ₽, с НДС\n25.12.2026;111;10;1;5,50\n"
CAMPS = [str(i) for i in range(1, 26)]           # 25 кампаний = 3 отчёта
BEHIND = [str(i) for i in range(25, 13, -1)] + ["999"]  # 12 отстающих + кампания без расхода

def run(kind, fail_at=None, budget=None, bad=False):
    log = {"fetch": [], "save": [], "drop": [], "recompute": 0}
    os.environ["SAAS_RUN_KIND"] = kind
    def fetch(token, chunk, s, e, cid, poll_max=None):
        if fail_at is not None and len(log["fetch"]) == fail_at:
            raise m.PartialError("отчёт не готов — PENDING uuid=x")
        log["fetch"].append((list(chunk), poll_max))
        return [((f"{c}_x.csv" if not bad else "x.csv"), CSV) for c in chunk]
    m._token = lambda: "t"; m._sku_map = lambda: {"111": 1}
    m._campaigns_in_window = lambda s, e: CAMPS
    m._campaigns_behind = lambda s, e: BEHIND
    m._fetch_report = fetch
    m.NIGHT_BUDGET_S = 3300 if budget is None else budget
    m.SKIP_WINDOW_MSK = (0, 0)
    d = m.db_pg
    d.init = lambda: None; d._cabinet_id = lambda: 1
    d.upsert_ozon_sku_ad_many = lambda rows, s, e, c: log["save"].append((len(rows), list(c))) or len(rows)
    d.drop_ozon_sku_ad_other_campaigns = lambda s, e, c: log["drop"].append(list(c))
    def rec(s, e): log["recompute"] += 1; return 1
    d.recompute_ozon_daily_ad = rec
    err = None
    try: m.collect()
    except m.PartialError as ex: err = str(ex)
    return log, err

log, err = run("skuad")
got = [c for ch, _ in log["fetch"] for c in ch]
check("ночь: только отстающие с расходом, свежие первыми", err is None and got == BEHIND[:12], got)
check("ночь: 2 отчёта, каждый сохранён со своими кампаниями", [c for _, c in log["save"]] == [c for c, _ in log["fetch"]] and len(log["save"]) == 2, log)
check("ночь: ждём отчёт дольше", all(p == m.POLL_MAX_NIGHT for _, p in log["fetch"]))
check("уборка — по полному списку кампаний окна, не по отстающим", log["drop"] == [CAMPS], log["drop"])

log, err = run("main")
got = [c for ch, _ in log["fetch"] for c in ch]
check("вечер: все кампании по одному разу, отстающие первыми", sorted(got) == sorted(CAMPS) and got[:12] == BEHIND[:12], got)

log, err = run("main", fail_at=1)
check("обрыв на 2-м отчёте: 1-й сохранён и пересчитан", len(log["save"]) == 1 and log["recompute"] == 1, log)
check("обрыв: уборка не выполняется", log["drop"] == [])
check("обрыв: PENDING остаётся в сообщении", err and "PENDING uuid=x" in err and "1 из 3" in err, err)

log, err = run("skuad", budget=-1)
check("время ночного тика вышло → partial, без новых заказов", err and log["fetch"] == [], err)
log, err = run("main", bad=True)
check("член отчёта без campaign_id — ничего не пишем", err and log["save"] == [] and log["drop"] == [], err)
sys.exit(1 if failed else 0)
