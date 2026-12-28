// lib/__tests__/dayForecast.test.mjs — «Прогноз прибыли сегодня» (25.12.2026).
import test from "node:test";
import assert from "node:assert/strict";
import { orderFate, buildParams, forecastOrder, forecastPlatform, calibration, addDays, forecastDay, marginPct, MIN_ORDERS } from "../dayForecast.js";

const sale = (profit, cost, logistics, retail, revenue = 0) => ({ isReturn: 0, selfBuyout: 0, profit, cost, logistics, retail, revenue });
const loss = (profit) => ({ isReturn: 2, selfBuyout: 0, profit, cost: 0, logistics: -profit, retail: 0 });

test("orderFate: продажа, возврат, невыкуп, самовыкуп", () => {
  assert.deepEqual(orderFate([sale(500, 300, 100, 1500, 2000)]), { sold: true, val: 500, net: 900, log: 100, base: 1500, rev: 2000 });
  assert.equal(orderFate([sale(500, 300, 100, 1500), { isReturn: 1, profit: -80 }]).sold, false);
  assert.deepEqual(orderFate([loss(-140)]), { sold: false, val: -140 });
  assert.deepEqual(orderFate([]), { sold: false, val: 0 }); // отмена до отгрузки — строк нет
  assert.equal(orderFate([{ ...sale(1, 1, 1, 1), selfBuyout: 1 }]), null);
});

const today = "2026-12-25";
// 30 заказов товара 1 (размер S): 15 продаж (выплата 1000 с 2000, себест 300, логистика 100), 15 невыкупов −140.
function cohort({ sku = 1, size = "S", model = "M1", cat = "Белье", price = 2000, n = 30, sold = 15, date = addDays(today, -20) } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    sku, size, model, cat, date, price, qty: 1,
    rows: i < sold ? [sale(1000 - 300 - 100, 300, 100, 1400, 1900)] : [loss(-140)],
  }));
}

test("forecastOrder: E = p × (цена × доля − себест − логистика) + (1 − p) × невыкуп", () => {
  const P = buildParams(cohort(), today);
  const f = forecastOrder({ sku: 1, size: "S", model: "M1", cat: "Белье", price: 2000, qty: 1, cost: 300 }, P);
  // доля выплаты 1000/2000 = 0.5 → 1000 − 300 − 100 = 600; p = 0.5; невыкуп −140
  assert.equal(f.p, 0.5);
  assert.equal(f.ifSold, 600);
  assert.equal(f.ifUnsold, -140);
  assert.equal(f.expected, 0.5 * 600 + 0.5 * -140);
  assert.equal(f.level.buyout, "size");
  // цена заказа выше → выплата растёт пропорционально цене
  assert.equal(forecastOrder({ sku: 1, size: "S", price: 3000, qty: 1, cost: 300 }, P).ifSold, 1100);
});

test("окна: моложе 14 дней и старше 60 — не входят; деньги — только последние 30", () => {
  const young = cohort({ date: addDays(today, -5), sold: 30 });
  const old = cohort({ date: addDays(today, -70), sold: 0 });
  const P = buildParams([...cohort(), ...young, ...old], today);
  assert.equal(forecastOrder({ sku: 1, size: "S", price: 2000, cost: 300 }, P).p, 0.5);
  // выкуп за 60 дней, деньги за 30: старые продажи (−45 дн) идут в выкуп, но не в долю выплаты
  const mid = cohort({ date: addDays(today, -45), sold: 30 }).map((o) => ({ ...o, rows: [sale(9000, 300, 100, 9000)] }));
  const P2 = buildParams([...cohort(), ...mid], today);
  const f = forecastOrder({ sku: 1, size: "S", price: 2000, cost: 300 }, P2);
  assert.equal(f.p, 45 / 60);
  assert.equal(f.ifSold, 600);
});

test("уровни: мало истории размера → товар → модель; модель не берётся при чужой цене", () => {
  const P = buildParams([...cohort({ size: "M", n: 5, sold: 5 }), ...cohort({ sku: 2, size: "L" })], today);
  // товар 1 размер M: 5 заказов (< MIN_ORDERS) → товар 1 тоже 5 → модель M1 (35 заказов, цена 2000)
  const f = forecastOrder({ sku: 1, size: "M", model: "M1", cat: "Белье", price: 2000, cost: 300 }, P);
  assert.equal(f.level.buyout, "model");
  assert.equal(f.p, 20 / 35);
  // та же модель, но цена заказа ×4 к средней — модель и категория пропускаются, берётся кабинет
  const g = forecastOrder({ sku: 1, size: "M", model: "M1", cat: "Белье", price: 8000, cost: 300 }, P);
  assert.equal(g.level.buyout, "cab");
  assert.ok(MIN_ORDERS === 20);
});

test("отменённый заказ — 0; без истории — null", () => {
  const P = buildParams(cohort(), today);
  assert.deepEqual(forecastOrder({ sku: 1, price: 2000, cancelled: true }, P).expected, 0);
  assert.equal(forecastOrder({ sku: 9, price: 2000 }, buildParams([], today)), null);
});

test("forecastPlatform: сумма, налог через calcTotalTax, реклама", () => {
  const P = buildParams(cohort(), today);
  const o = { sku: 1, size: "S", model: "M1", cat: "Белье", price: 2000, qty: 1, cost: 300 };
  const r = forecastPlatform({ orders: [o, o, { ...o, cancelled: true }, { sku: 99, price: 100 }], P, ads: 100,
    taxMode: { type: "usn_income", rate: 6, vat: 0 } });
  assert.equal(r.orders, 4);
  assert.equal(r.cancelled, 1);
  assert.equal(r.ordersRub, 2 * o.price + 100); // без отменённых, как «Заказы, ₽» на Главной
  assert.equal(r.cancelledRub, o.price);
  // два заказа по 230 + товар 99 без своей истории → кабинет: 0.5 × (50 − 0 − 100) + 0.5 × (−140) = −95
  assert.equal(r.raw, 2 * 230 - 95);
  // база налога = p × цена × (1400/2000): 2 × 700 + 0.5 × 100 × 0.7 = 1435; УСН 6 % = 86.1
  assert.equal(r.tax, 86.1);
  assert.equal(r.profit, Math.round((365 - 86.1 - 100) * 100) / 100);
  assert.ok(r.sd > 0);
  assert.equal(r.noHistory, 0); // кабинетный уровень есть у любого товара
});

test("маржа: прибыль ÷ ожидаемая выручка выкупленных, не сумма заказов", () => {
  const P = buildParams(cohort(), today);
  const o = { sku: 1, size: "S", model: "M1", cat: "Белье", price: 2000, qty: 1, cost: 300 };
  const r = forecastPlatform({ orders: [o, o, { ...o, cancelled: true }], P, ads: 100, taxMode: { type: "usn_income", rate: 6, vat: 0 } });
  // выручка = p × цена × (1900/2000): 2 × 0.5 × 1900 = 1900; отменённый не входит
  assert.equal(r.revenue, 1900);
  // прибыль 460 − 84 (УСН 6 % с 1400) − 100 = 276
  assert.equal(r.profit, 276);
  assert.equal(r.margin, 14.53);
  assert.equal(marginPct(-190, 1900), -10); // убыток — отрицательная маржа
  assert.equal(marginPct(-100, 0), null); // выручки нет (все отменены) — не делим
  assert.equal(forecastPlatform({ orders: [{ ...o, cancelled: true }], P, ads: 100 }).margin, null);
});

test("calibration: только созревшие снимки, bias после 7 дней", () => {
  const snaps = Array.from({ length: 10 }, (_, i) => ({ date: addDays(today, -(15 + i)), raw: 110 }));
  const facts = Object.fromEntries(snaps.map((s) => [s.date, 100]));
  const c = calibration(snaps, facts, today);
  assert.equal(c.days, 4); // −21..−24 созрели, −15..−20 ещё нет
  assert.equal(c.bias, null);
  const c2 = calibration(snaps, facts, today, 3);
  assert.ok(Math.abs(c2.bias - 0.1) < 1e-9);
});

test("forecastDay: только сегодня и вчера, незнакомое значение — сегодня", () => {
  assert.equal(forecastDay("yesterday", "2027-01-01"), "2026-12-31");
  assert.equal(forecastDay("today", "2027-01-01"), "2027-01-01");
  assert.equal(forecastDay("2020-01-01", "2027-01-01"), "2027-01-01");
  assert.equal(forecastDay(undefined, "2027-01-01"), "2027-01-01");
});
