"""Карта доставки WB — разбор ответа витрины (чистые функции, без сети и БД).

Источник: `www.wildberries.ru/__internal/u-card/cards/v4/detail?...&dest=<D>&nm=<a;b;c>` —
ответ разбит по размерам `products[].sizes[]`: `wh` — склад отгрузки (None — размера нет в наличии),
`dist` — км до покупателя, `time1 + time2` — обещанный срок в часах, `stocks[]` — остатки по складам.
Спека docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md.
"""


class WbShapeError(Exception):
    """WB поменял форму ответа — падаем громко, а не пишем нули."""


def _products(resp):
    prods = resp.get("products") if isinstance(resp, dict) else None
    if not isinstance(prods, list):
        raise WbShapeError("в ответе нет поля products")
    return prods


def parse_card(resp, nm_ids):
    """Строка на (nm, размер) для товаров из nm_ids; остальные товары пакета игнорируются."""
    rows = []
    for pr in _products(resp):
        nm = pr.get("id")
        if nm not in nm_ids:
            continue
        sizes = pr.get("sizes")
        if not isinstance(sizes, list):
            raise WbShapeError(f"nm {nm}: нет поля sizes")
        for s in sizes:
            name = s.get("origName") or s.get("name")
            if name is None:
                raise WbShapeError(f"nm {nm}: у размера нет origName/name")
            wh = s.get("wh")
            if wh is None and (s.get("time1") is not None or s.get("stocks")):
                # у размера без наличия WB не отдаёт ни wh, ни срока, stocks пуст; срок/остатки без wh —
                # значит поле переименовали, а не «нет в наличии»
                raise WbShapeError(f"nm {nm}, размер {name}: есть срок/остатки, но нет поля wh")
            if wh is None:
                rows.append({"nm_id": nm, "size_name": str(name), "wh_id": None, "dist_km": None, "hours": None,
                             "time1": None, "time2": None, "qty_at_wh": None, "in_stock": False})
                continue
            for f in ("time1", "time2"):
                if not isinstance(s.get(f), int):
                    raise WbShapeError(f"nm {nm}, размер {name}: нет поля {f}")
            qty = sum(st.get("qty") or 0 for st in (s.get("stocks") or []) if st.get("wh") == wh)
            rows.append({"nm_id": nm, "size_name": str(name), "wh_id": wh, "dist_km": s.get("dist"),
                         "hours": s["time1"] + s["time2"], "time1": s["time1"], "time2": s["time2"],
                         "qty_at_wh": qty, "in_stock": True})
    return rows


def missing_nms(resp, nm_ids):
    """Какие из запрошенных товаров не вернулись в ответе."""
    got = {pr.get("id") for pr in _products(resp)}
    return set(nm_ids) - got
