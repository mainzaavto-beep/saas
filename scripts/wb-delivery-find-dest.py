#!/usr/bin/env python3
"""Коды точек доставки WB (`dest`) для 12 городов карты доставки + санити-проверка витриной.

Откуда `dest` (разведка 18.12.2026): окно «Адреса» на сайте грузит статический список всех
пунктов выдачи `https://mow-static-cdn.geobasket.ru/vol0/data/all-poo-fr-v12.json`
(~120 МБ, без антибота, отдаётся и с IP сервера). У каждого ПВЗ есть `coordinates [lat, lon]`
и `dest` (+ `dest2`/`dest3`) — ровно тот код, что страница потом подставляет в запрос карточки.
Внутри города `dest` различается по районам (зоны доставки), поэтому берём самый частый `dest`
среди ПВЗ в радиусе 8 км от центра города — «типичный покупатель города».

Пакетный запрос карточки (18.12.2026): подмена `nm=a;b;c` в `__internal/u-card/cards/v4/detail`
отдаёт все запрошенные товары одним ответом: проверено на 16 артикулах кабинета #1 —
вернулись все 16 (вывод `--check`, строка «batch»). Сборщик берёт BATCH=16
(`worker/wb_site_client.py`); больше 16 не проверялось.
Санити 18.12 (товар 1433859311, медиана по размерам): msk 28 ч/196 км, ekb 22 ч/28 км,
nsk 52 ч/1601 км, vvo 180 ч/7322 км, khb 223 ч/8424 км — порядок величин правдоподобен.

Названия складов (`wh`, новые 10-значные id): страница товара не грузит справочник складов,
`stores-data.json` новых id не содержит (проверено 17.12). Источника нет — страница показывает
«склад №… · N км».

Запуск:
  python3 -I scripts/wb-delivery-find-dest.py                 # коды → scripts/fixtures/wb-delivery/dest-points.json
  DISPLAY=:99 worker/.venv-cabinet/bin/python -I scripts/wb-delivery-find-dest.py --check NM1,NM2,NM3
      # санити: срок/км по каждому dest для NM1 + пакетный запрос + фикстуры ответа
"""
import collections
import json
import math
import os
import re
import statistics
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, "fixtures", "wb-delivery")
POO_URL = "https://mow-static-cdn.geobasket.ru/vol0/data/all-poo-fr-v12.json"
RADIUS_KM = 8

CITIES = [  # code, город, центр (lat, lon)
    ("msk", "Москва", 55.7558, 37.6173),
    ("vrn", "Воронеж", 51.6608, 39.2003),
    ("spb", "Санкт-Петербург", 59.9386, 30.3141),
    ("kzn", "Казань", 55.7963, 49.1088),
    ("sam", "Самара", 53.1959, 50.1002),
    ("krd", "Краснодар", 45.0355, 38.9753),
    ("mkh", "Махачкала", 42.9849, 47.5047),
    ("ekb", "Екатеринбург", 56.8389, 60.6057),
    ("nsk", "Новосибирск", 55.0302, 82.9204),
    ("krs", "Красноярск", 56.0153, 92.8932),
    ("khb", "Хабаровск", 48.4802, 135.0719),
    ("vvo", "Владивосток", 43.1155, 131.8855),
]


def km(la1, lo1, la2, lo2):
    a = math.radians
    c = math.sin(a(la1)) * math.sin(a(la2)) + math.cos(a(la1)) * math.cos(a(la2)) * math.cos(a(lo2 - lo1))
    return 6371 * math.acos(max(-1.0, min(1.0, c)))


def load_poo(path=None):
    if path and os.path.exists(path):
        raw = open(path, "rb").read()
    else:
        req = urllib.request.Request(POO_URL, headers={"User-Agent": "Mozilla/5.0"})
        raw = urllib.request.urlopen(req, timeout=300).read()
    data = json.loads(raw)
    return [it for c in data if c.get("country") == "ru" for it in c.get("items", [])]


def pick_dest(items, lat, lon):
    near = [it for it in items if it.get("coordinates") and it.get("dest") is not None
            and km(lat, lon, *it["coordinates"]) < RADIUS_KM]
    if not near:
        return None, 0, 0
    cnt = collections.Counter(it["dest"] for it in near)
    dest, n = cnt.most_common(1)[0]
    return dest, n, len(near)


def find_points(poo_path=None):
    items = load_poo(poo_path)
    out = []
    for code, city, lat, lon in CITIES:
        dest, n, total = pick_dest(items, lat, lon)
        print(f"{code:4} {city:16} dest={dest} ({n} из {total} ПВЗ в {RADIUS_KM} км)")
        out.append({"code": code, "city": city, "dest": dest, "lat": lat, "lon": lon})
    os.makedirs(FIX, exist_ok=True)
    with open(os.path.join(FIX, "dest-points.json"), "w") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    return out


def strip_payload(resp):
    for pr in resp.get("products", []):
        for s in pr.get("sizes", []):
            s.pop("payload", None)
    return resp


def check(nms, points):
    from playwright.sync_api import sync_playwright
    seed = nms[0]
    state = {"dest": None, "nm": None}

    def handler(route, req):
        u = req.url
        if state["dest"] is not None and f"nm={seed}" in u:
            u = re.sub(r"dest=-?\d+", f"dest={state['dest']}", u)
            u = re.sub(r"nm=[\d;]+", f"nm={state['nm']}", u)
        route.continue_(url=u)

    results = {}
    with sync_playwright() as p:
        b = p.chromium.launch(headless=False)
        ctx = b.new_context(locale="ru-RU")
        page = ctx.new_page()
        page.route("**/__internal/u-card/cards/v4/detail*", handler)

        def load(dest, nm):
            state["dest"], state["nm"] = dest, nm
            with page.expect_response(lambda r: "u-card/cards/v4/detail" in r.url and f"dest={dest}" in r.url
                                      and r.status == 200, timeout=60000) as ri:
                page.goto(f"https://www.wildberries.ru/catalog/{seed}/detail.aspx",
                          wait_until="domcontentloaded", timeout=60000)
            resp = ri.value.json()
            page.wait_for_timeout(3000)
            return resp

        # прогрев: антибот (первый ответ 498 → токен → 200)
        page.goto(f"https://www.wildberries.ru/catalog/{seed}/detail.aspx", wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(9000)
        for pt in points:
            if pt["dest"] is None:
                continue
            r = load(pt["dest"], str(seed))
            sizes = [s for pr in r.get("products", []) for s in pr.get("sizes", []) if s.get("wh")]
            hrs = [s["time1"] + s["time2"] for s in sizes]
            dist = [s.get("dist") for s in sizes if s.get("dist") is not None]
            results[pt["code"]] = r
            print(f"{pt['code']:4} dest={pt['dest']:>12} размеров={len(sizes)} "
                  f"часы(мед)={statistics.median(hrs) if hrs else None} км(мед)={statistics.median(dist) if dist else None}")
        batch = ";".join(str(n) for n in nms)
        rb = load(points[0]["dest"], batch)
        got = {pr.get("id") for pr in rb.get("products", [])}
        print(f"batch: запрошено {len(nms)}, вернулось {len(got & set(nms))} → {'да' if set(nms) <= got else 'нет'}")
        b.close()
    os.makedirs(FIX, exist_ok=True)
    for code in ("msk", "vvo"):
        if code in results:
            with open(os.path.join(FIX, f"card-{seed}-{code}.json"), "w") as f:
                json.dump(strip_payload(results[code]), f, ensure_ascii=False, indent=1)
    with open(os.path.join(FIX, f"card-batch-{points[0]['code']}.json"), "w") as f:
        json.dump(strip_payload(rb), f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    args = sys.argv[1:]
    poo = os.environ.get("WB_POO_FILE")  # локальная копия all-poo-fr-v12.json, чтобы не качать 120 МБ повторно
    if args and args[0] == "--check":
        pts = json.load(open(os.path.join(FIX, "dest-points.json")))
        check([int(x) for x in args[1].split(",")], pts)
    else:
        find_points(poo)
