#!/usr/bin/env python3
"""Ежемесячный сторож «наша база ↔ документы Ozon» (правила — ozon_statement_core.py).

  python worker/ozon_statement_check.py                 # прошлый месяц, кабинеты SAAS_COLLECT_CABINETS (иначе 1)
  python worker/ozon_statement_check.py --month 2026-10 --cabinets 1

Нужен env воркера (/etc/saas-worker.env): ключи магазина расшифровываются как в
оркестраторе. Данные базы читаются под saas_ro (только чтение, ~/.pgpass).
Только чтение и у Ozon: два отчётных метода Seller API.
Выход: 0 — всё сошлось; 1 — расхождение/новая статья; 3 — не удалось получить
данные (Ozon/БД/ключи, или отчёт о реализации ещё не опубликован).
Таймер — deploy/systemd/saas-ozon-statement.{service,timer}.
"""
import argparse
import calendar
import os
import sys
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "worker"))
sys.path.insert(0, os.path.join(ROOT, "worker", "collectors"))

import psycopg  # noqa: E402
from psycopg.rows import dict_row  # noqa: E402

from worker import orchestrator as orch  # noqa: E402
from worker import ozon_statement_core as core  # noqa: E402
from ozon_client import OzonClient, OzonError  # noqa: E402


def prev_month(today=None):
    t = today or date.today()
    return (t.year - 1, 12) if t.month == 1 else (t.year, t.month - 1)


def ozon_creds(cabinet_id):
    cab = orch._read_one_cabinet(cabinet_id)
    if not cab:
        return None
    for shop in cab.get("shops", []):
        if shop.get("mp_code") != "ozon":
            continue
        env = orch._env_for_shop(shop)
        env = env[0] if isinstance(env, tuple) else env
        if env.get("OZON_CLIENT_ID") and env.get("OZON_API_KEY"):
            return env["OZON_CLIENT_ID"], env["OZON_API_KEY"]
    return None


def fetch_cashflow(cl, y, m):
    last = calendar.monthrange(y, m)[1]
    details, page = [], 1
    while True:
        r = cl._post(cl.host, "/v1/finance/cash-flow-statement/list", {
            "date": {"from": f"{y:04d}-{m:02d}-01T00:00:00.000Z",
                     "to": f"{y:04d}-{m:02d}-{last:02d}T23:59:59.999Z"},
            "with_details": True, "page": page, "page_size": 100})
        r = r.get("result", r)
        details.extend(r.get("details") or [])
        if page >= int(r.get("page_count") or 1):
            return details
        page += 1


def fetch_realization(cl, y, m):
    """None — отчёт ещё не опубликован (Ozon отвечает ошибкой либо пустыми строками)."""
    try:
        r = cl._post(cl.host, "/v2/finance/realization", {"month": m, "year": y})
    except OzonError as e:
        print(f"  отчёт о реализации недоступен: {str(e)[:200]}", flush=True)
        return None
    rows = (r.get("result", r) or {}).get("rows") or []
    return rows or None


def db_side(cabinet_id, y, m):
    last = calendar.monthrange(y, m)[1]
    d1, d2 = f"{y:04d}-{m:02d}-01", f"{y:04d}-{m:02d}-{last:02d}"
    with psycopg.connect(host="localhost", dbname="saas", user="saas_ro", row_factory=dict_row) as c:
        cur = c.cursor()
        cur.execute("""SELECT type_id, SUM(accrued) s FROM tenant.ozon_accruals
                        WHERE cabinet_id=%s AND date BETWEEN %s AND %s GROUP BY 1""",
                    (cabinet_id, d1, d2))
        by_type, total = {}, 0.0
        for r in cur.fetchall():
            by_type[r["type_id"]] = float(r["s"] or 0)
            total += float(r["s"] or 0)
        cur.execute("""SELECT accrual_id, unit_number, accrued_category, type_id, sku,
                              accrued, sale_price
                         FROM tenant.ozon_accruals
                        WHERE cabinet_id=%s AND date BETWEEN %s AND %s""", (cabinet_id, d1, d2))
        real = core.net_realization(cur.fetchall())
    return {"accrued_total": total, "by_type": by_type, **real}


def check_cabinet(cabinet_id, y, m):
    print(f"=== кабинет {cabinet_id}, {y:04d}-{m:02d} ===", flush=True)
    creds = ozon_creds(cabinet_id)
    if not creds:
        print("  нет ключей Ozon — пропуск", flush=True)
        return 0
    cl = OzonClient(*creds)
    try:
        cf = core.summarize_cashflow(fetch_cashflow(cl, y, m))
        rows = fetch_realization(cl, y, m)
        db = db_side(cabinet_id, y, m)
    except Exception as e:  # сеть/БД/формат — не «сошлось», а «не проверено»
        print(f"  НЕ ПРОВЕРЕНО: {type(e).__name__}: {str(e)[:300]}", flush=True)
        return 3
    real = core.summarize_realization(rows) if rows else None
    checks = core.compare(cf, db, real)
    for c in checks:
        mark = "ok  " if c["ok"] else "FAIL"
        if c["ours"] is None:
            print(f"  {mark} {c['name']}: {c['ozon']:.2f} ₽ — {c['note']}")
        else:
            print(f"  {mark} {c['name']}: Ozon {c['ozon']:.2f}, у нас {c['ours']:.2f}, "
                  f"Δ {c['diff']:.2f}" + (f"  ({c['note']})" if c["note"] else ""))
    failed = [c for c in checks if not c["ok"]]
    if failed:
        print(f"  ИТОГ: FAIL — {len(failed)} расхождений", flush=True)
        return 1
    if real is None:
        print("  ИТОГ: деньги сошлись, но отчёт о реализации ещё не опубликован — НЕ ПРОВЕРЕНО", flush=True)
        return 3
    print("  ИТОГ: всё сошлось до копейки", flush=True)
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--month", help="YYYY-MM (по умолчанию — прошлый месяц)")
    ap.add_argument("--cabinets", default=os.getenv("SAAS_COLLECT_CABINETS", "").strip() or "1")
    a = ap.parse_args()
    y, m = map(int, a.month.split("-")) if a.month else prev_month()
    rcs = [check_cabinet(int(c), y, m) for c in a.cabinets.split(",") if c.strip()]
    sys.exit(1 if 1 in rcs else (3 if 3 in rcs else 0))


if __name__ == "__main__":
    main()
