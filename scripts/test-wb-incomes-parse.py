#!/usr/bin/env python3
"""Разбор ответа supplies-api GET /api/v1/supplies/{id} + .../{id}/goods.
Без сети и БД. Форма подтверждена живой пробой 2026-09-07 (кабинет #1) —
старый statistics-api /api/v1/supplier/incomes отключён WB (404 на гейтвее)."""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "worker", "collectors"))
import wb_incomes as m

# Поставка принята целиком (statusID=5, factDate есть) — quantity = принято.
detail_accepted = {
    "statusID": 5, "createDate": "2026-08-22T11:08:24+03:00", "factDate": "2026-08-26T22:59:12+03:00",
    "updatedDate": "2026-09-01T19:43:58+03:00", "warehouseName": "СЦ Подольск 4",
    "actualWarehouseName": "СЦ Подольск 4", "quantity": 128, "acceptedQuantity": 128,
}
goods_accepted = [
    {"barcode": "2054515494906", "nmID": 1378330874, "techSize": "L", "quantity": 6, "acceptedQuantity": 6},
    {"barcode": "2054515494913", "nmID": None, "techSize": "M", "quantity": 6, "acceptedQuantity": 6},  # без nmID — пропуск
]
rows = m.parse_rows(41257995, detail_accepted, goods_accepted)
assert rows == [{
    "income_id": 41257995, "nm_id": 1378330874, "barcode": "2054515494906", "number": None,
    "date": "2026-08-22", "date_close": "2026-08-26", "last_change": "2026-09-01T19:43:58+03:00",
    "warehouse_name": "СЦ Подольск 4", "tech_size": "L", "quantity": 6, "quantity_declared": 6,
    "total_price": None, "status": "5",
    "unloading_qty": None, "accepted_live": 6, "ready_for_sale_qty": None,
    "supply_date": None, "actual_warehouse_id": None, "deleted_at": None,
}], rows

# Поставка ещё не принята (statusID=3, factDate=None, actualWarehouseName="") —
# quantity=None (не acceptedQuantity=0 — «ещё не известно», а не «принято 0»).
detail_open = {
    "statusID": 3, "createDate": "2026-07-20T10:45:19+03:00", "factDate": None,
    "updatedDate": "2026-07-20T10:51:04+03:00", "warehouseName": "Краснодар (Тихорецкая)",
    "actualWarehouseName": "", "quantity": 78, "acceptedQuantity": 0,
}
goods_open = [{"barcode": "2049111040176", "nmID": 831685664, "techSize": "S", "quantity": 15, "acceptedQuantity": 0}]
rows2 = m.parse_rows(40977598, detail_open, goods_open)
assert rows2 == [{
    "income_id": 40977598, "nm_id": 831685664, "barcode": "2049111040176", "number": None,
    "date": "2026-07-20", "date_close": None, "last_change": "2026-07-20T10:51:04+03:00",
    "warehouse_name": "Краснодар (Тихорецкая)", "tech_size": "S", "quantity": None, "quantity_declared": 15,
    "total_price": None, "status": "3",
    "unloading_qty": None, "accepted_live": 0, "ready_for_sale_qty": None,
    "supply_date": None, "actual_warehouse_id": None, "deleted_at": None,
}], rows2

assert m.parse_rows(1, None, []) == []
assert m.parse_rows(1, {"statusID": 5, "createDate": "2026-01-01T00:00:00+03:00",
                         "factDate": "2026-01-02T00:00:00+03:00", "updatedDate": "x",
                         "warehouseName": "W"}, []) == []

# Товарная строка без ключа "quantity" — quantity_declared=None (не 0: 0 значило бы
# «заявлено 0 шт», а тут форма ответа неожиданная — фикс раунд 1, 2026-09-07).
goods_no_declared = [{"barcode": "2049111040183", "nmID": 831685665, "techSize": "M", "acceptedQuantity": 4}]
rows3 = m.parse_rows(40977599, detail_accepted, goods_no_declared)
assert rows3[0]["quantity_declared"] is None, rows3
assert rows3[0]["quantity"] == 4, rows3

# 21.12.2026 (миграция 096): форма живой пробы — разгружено, принято, поступило в продажу, плановая дата,
# фактический склад (детали 42373814 / 42501192, каб. #1).
detail_sale = {
    "statusID": 5, "createDate": "2026-12-07T09:43:19+03:00", "supplyDate": "2026-12-12T00:00:00+03:00",
    "factDate": "2026-12-13T02:18:50+03:00", "updatedDate": "2026-12-15T17:10:33+03:00",
    "warehouseID": 50141799, "warehouseName": "СЦ Обухово", "actualWarehouseID": 50141799,
    "actualWarehouseName": "СЦ Обухово", "quantity": 326, "readyForSaleQuantity": 326, "acceptedQuantity": 326,
}
goods_sale = [{"barcode": "2049111040169", "nmID": 831685664, "techSize": "XS", "quantity": 13,
               "readyForSaleQuantity": 12, "unloadingQuantity": 0, "acceptedQuantity": 13}]
r4 = m.parse_rows(42373814, detail_sale, goods_sale)[0]
assert (r4["supply_date"], r4["actual_warehouse_id"], r4["quantity"], r4["accepted_live"],
        r4["ready_for_sale_qty"], r4["unloading_qty"]) == ("2026-12-12", 50141799, 13, 13, 12, 0), r4
detail_planned = {"statusID": 2, "createDate": "2026-12-16T11:12:40+03:00", "supplyDate": "2026-12-27T00:00:00+03:00",
                  "factDate": None, "updatedDate": "x", "warehouseName": "СЦ Подольск", "actualWarehouseID": None,
                  "actualWarehouseName": ""}
r5 = m.parse_rows(42501192, detail_planned, [{"barcode": "1", "nmID": 1, "techSize": "S", "quantity": 4,
                  "readyForSaleQuantity": 0, "unloadingQuantity": 0, "acceptedQuantity": 0}])[0]
assert (r5["actual_warehouse_id"], r5["quantity"], r5["accepted_live"], r5["status"]) == (None, None, 0, "2"), r5

# 400 удалённой поставки (живой ответ 21.12.2026) распознаётся, прочие 400 — нет.
assert m.is_deleted_response('{"status":400,"title":"bad request","detail":"fail to get supply details: поставка удалена"}')
assert not m.is_deleted_response('{"status":400,"detail":"bad id"}')

print("OK: 9 проверок")
