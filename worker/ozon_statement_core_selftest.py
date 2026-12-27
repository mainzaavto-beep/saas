"""Селф-тест ozon_statement_core (без сети и БД): python3 worker/ozon_statement_core_selftest.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ozon_statement_core as c


def period(begin, b0, b1, pay, deliv=(), ret=(), svc=()):
    return {"period": {"begin": begin}, "begin_balance_amount": b0, "end_balance_amount": b1,
            "payments": [{"payment": pay}],
            "delivery": {"delivery_services": {"items": [{"name": n, "price": p} for n, p in deliv]}},
            "return": {"return_services": {"items": [{"name": n, "price": p} for n, p in ret]}},
            "services": {"items": [{"name": n, "price": p} for n, p in svc]}, "others": {"items": []}}


def acc(aid, unit, cat, tid, accrued, sp=0, sku=1):
    return {"accrual_id": aid, "unit_number": unit, "accrued_category": cat, "type_id": tid,
            "sku": sku, "accrued": accrued, "sale_price": sp}


# Периоды приходят не по порядку — начало/конец берутся по датам.
cf = c.summarize_cashflow([
    period("2026-10-08", 150, 120, -100, deliv=[("MarketplaceServiceItemDirectFlowLogisticSum", -30)]),
    period("2026-10-01", 100, 150, -50, deliv=[("MarketplaceServiceItemDirectFlowLogisticSum", -20)],
           ret=[("MarketplaceServiceItemReturnFlowLogistic", -5)],
           svc=[("MarketplaceServiceCostPerClick", -1)]),
])
assert cf["begin"] == 100 and cf["end"] == 120 and cf["payments"] == -150, cf
db_ok = {"accrued_total": 170, "by_type": {32: -50, 59: -5}, "sold": 10, "returned": 2}
checks = c.compare(cf, db_ok, {"sold": 10, "returned": 2})
assert all(x["ok"] for x in checks), [x for x in checks if not x["ok"]]

# Потерянная операция → balance красный.
bad = dict(db_ok, accrued_total=169)
assert not next(x for x in c.compare(cf, bad) if x["name"].startswith("balance"))["ok"]

# Логистика другого типа (в базе 30 вместо 32) → красная статья, итог логистики цел.
bad = dict(db_ok, by_type={30: -50, 59: -5})
names = {x["name"] for x in c.compare(cf, bad) if not x["ok"]}
assert names == {"logistics: MarketplaceServiceItemDirectFlowLogisticSum"}, names
# Деньги логистики ушли в нелогистический тип (74) → красный и итог.
bad = dict(db_ok, by_type={74: -50, 59: -5})
names = {x["name"] for x in c.compare(cf, bad) if not x["ok"]}
assert "logistics: итого" in names, names

# Новая статья Ozon → unknown_item.
cf2 = c.summarize_cashflow([period("2026-10-01", 0, 0, 0, svc=[("BrandNewOzonFee", -7)])])
assert any(x["name"] == "unknown_item: services/BrandNewOzonFee" for x in c.compare(cf2, {"accrued_total": 0, "by_type": {}, "sold": 0, "returned": 0}))
cf3 = c.summarize_cashflow([period("2026-10-01", 0, 0, 0, ret=[("NewReturnLogistic", -7)])])
assert any(x["name"].startswith("unknown_item: return/") for x in c.compare(cf3, {"accrued_total": 0, "by_type": {}, "sold": 0, "returned": 0}))

# Сторно: продажа дважды, одна отменена зеркальным начислением → одна продажа.
rows = [acc(1, "U", "POSTING", 32, -163), acc(1, "U", "POSTING", None, 1219, 981.14),
        acc(2, "U", "POSTING", 32, 163), acc(2, "U", "POSTING", None, -1219, -981.14),
        acc(3, "U", "POSTING", 32, -163), acc(3, "U", "POSTING", None, 1219, 981.14)]
r = c.net_realization(rows)
assert round(r["sold"], 2) == 981.14 and r["returned"] == 0, r

# Настоящий возврат в тот же день (своя обратная логистика) НЕ гасится.
rows = [acc(1, "V", "POSTING", 32, -163), acc(1, "V", "POSTING", None, 1219, 981.14),
        acc(2, "V", "POSTING", 59, -90), acc(2, "V", "POSTING", None, -1219, -981.14)]
r = c.net_realization(rows)
assert round(r["sold"], 2) == 981.14 and round(r["returned"], 2) == 981.14, r

# Пустой отчёт — ошибка, а не «сошлось».
try:
    c.summarize_cashflow([]); raise AssertionError("пустой отчёт должен падать")
except ValueError:
    pass
print("ozon_statement_core_selftest: OK")
