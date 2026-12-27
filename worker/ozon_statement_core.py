"""Сторож «база ↔ документы Ozon» за календарный месяц — чистое ядро (без сети и БД).

Зачем. Остальные сторожа Ozon сверяют прибыль с нашей же таблицей начислений
(`tenant.ozon_accruals`). Такая сверка не видит операцию, которую сборщик не
принёс вовсе (урок WB 19.11.2026: «перевозка» и «лояльность» лежали в полях,
которые мы не собирали, и все внутренние сторожа были зелёными). Здесь эталон —
документы самого Ozon:

  • финансовый отчёт `/v1/finance/cash-flow-statement/list` (with_details) —
    остаток на начало/конец, выплаты, суммы по статьям;
  • отчёт о реализации `/v2/finance/realization` — «реализовано»/«возвращено».

Проверки (каждая — FAIL при расхождении > TOL):
  1. balance      — остаток на начало + Σ начислений месяца − выплаты = остаток на
                    конец. Ловит ЛЮБУЮ потерянную или лишнюю операцию.
  2. logistics:*  — каждая статья логистики отчёта = Σ начислений её type_id;
                    плюс итог логистики (все PER_ORDER_LOGISTICS_TYPE_IDS).
  3. unknown_item — статья отчёта, которой нет в списках ниже: Ozon завёл новую
                    операцию — проверить, в какую корзину она попала у нас
                    (`worker/collectors/ozon_profit_map.py`), и дописать сюда.
  4. realization  — «реализовано» и «возвращено» = Σ sale_price блоков продажи.

Первая сверка: октябрь 2026, кабинет 1 — всё до копейки (23.11.2026).
Запуск — `worker/ozon_statement_check.py`, селф-тест — `worker/ozon_statement_core_selftest.py`.
"""
from collections import Counter

TOL = 0.01

# Статьи логистики финансового отчёта → type_id начислений (ozon_profit_map).
LOGISTICS_ITEMS = {
    ("delivery", "MarketplaceServiceItemDirectFlowLogisticSum"): (32,),      # Logistic
    ("delivery", "MarketplaceServiceItemRedistributionLastMileCourier"): (29,),  # LastMileCourier
    ("delivery", "MarketplaceServiceItemDeliveryToHandoverPlaceOzon"): (98,),  # DeliveryToHandoverPlaceByOzon
    ("return", "MarketplaceServiceItemReturnFlowLogistic"): (59,),           # ReturnFlowLogistic
    ("return", "MarketplaceServiceItemRedistributionReturnsPVZ"): (45,),     # PickUpPointReturnAcceptance
}

# Все логистические type_id панели (зеркало PER_ORDER_LOGISTICS_TYPE_IDS).
LOGISTICS_TYPE_IDS = (32, 29, 98, 45, 59, 16, 17, 30, 9, 40, 6)

# Статьи разделов services/others, которые уже встречались и разобраны.
# Деньги по ним проверяет balance; список нужен, чтобы новая статья не
# прошла незамеченной.
KNOWN_OTHER_ITEMS = {
    "AccrualInternalClaim",
    "FinesErrorIndexExceeded",                              # 93 DefectFineErrors → кабинет
    "MarketplaceElectronicServiceAcceleratedProductReviews",  # 96 → кабинет
    "MarketplaceServiceItemCollectingFirstProductReviews",  # 116 FirstCustomerReview → «Сборы Ozon»
    "MarketplaceServiceItemSupplyInboundCargoShortage",     # приёмка (недостача) → кабинет
    "MarketplaceServicePromotionWithCostPerOrder",          # 54 Promotion → реклама (promo)
    "InsuranceServiceSellerItem",
    "ItemAgentServiceStarsMembership",                      # 74 StarsMembership → «Сборы Ozon»
    "MarketplaceSellerDecompensationItemByTypeDocOperation",  # 25 ItemCompensation (минус) → кабинет
    "MarketplaceServiceItemReplenishment",                  # 58 Replenishment → кабинет
    "MarketplaceAdjustmentOfServicesToSellerOperationLMP",
    "MarketplaceProductDisposal",
    "MarketplaceRedistributionOfAcquiringItem",
    "MarketplaceSellerCostOperationAggregate",
    "MarketplaceSellerReexposureDeliveryReturnOperation",
    "MarketplaceServiceCostPerClick",
    "MarketplaceServiceItemCrossdocking",
    "MarketplaceServiceItemDeliveryToHandoverPlaceOzon",
    "MarketplaceServiceItemPackageMaterialsProvision",
    "MarketplaceServiceItemServiceFeeRFBS",
    "MarketplaceServiceItemSubscriptionPremium",
    "MarketplaceServiceItemSubscriptionPremiumPlus",
    "MarketplaceServiceItemSupplyInboundAdditional",
    "MarketplaceServiceItemSupplyInboundCargoSurplus",
    "MarketplaceServiceProductMovementFromWarehouse",
    "MarketplaceServiceSellerReturnsCargoAssortment",
    "MarketplaceServiceStorageItem",
    "MarketplaceServiseItemAgencyFeeForSale",
    "MarketplaceServiseItemPointsAwarded",
    "OperationMarketplaceAgencyFeeForSale",
}


def summarize_cashflow(details):
    """details — список `result.details` финансового отчёта (периоды месяца).
    -> {begin, end, payments, items: Counter{(section, name): Σ price}}."""
    if not details:
        raise ValueError("финансовый отчёт пуст: нет ни одного периода")
    periods = sorted(details, key=lambda d: d["period"]["begin"])
    items = Counter()
    payments = 0.0
    for d in periods:
        payments += sum(float(p.get("payment") or 0) for p in d.get("payments") or [])
        for sec, key in (("delivery", "delivery_services"), ("return", "return_services")):
            for it in ((d.get(sec) or {}).get(key) or {}).get("items") or []:
                items[(sec, it["name"])] += float(it.get("price") or 0)
        for sec in ("services", "others"):
            for it in (d.get(sec) or {}).get("items") or []:
                items[(sec, it["name"])] += float(it.get("price") or 0)
    return {
        "begin": float(periods[0]["begin_balance_amount"]),
        "end": float(periods[-1]["end_balance_amount"]),
        "payments": payments,
        "items": items,
    }


def summarize_realization(rows):
    """rows — `result.rows` отчёта о реализации. -> {sold, returned} (оба ≥ 0)."""
    sold = sum(float((r.get("delivery_commission") or {}).get("amount") or 0) for r in rows)
    ret = sum(float((r.get("return_commission") or {}).get("amount") or 0) for r in rows)
    return {"sold": sold, "returned": ret}


def net_realization(rows):
    """rows — ВСЕ строки начислений месяца: dict(accrual_id, unit_number,
    accrued_category, type_id, sku, accrued, sale_price). -> {sold, returned}.

    Сторно Ozon: начисление, которое ВСЕМИ строками зеркально другому начислению
    того же отправления (продажа +X и логистика −L против −X и +L). В отчёте о
    реализации такая пара свёрнута — гасим её. Настоящий возврат в тот же день
    зеркалом не является (у него своя обратная логистика), он остаётся.
    Пример: 0113758630-0567-3, 21.08.2026 — продажа 981,14 ₽ проведена дважды,
    одна отменена.
    """
    by_acc = {}
    for r in rows:
        by_acc.setdefault(r["accrual_id"], []).append(r)

    def sig(lines, k=1):
        return tuple(sorted((l["accrued_category"], l["type_id"] if l["type_id"] is not None else -1,
                             l["sku"] or 0, round(k * float(l["accrued"] or 0), 2),
                             round(k * float(l["sale_price"] or 0), 2)) for l in lines))

    by_unit = {}
    for aid, lines in by_acc.items():
        u = lines[0]["unit_number"]
        if u is not None:
            by_unit.setdefault(u, []).append(aid)
    dropped = set()
    for u, aids in by_unit.items():
        for a in sorted(aids):
            if a in dropped:
                continue
            neg = sig(by_acc[a], -1)
            for b in sorted(aids):
                if b != a and b not in dropped and sig(by_acc[b]) == neg:
                    dropped.update((a, b))
                    break

    sold = ret = 0.0
    for aid, lines in by_acc.items():
        if aid in dropped:
            continue
        for l in lines:
            if l["accrued_category"] != "POSTING" or l["type_id"] is not None:
                continue
            sp = float(l["sale_price"] or 0)
            if sp > 0:
                sold += sp
            else:
                ret -= sp
    return {"sold": sold, "returned": ret}


def _chk(name, ozon, ours, note=""):
    return {"name": name, "ozon": round(ozon, 2), "ours": round(ours, 2),
            "diff": round(ours - ozon, 2), "ok": abs(ours - ozon) <= TOL, "note": note}


def compare(cf, db, real=None):
    """cf — summarize_cashflow; db — {accrued_total, by_type{type_id: Σaccrued},
    sold, returned} из нашей базы за тот же месяц; real — summarize_realization
    либо None (отчёт ещё не готов). -> список проверок."""
    out = []
    expected_end = cf["begin"] + db["accrued_total"] + cf["payments"]
    out.append(_chk("balance: начало + начисления − выплаты = конец",
                    cf["end"], expected_end,
                    f"начало {cf['begin']:.2f}, начислено {db['accrued_total']:.2f}, "
                    f"выплаты {cf['payments']:.2f}"))

    by_type = db["by_type"]
    stmt_log_total = 0.0
    for (sec, name), tids in LOGISTICS_ITEMS.items():
        oz = -cf["items"].get((sec, name), 0.0)
        stmt_log_total += oz
        ours = -sum(by_type.get(t, 0.0) for t in tids)
        if abs(oz) > TOL or abs(ours) > TOL:
            out.append(_chk(f"logistics: {name}", oz, ours, f"type_id {list(tids)}"))
    ours_log_total = -sum(by_type.get(t, 0.0) for t in LOGISTICS_TYPE_IDS)
    out.append(_chk("logistics: итого", stmt_log_total, ours_log_total))

    for (sec, name), v in sorted(cf["items"].items()):
        if sec in ("delivery", "return"):
            known = (sec, name) in LOGISTICS_ITEMS
        else:
            known = name in KNOWN_OTHER_ITEMS
        if not known:
            out.append({"name": f"unknown_item: {sec}/{name}", "ozon": round(v, 2),
                        "ours": None, "diff": None, "ok": False,
                        "note": "новая статья Ozon — проверить корзину в ozon_profit_map.py "
                                "и дописать в ozon_statement_core.py"})

    if real is not None:
        out.append(_chk("realization: реализовано", real["sold"], db["sold"]))
        out.append(_chk("realization: возвращено", real["returned"], db["returned"]))
    return out
