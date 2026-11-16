// «График» денег по товарам: чистое ядро lib/moneySchedule.js. Запуск: node --test lib/__tests__/moneySchedule.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  orderOutflows, unitCostByGroup, planOutflows, inflowEntries, buildMoneyGrid, validateProductInput, sellDaysOf,
  PAYOUT_LAG_DAYS, SELL_DAYS_DEFAULT, REMAINING_WHAT,
} from "../moneySchedule.js";
import { calcOrder } from "../purchaseOrders.js";
import { buildItems } from "../purchaseItems.js";
import { orderEntries, planEntries } from "../productionPlan.js";

const TODAY = "2026-11-16"; // понедельник
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} ≠ ${b}`);
const sum = (xs) => xs.reduce((s, e) => s + e.amount, 0);

function bundle({ id = 1, status = "ordered", rate = 13, payments = [], lines, shipments = [], shipmentLines = [] }) {
  const order = { id, order_no: String(id), supplier: "Фабрика", order_dt: "2026-11-01", rate_cny: rate, status };
  const b = { order, payments, lines, shipments, shipmentLines };
  return { ...b, calc: calcOrder(b) };
}
const LINES = [
  { id: 11, order_id: 1, label: "Сердце-белый", variant: "S", qty: 100, price_cny: 20, weight_kg: 0.1 },
  { id: 12, order_id: 1, label: "Сердце-белый", variant: "M", qty: 100, price_cny: 20, weight_kg: 0.3 },
  { id: 13, order_id: 1, label: "Сердце-черный", variant: "S", qty: 50, price_cny: 40, weight_kg: 0.2 },
];

test("оплата товара раскладывается по сумме позиции в ¥, Σ = сумма календаря", () => {
  const b = bundle({ payments: [{ id: 7, order_id: 1, kind: "prepay", currency: "cny", amount: 3000, rate: 13 }], lines: LINES });
  const { rows } = buildItems([b], { today: TODAY });
  const mv = [{ source_ref: "order:1:pay:7", date: "2026-11-20", amount: 39000, status: "planned" }];
  const out = orderOutflows({ bundles: [b], rows, movements: mv }).filter((e) => !e.estimate);
  close(sum(out), 39000, "Σ");
  // суммы позиций в ¥: 2000, 2000, 2000 → по трети
  for (const e of out) close(e.amount, 13000, `строка ${e.lineId}`);
  assert.ok(out.every((e) => e.date === "2026-11-20" && !e.done && e.flow === "out"));
  assert.deepEqual(new Set(out.map((e) => e.groupLabel)), new Set(["Сердце-белый", "Сердце-черный"]));
});

test("прочее и логистика отправки — по весу; оплаченное — done", () => {
  const b = bundle({
    payments: [{ id: 8, order_id: 1, kind: "other", currency: "rub", amount: 600, rate: null }],
    lines: LINES,
    shipments: [{ id: 5, order_id: 1, status: "transit", cargo_rub: 1000, ff_rub: 0 }],
    shipmentLines: [{ shipment_id: 5, line_id: 11, qty_shipped: 100 }, { shipment_id: 5, line_id: 12, qty_shipped: 100 }],
  });
  const { rows } = buildItems([b], { today: TODAY });
  const mv = [
    { source_ref: "order:1:pay:8", date: "2026-11-10", amount: 600, status: "paid" },
    { source_ref: "order:1:ship:5:cargo", date: "2026-11-25", amount: 1000, status: "planned" },
  ];
  const out = orderOutflows({ bundles: [b], rows, movements: mv }).filter((e) => !e.estimate);
  const other = out.filter((e) => e.ref === "order:1:pay:8");
  // веса: 100×0.1=10, 100×0.3=30, 50×0.2=10 → 120/360/120
  close(other.find((e) => e.lineId === 12).amount, 360, "прочее по весу");
  assert.ok(other.every((e) => e.done));
  const cargo = out.filter((e) => e.ref.endsWith(":cargo"));
  close(cargo.find((e) => e.lineId === 11).amount, 250, "карго 11");
  close(cargo.find((e) => e.lineId === 12).amount, 750, "карго 12");
  assert.equal(cargo.length, 2);
});

test("строка без заказа/позиций — «не разнесено», сумма не теряется", () => {
  const out = orderOutflows({ bundles: [], rows: [], movements: [{ source_ref: "order:99:pay:1", date: "2026-11-20", amount: 500, status: "planned" }] });
  assert.equal(out.length, 1);
  assert.equal(out[0].groupKey, "x:order:99");
  close(out[0].amount, 500, "Σ");
});

test("не внесённая доплата = (сумма ¥ − оплаты ¥) × плановый курс, на дату производства; закрытый заказ — нет", () => {
  const b = bundle({ payments: [{ id: 7, order_id: 1, kind: "prepay", currency: "cny", amount: 3000, rate: 13 }], lines: LINES });
  const { rows } = buildItems([b], { today: TODAY });
  const est = orderOutflows({ bundles: [b], rows, movements: [] }).filter((e) => e.estimate);
  close(sum(est), 3000 * 13, "остаток 3000 ¥");
  assert.ok(est.every((e) => e.what === REMAINING_WHAT && e.date === rows.find((r) => r.lineId === e.lineId).prodDt));
  const closed = bundle({ status: "closed", lines: LINES });
  assert.equal(orderOutflows({ bundles: [closed], rows: buildItems([closed], { today: TODAY }).rows }).length, 0);
});

test("партия плана — по средней цене товара в заказах; товар без заказов — missing", () => {
  const b = bundle({ lines: LINES });
  const { rows } = buildItems([b], { today: TODAY });
  const uc = unitCostByGroup([b], rows);
  close(uc.get("l:сердце-белый"), 260, "20 ¥ × 13");
  const plans = planEntries([{ id: 1, label: "Сердце-белый", variant: "L", qty: 10, prod_dt: "2027-01-10" },
    { id: 2, label: "Новинка", qty: 5, delivery_dt: "2027-02-01" }]);
  const { entries, missing } = planOutflows(plans, uc);
  assert.equal(entries.length, 1);
  close(entries[0].amount, 2600, "10 × 260");
  assert.equal(entries[0].date, "2027-01-10");
  assert.deepEqual(missing.map((m) => m.label), ["Новинка"]);
});

test("поступления: равномерно за дни продажи, через лаг, прошедшее не показывается, Σ будущего верна", () => {
  const e = { id: "p:1", groupKey: "l:x", groupLabel: "X", label: "X", variant: "", qty: 100, deliveryDt: "2026-11-02", source: "plan" };
  const { entries, noPrice } = inflowEntries([e], { "l:x": { unit_payout: 500, sell_days: 10 } }, { today: TODAY });
  // продажи 02.11..11.11, выплаты 16.11..25.11 — все в будущем (16.11 = сегодня)
  assert.equal(entries.length, 10);
  close(sum(entries), 50000, "100 × 500");
  assert.equal(entries[0].date, "2026-11-16");
  const late = inflowEntries([{ ...e, deliveryDt: "2026-10-30" }], { "l:x": { unit_payout: 500, sell_days: 10 } }, { today: TODAY });
  assert.equal(late.entries.length, 7); // выплаты 13.11..22.11, 13–15 уже прошли
  assert.deepEqual(noPrice, []);
  const none = inflowEntries([e], {}, { today: TODAY });
  assert.equal(none.entries.length, 0);
  assert.deepEqual(none.noPrice, [{ key: "l:x", label: "X", qty: 100 }]);
  assert.equal(sellDaysOf({}), SELL_DAYS_DEFAULT);
  assert.equal(PAYOUT_LAG_DAYS, 14);
});

test("сетка: виды, просрочено, скрытие оплаченного, сальдо нарастающим", () => {
  const base = { groupKey: "l:a", groupLabel: "A", label: "A", variant: "S", supplier: "F", source: "order" };
  const es = [
    { ...base, id: 1, flow: "out", amount: 1000, date: "2026-11-10", done: false, estimate: false },  // просрочено
    { ...base, id: 2, flow: "out", amount: 500, date: "2026-11-17", done: true, estimate: false },    // оплачено, в сетке
    { ...base, id: 3, flow: "out", amount: 700, date: "2026-10-01", done: true, estimate: false },    // раньше сетки
    { ...base, id: 4, flow: "in", amount: 300, date: "2026-11-24", done: false, estimate: true },
    { ...base, id: 5, flow: "in", amount: 100, date: "2028-01-01", done: false, estimate: true },     // позже
  ];
  const g = buildMoneyGrid(es, { mode: "all", scale: "week", today: TODAY });
  assert.equal(g.columns[0].key, "late");
  assert.equal(g.columns.at(-1).key, "later");
  close(g.totals.late, 1000, "просрочено");
  close(g.hidden.before, 700, "до сетки");
  close(g.totals.out, 1500, "платежи");
  close(g.totals.in, 400, "поступления");
  close(g.running.later, 400 - 1500, "сальдо в конце");
  close(g.running.late, -1000, "сальдо после «Просрочено»");
  assert.equal(g.groups[0].sizes[0].variant, "S");
  const onlyIn = buildMoneyGrid(es, { mode: "in", today: TODAY });
  close(onlyIn.totals.out, 0, "в «Поступлениях» платежей нет");
  const noPaid = buildMoneyGrid(es, { mode: "out", today: TODAY, showDone: false });
  close(noPaid.hidden.paid, 1200, "оплаченное скрыто");
  close(noPaid.totals.out, 1000, "остался неоплаченный");
  const months = buildMoneyGrid(es, { mode: "all", scale: "month", today: TODAY });
  close(months.totals.cells["2026-11"].in, 300, "месяц");
});

test("сквозная: заказ → Σ платежей по календарю в сетке = Σ календаря", () => {
  const b = bundle({ payments: [{ id: 7, order_id: 1, kind: "prepay", currency: "cny", amount: 6000, rate: 13 }], lines: LINES });
  const { rows } = buildItems([b], { today: TODAY });
  const mv = [{ source_ref: "order:1:pay:7", date: "2026-12-01", amount: 78000, status: "planned" }];
  const outs = orderOutflows({ bundles: [b], rows, movements: mv });
  assert.equal(outs.filter((e) => e.estimate).length, 0, "всё оплачено — оценки нет");
  const g = buildMoneyGrid(outs, { mode: "out", scale: "month", today: TODAY });
  close(g.totals.out, 78000, "Σ сетки");
  const qty = orderEntries(rows);
  const inf = inflowEntries(qty, { "l:сердце-белый": { unit_payout: 400, sell_days: 30 } }, { today: TODAY });
  assert.ok(inf.entries.length > 0);
  assert.deepEqual(inf.noPrice.map((n) => n.key), ["l:сердце-черный"]);
});

test("ввод параметров товара", () => {
  assert.deepEqual(validateProductInput({ key: "l:x", unit_payout: "1 250,5", sell_days: 45 }).value, { key: "l:x", unit_payout: 1250.5, sell_days: 45 });
  assert.deepEqual(validateProductInput({ key: "a:7", unit_payout: "", sell_days: "" }).value, { key: "a:7", unit_payout: null, sell_days: null });
  assert.equal(validateProductInput({ key: "x:order:1", unit_payout: 1 }).ok, false);
  assert.equal(validateProductInput({ key: "l:x", unit_payout: -1 }).ok, false);
  assert.equal(validateProductInput({ key: "l:x", sell_days: 0 }).ok, false);
  assert.equal(validateProductInput({ key: "l:x", sell_days: 1.5 }).ok, false);
});
