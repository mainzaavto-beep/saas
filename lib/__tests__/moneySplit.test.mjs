// lib/__tests__/moneySplit.test.mjs — раскладка выплаты по конвертам (28.12.2026).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { splitPayout, envelopeBalances, validateSpend, DEV_PCT } from "../moneySplit.js";

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const r2 = (x) => Math.round(x * 100) / 100;

test("обычная выплата: 20 % от прибыли после налогов, остальное владельцу", () => {
  const s = splitPayout({ amount: 74143.95, cogs: 39860, tax: 8868.91 });
  assert.equal(DEV_PCT, 20);
  assert.equal(s.profit, 25415.04);
  assert.deepEqual([s.toGoods, s.toTax, s.toDev, s.toOwner, s.shortage], [39860, 8868.91, 5083.01, 20332.03, 0]);
});

test("не хватает: развитие и владельцу 0, сначала налоги, товару — остаток", () => {
  const s = splitPayout({ amount: 39581, cogs: 30600, tax: 10903.37 });
  assert.deepEqual([s.toGoods, s.toTax, s.toDev, s.toOwner], [28677.63, 10903.37, 0, 0]);
  assert.equal(s.shortage, 1922.37);
});

test("выплата нулевая или отрицательная: в конверты ничего, нехватка полная", () => {
  const s = splitPayout({ amount: -500, cogs: 1000, tax: 100 });
  assert.deepEqual([s.toGoods, s.toTax, s.toDev, s.toOwner, s.shortage], [0, 0, 0, 0, 1600]);
});

test("Σ разложенного = выплате при любой положительной сумме, копейки не теряются", () => {
  for (const [amount, cogs, tax] of [[100.01, 33.33, 6.67], [0.03, 0, 0], [55420.07, 43970, 9338.95], [10, 50, 5], [3, 50, 5]]) {
    const s = splitPayout({ amount, cogs, tax });
    assert.equal(r2(s.toGoods + s.toTax + s.toDev + s.toOwner), amount);
  }
});

test("отрицательные товар/налог (одни возвраты) не увеличивают прибыль", () => {
  assert.equal(splitPayout({ amount: 100, cogs: -50, tax: -5 }).profit, 100);
});

test("остатки конвертов: отложено − потрачено, перерасход уходит в минус", () => {
  const b = envelopeBalances(
    [{ to_goods: 100, to_tax: 10.1, to_dev: 5 }, { to_goods: 50, to_tax: 0.2, to_dev: 0 }],
    [{ envelope: "goods", amount: 200 }, { envelope: "tax", amount: 10 }]);
  assert.deepEqual(b.goods, { put: 150, spent: 200, left: -50 });
  assert.deepEqual(b.tax, { put: 10.3, spent: 10, left: 0.3 });
  assert.deepEqual(b.dev, { put: 5, spent: 0, left: 5 });
});

test("validateSpend", () => {
  const ok = { envelope: "tax", amount: 10, date: "2026-12-28" };
  assert.equal(validateSpend(ok, "2026-12-28"), null);
  for (const bad of [{ envelope: "x" }, { amount: 0 }, { amount: -1 }, { amount: "" }, { amount: "abc" }, { amount: 0.001 }, { amount: 1e12 },
    { date: "28.12.2026" }, { date: "2026-02-31" }, { date: "2026-12-29" }]) assert.ok(validateSpend({ ...ok, ...bad }, "2026-12-28"), JSON.stringify(bad));
});

test("гард: деньги — из канона, запись выплаты — через paymentCalendarData, доступ — владелец", () => {
  const data = read("lib/moneySplitData.js"), route = read("app/api/cabinets/[id]/money-split/route.js");
  for (const f of ["wbProfitCabinet", "ozProfitCabinet", "loadPayoutForecasts", "receivePayout", "unmarkPaid"]) assert.match(data, new RegExp(f));
  assert.doesNotMatch(data + route, /ppvz_for_pay|accrued|finance_report|(INSERT INTO|UPDATE|DELETE FROM)\s+tenant\.dds_movements/);
  assert.equal([...route.matchAll(/requireRole:\s*"owner"/g)].length, [...route.matchAll(/export const (GET|POST)/g)].length);
  const cal = read("lib/paymentCalendarData.js");
  assert.match(cal.slice(cal.indexOf("function unmarkPaid"), cal.indexOf("function setPurchasePaidByRef")), /payout_splits SET reverted_at/);
});
