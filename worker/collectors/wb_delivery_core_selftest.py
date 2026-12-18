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


def test_parse_wh_renamed_raises():
    # WB переименовал wh: у размера есть срок/остатки, но нет wh — не «нет в наличии», а смена формы
    resp = copy.deepcopy(FULL)
    sz = resp["products"][0]["sizes"][0]
    sz["warehouse"] = sz.pop("wh")
    try:
        parse_card(resp, {NM_FULL})
        raise AssertionError("ждали WbShapeError на пропавший wh")
    except WbShapeError as e:
        assert "wh" in str(e), e


def test_missing_nms():
    assert missing_nms(FULL, {NM_FULL, 1}) == {1}
    assert missing_nms(BATCH, {NM_FULL, NM_PARTIAL}) == set()


# ── wb_delivery_probe.run на фейковом клиенте ─────────────────────────────────────────────
import wb_delivery_probe as probe  # noqa: E402
from wb_site_client import WbSiteBlocked  # noqa: E402

POINTS = [{"code": "msk", "dest": 1}, {"code": "vvo", "dest": 2}]


class FakeClient:
    def __init__(self, answer):
        self.answer, self.calls = answer, []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def fetch_cards(self, dest, nm_ids):
        self.calls.append((dest, list(nm_ids)))
        return self.answer(dest, nm_ids)


def _run(answer, nms=(NM_FULL,), points=POINTS):
    written = []
    fake = FakeClient(answer)
    rc = probe.run(lambda: fake, points, list(nms), "2026-12-18", lambda d, c, rows: written.append((d, c, rows)))
    return rc, written, fake


def test_run_ok():
    rc, w, _ = _run(lambda d, n: FULL)
    assert rc == 0 and [c for _, c, _ in w] == ["msk", "vvo"]
    assert all(d == "2026-12-18" and len(rows) == 5 for d, _, rows in w)


def test_run_partial_when_point_blocked():
    def ans(dest, nms):
        if dest == 2:
            raise WbSiteBlocked("403")
        return FULL
    rc, w, _ = _run(ans)
    assert rc == 3 and [c for _, c, _ in w] == ["msk"]


def test_run_all_blocked_raises():
    def ans(dest, nms):
        raise WbSiteBlocked("498")
    try:
        _run(ans)
        raise AssertionError("ждали WbSiteBlocked, когда не снята ни одна точка")
    except WbSiteBlocked:
        pass


def test_run_partial_when_nm_missing():
    rc, w, _ = _run(lambda d, n: FULL, nms=(NM_FULL, 42))
    assert rc == 3 and len(w) == 2 and all(len(rows) == 5 for _, _, rows in w)


def test_run_shape_error_raises():
    rc = None
    try:
        rc, w, _ = _run(lambda d, n: {"oops": 1})
    except WbShapeError:
        pass
    assert rc is None, "WbShapeError должен вылететь наружу"


def test_run_batches():
    nms = list(range(1, 40))
    rc, w, fake = _run(lambda d, n: {"products": [{"id": x, "sizes": []} for x in n]}, nms=nms, points=POINTS[:1])
    assert rc == 0 and [len(n) for _, n in fake.calls] == [16, 16, 7]


# ── WbSiteClient: сбой загрузки страницы (таймаут goto) не роняет прогон ──────────────────
from wb_site_client import WbSiteClient  # noqa: E402


class FakeResp:
    def __init__(self, url, status, body):
        self.url, self.status, self._body = url, status, body

    def json(self):
        return self._body


class FakePage:
    """goto по сценарию: 'timeout' — бросает как Playwright, 200/498 — отдаёт ответ карточки."""
    def __init__(self, client, script):
        self.client, self.script, self.gotos = client, list(script), 0

    def goto(self, url, **kw):
        self.gotos += 1
        step = self.script.pop(0)
        if step == "timeout":
            raise RuntimeError('Timeout 60000ms exceeded. navigating to "' + url + '"')
        dest, nms = self.client._sub
        self.client._on_response(FakeResp(f"https://x/__internal/u-card/cards/v4/detail?dest={dest}&nm={nms}", step, FULL))

    def wait_for_timeout(self, ms):
        pass


def _client(script):
    c = WbSiteClient(NM_FULL, pause_s=0, timeout_s=0.05)
    c.page = FakePage(c, script)
    return c


def test_client_goto_timeout_retried():
    c = _client(["timeout", 200])
    assert c.fetch_cards(1, [NM_FULL]) is FULL and c.page.gotos == 2


def test_client_goto_timeout_twice_is_blocked():
    c = _client(["timeout", "timeout"])
    try:
        c.fetch_cards(1, [NM_FULL])
        raise AssertionError("ждали WbSiteBlocked")
    except WbSiteBlocked as e:
        assert "Timeout" in str(e), e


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
