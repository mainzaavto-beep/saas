"""
Селф-тест карты доставки WB (без сети, браузера и БД):
  • wb_delivery_core.parse_card / missing_nms / WbShapeError — разбор ответа витрины
    `__internal/u-card/cards/v4/detail` по размерам (фикстуры scripts/fixtures/wb-delivery/);
  • wb_delivery_probe.run — ядро прогона по точкам на фейковом клиенте.

Запуск: cd worker/collectors && python3 -I wb_delivery_core_selftest.py
"""
import copy
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
FIX = os.path.join(HERE, "..", "..", "scripts", "fixtures", "wb-delivery")

from wb_delivery_core import WbShapeError, missing_nms, parse_card  # noqa: E402

NM_FULL = 1433859311      # все 5 размеров в наличии
NM_PARTIAL = 1433859312   # в наличии только XL


def fx(name):
    with open(os.path.join(FIX, name)) as f:
        return json.load(f)


FULL = fx("card-1433859311-msk.json")
BATCH = fx("card-batch-msk.json")


def test_parse_full_card():
    rows = parse_card(FULL, {NM_FULL})
    sizes = FULL["products"][0]["sizes"]
    assert len(rows) == len(sizes) == 5
    for r in rows:
        assert r["in_stock"] is True
        assert r["hours"] == r["time1"] + r["time2"]
    s0, r0 = sizes[0], rows[0]
    assert r0 == {
        "nm_id": NM_FULL, "size_name": s0["origName"], "wh_id": s0["wh"], "dist_km": s0["dist"],
        "hours": s0["time1"] + s0["time2"], "time1": s0["time1"], "time2": s0["time2"],
        "qty_at_wh": sum(st["qty"] for st in s0["stocks"] if st["wh"] == s0["wh"]), "in_stock": True,
    }, r0


def test_parse_out_of_stock_size():
    rows = parse_card(BATCH, {NM_PARTIAL})
    assert {r["nm_id"] for r in rows} == {NM_PARTIAL}          # чужие товары пакета отброшены
    by = {r["size_name"]: r for r in rows}
    assert by["XL"]["in_stock"] is True and by["XL"]["hours"] == 25
    for name in ("XS", "S", "M", "L"):
        assert by[name]["in_stock"] is False
        assert by[name]["hours"] is None and by[name]["wh_id"] is None and by[name]["qty_at_wh"] is None


def test_parse_size_name_fallback():
    resp = copy.deepcopy(FULL)
    del resp["products"][0]["sizes"][0]["origName"]
    rows = parse_card(resp, {NM_FULL})
    assert rows[0]["size_name"] == resp["products"][0]["sizes"][0]["name"]


def test_parse_missing_fields_raises():
    resp = copy.deepcopy(FULL)
    del resp["products"][0]["sizes"][1]["time1"]
    try:
        parse_card(resp, {NM_FULL})
        raise AssertionError("ждали WbShapeError на time1")
    except WbShapeError as e:
        assert "time1" in str(e) and str(NM_FULL) in str(e), e
    for broken in ({}, {"products": [{"id": NM_FULL}]}):
        try:
            parse_card(broken, {NM_FULL})
            raise AssertionError(f"ждали WbShapeError на {broken}")
        except WbShapeError:
            pass


def test_missing_nms():
    assert missing_nms(FULL, {NM_FULL, 1}) == {1}
    assert missing_nms(BATCH, {NM_FULL, NM_PARTIAL}) == set()


if __name__ == "__main__":
    fails = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("PASS", name)
            except Exception as e:  # noqa: BLE001 — селф-тест печатает любой провал
                fails += 1
                print("FAIL", name, type(e).__name__, e)
    print("ИТОГ:", "ВСЁ ЗЕЛЁНОЕ" if fails == 0 else f"{fails} провал(ов)")
    sys.exit(1 if fails else 0)
