// «Оплачено поставщику» на «Балансе» (21.11.2026): оплаченное по заказу, пока товар не принят на ФФ.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calcOrder, paidToSupplier } from "../purchaseOrders.js";

const order = { id: 1, rate_cny: 12, status: "shipping" };
const lines = [{ id: 10, qty: 100, price_cny: 10, weight_kg: null }]; // 1000 ¥ × 12 = 12 000 ₽, 120 ₽/шт
const payments = [{ id: 1, kind: "prepay", amount: 500, rate: 12 }];
const ship = (status) => ({ shipments: [{ id: 5, status, cargo_rub: 1000, ff_rub: 0 }],
  shipmentLines: [{ shipment_id: 5, line_id: 10, qty_shipped: 40, qty_accepted: status === "accepted" ? 40 : null }] });

test("без отправок — всё оплаченное", () => {
  const calc = calcOrder({ order, payments, lines });
  assert.deepEqual(paidToSupplier(calc, 6000, new Map()), { goods: 6000, logistics: 0, value: 6000, acceptedQty: 0 });
});
test("отправка в пути: + оплаченная логистика", () => {
  const calc = calcOrder({ order, payments, lines, ...ship("transit") });
  assert.equal(paidToSupplier(calc, 6000, new Map([[5, 1000]])).value, 7000);
});
test("неоплаченная логистика в статью не входит", () => {
  const calc = calcOrder({ order, payments, lines, ...ship("transit") });
  assert.equal(paidToSupplier(calc, 6000, new Map()).value, 6000);
});
test("принятая отправка уходит: её логистика и стоимость принятых штук", () => {
  const calc = calcOrder({ order, payments, lines, ...ship("accepted") });
  // эфф. курс = 12 → 120 ₽/шт × 40 = 4800
  const r = paidToSupplier(calc, 6000, new Map([[5, 1000]]));
  assert.equal(r.value, 1200);
  assert.equal(r.logistics, 0);
});
test("не уходит в минус, если принято больше оплаченного", () => {
  const calc = calcOrder({ order, payments, lines, ...ship("accepted") });
  assert.equal(paidToSupplier(calc, 1000, new Map()).value, 0);
});
