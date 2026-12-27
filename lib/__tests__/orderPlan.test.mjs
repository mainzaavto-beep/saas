import test from "node:test";
import assert from "node:assert/strict";
import {
  ORDER_PLAN_DEFAULTS, parseOrderPlanParams, dailyDemand, buildOrderPlan, splitBySizes, hasDup, aggregateSupply,
} from "../orderPlan.js";

const P = { cadence: 14, prodDays: 30, deliveryDays: 25, safetyDays: 14, firstOrder: "2026-11-23" };
const TODAY = "2026-11-20";
const dim = (ym) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).getUTCDate();
// план по 14 шт/день в каждом месяце от 2026-11 до last
function flat(perDay, from, to) {
  const out = [];
  let [y, m] = from.split("-").map(Number);
  for (;;) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    out.push({ period: ym, qty: perDay * dim(ym) });
    if (ym === to) break;
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}
const model = (o = {}) => ({
  articleId: 1, code: "BK006", name: "Модель", photo: null, hasCards: true,
  demand: flat(14, "2026-11", "2027-04"), stockNow: 0, ffNew: { arrived: 0, toMp: 0 },
  incoming: [], sizeWeights: [], ...o,
});
const run = (m, params = P, unmatched = []) => buildOrderPlan({ models: [m], params, today: TODAY, unmatched });

test("dailyDemand: Σ дней месяца = qty месяца", () => {
  const d = dailyDemand([{ period: "2026-12", qty: 310 }]);
  assert.equal(d.size, 31);
  assert.equal(d.get("2026-12-15"), 10);
  assert.equal([...d.values()].reduce((a, x) => a + x, 0), 310);
});

test("слоты: шаг и даты", () => {
  const r = run(model());
  assert.equal(r.slots[0].orderDt, "2026-11-23");
  assert.equal(r.slots[0].arrivalDt, "2027-01-17");
  assert.equal(r.slots[1].orderDt, "2026-12-07");
  assert.equal(r.slots[0].windowEnd, "2027-01-31");
});

test("одна модель без остатка: предложение = спрос окна + запас", () => {
  assert.equal(run(model()).rows[0].cells[0].qty, 392);
});

test("слот k+1 не закрывает дефицит повторно", () => {
  const c = run(model()).rows[0].cells;
  assert.equal(c[0].qty, 392);
  assert.equal(c[1].qty, 14 * 14);
  assert.equal(c[1].explain.stockAtArrival, 196);
});

test("поставленная партия гасит предложение", () => {
  const r = run(model({ incoming: [{ date: "2027-01-17", qty: 392, source: "plan", variant: "" }] }));
  assert.equal(r.rows[0].cells[0].qty, 0);
  assert.equal(r.rows[0].incomingTotal, 392);
});

test("дефицит до первого приезда", () => {
  const r = run(model({ stockNow: 100, demand: flat(10, "2026-11", "2027-04") }),
    { ...P, firstOrder: TODAY });
  // arrival_0 = 2026-11-20 + 55 = 2027-01-14; потери = 55*10 - 100
  // остаток 100 кончается 29.11, потери с 30.11 по 13.01 (день до приезда)
  assert.deepEqual(r.rows[0].deficit, { qty: 450, from: "2026-11-30", to: "2027-01-13" });
});

test("просроченный приезд = сегодня", () => {
  const r = run(model({ stockNow: 0, demand: flat(10, "2026-11", "2027-04"),
    incoming: [{ date: "2026-11-19", qty: 50, source: "order", variant: "" }] }), { ...P, firstOrder: TODAY });
  // 50 штук с сегодня на 5 дней спроса, потери = 55*10 - 50
  assert.equal(r.rows[0].deficit.qty, 500);
  assert.equal(r.rows[0].deficit.from, "2026-11-25");
});

test("конец горизонта плана", () => {
  const r = run(model({ demand: [...flat(14, "2026-11", "2027-01"), { period: "2027-02", qty: 0 }] }));
  const last = "2027-02-28";
  assert.equal(r.slots.length, 4); // приезды 01-17, 01-31, 02-14, 02-28
  const z = dailyDemand([{ period: "2027-02", qty: 0 }]);
  assert.equal(z.size, 28);
  assert.ok([...z.values()].every((v) => v === 0));
  for (const s of r.slots) assert.ok(s.arrivalDt <= last);
});

test("нет слотов в горизонте: дефицит считается до конца плана", () => {
  const r = run(model({ stockNow: 100, demand: [{ period: "2026-11", qty: 300 }] }));
  assert.equal(r.slots.length, 0);
  // 11 дней (20..30 нояб) по 10 шт = 110 против 100
  assert.deepEqual(r.rows[0].deficit, { qty: 10, from: "2026-11-30", to: "2026-11-30" });
});

test("модель без карточек", () => {
  const r = run(model({ hasCards: false, sizeWeights: [] }));
  assert.deepEqual(r.rows[0].cells[0].sizes, [{ variant: "", qty: 392 }]);
});

test("splitBySizes сохраняет сумму", () => {
  const w = [["XL", 40], ["S", 70], ["XS", 40], ["L", 90], ["M", 120]].map(([variant, weight]) => ({ variant, weight }));
  const r = splitBySizes(392, w);
  assert.equal(r.reduce((a, x) => a + x.qty, 0), 392);
  assert.deepEqual(r.map((x) => x.variant), ["XS", "S", "M", "L", "XL"]);
});

test("dupWarning", () => {
  const inc = (d1, d2) => [{ date: d1, qty: 1, source: "plan", variant: "" }, { date: d2, qty: 1, source: "order", variant: "" }];
  assert.equal(run(model({ incoming: inc("2027-01-10", "2027-01-15") })).rows[0].dupWarning, true);
  assert.equal(run(model({ incoming: inc("2027-01-10", "2027-02-10") })).rows[0].dupWarning, false);
  // исходные даты, а не «сегодня»: просроченные 2026-10-01 и 2026-11-10 далеко друг от друга
  assert.equal(run(model({ incoming: inc("2026-10-01", "2026-11-10") })).rows[0].dupWarning, false);
});

test("hasDup: порог — половина шага заказов, строго", () => {
  const inc = (d1, d2) => [{ date: d1, qty: 1, source: "plan" }, { date: d2, qty: 1, source: "order" }];
  // обычный ритм: партия k+1 приезжает ровно через шаг после заказа k — не задвоение
  assert.equal(hasDup(inc("2027-01-10", "2027-01-24"), 14), false);
  assert.equal(hasDup(inc("2027-01-10", "2027-01-15"), 14), true);
  assert.equal(hasDup(inc("2027-01-10", "2027-01-17"), 14), false); // 7 = 14/2, строго меньше
  assert.equal(hasDup(inc("2027-01-10", "2027-01-24"), 30), true);
  // через buildOrderPlan с шагом по умолчанию
  assert.equal(run(model({ incoming: inc("2027-01-10", "2027-01-24") })).rows[0].dupWarning, false);
});

test("aggregateSupply: черновики не поступление, приёмка по принятому количеству", () => {
  const part = (o) => ({ qty: 10, date: "2026-12-01", late: false, ...o });
  const row = (o) => ({ lineId: 1, orderId: 1, supplier: "S", orderDt: "2026-10-01", orderStatus: "production",
    groupKey: "a:7", groupLabel: "BK007", label: "BK007", variant: "M", prodDt: null, deliveryDt: "2026-12-01", parts: [], ...o });
  const rows = [
    row({ lineId: 1, orderId: 1, orderStatus: "draft", supplier: "Черновой", orderDt: "2026-11-15",
      parts: [part({ status: "draft", rest: true, qty: 50 })] }),
    row({ lineId: 2, orderId: 2, parts: [
      part({ status: "production", rest: true, qty: 5 }),
      part({ status: "accepted", shipmentId: 11, qty: 20, accepted: 18, date: "2026-11-10" }),
      part({ status: "accepted", shipmentId: 12, qty: 7, accepted: null, date: "2026-11-12" }),
      part({ status: "arrived", shipmentId: 13, qty: 4, date: "2026-11-15" }),
    ] }),
  ];
  const { per, unmatched } = aggregateSupply(rows, []);
  const p = per.get(7);
  assert.equal(p.arrived, 18 + 7); // принятое, иначе отправленное; «прибыло, не принято» — не приёмка
  assert.equal(p.ffStart, "2026-11-10");
  // поступления: остаток в производстве + прибывшее, но не принятое; черновик — нет
  assert.deepEqual(p.incoming.map((x) => x.qty).sort((a, b) => a - b), [4, 5]);
  assert.equal(p.last.supplier, "S"); // поставщик черновика не «последний»
  assert.deepEqual(unmatched, []);
});

test("aggregateSupply: черновик не попадает и в несопоставленное", () => {
  const rows = [{ lineId: 1, orderId: 1, supplier: "S", orderDt: "2026-11-01", orderStatus: "draft", groupKey: "l:x",
    groupLabel: "x", label: "x", variant: "", deliveryDt: "2026-12-01", parts: [{ status: "draft", rest: true, qty: 3, date: "2026-12-01" }] }];
  assert.deepEqual(aggregateSupply(rows, []).unmatched, []);
});

test("несопоставленное и ffNew/lastSupplier — проброс", () => {
  const u = [{ label: "x", qty: 5, source: "order" }];
  const r = run(model({ ffNew: { arrived: 10, toMp: 3 }, lastSupplier: "S1" }), P, u);
  assert.deepEqual(r.unmatched, u);
  assert.deepEqual(r.rows[0].ffNew, { arrived: 10, toMp: 3 });
  assert.equal(r.rows[0].lastSupplier, "S1");
  const r2 = run(model({ stockNow: 12, stockMp: 7, stockFf: 5 }));
  assert.equal(r2.rows[0].stockMp, 7);
  assert.equal(r2.rows[0].stockFf, 5);
});

test("parseOrderPlanParams", () => {
  const p = parseOrderPlanParams(new URLSearchParams("cadence=3&firstOrder=2026-01-01"), TODAY);
  assert.equal(p.cadence, 7);
  assert.equal(p.firstOrder, "2026-11-23"); // понедельник
  assert.equal(parseOrderPlanParams(new URLSearchParams(), "2026-11-23").firstOrder, "2026-11-23");
  assert.deepEqual(ORDER_PLAN_DEFAULTS, { cadence: 14, prodDays: 30, deliveryDays: 25, safetyDays: 14 });
});

test("yearScenarioDemand: Q1 как есть, апрель–декабрь = март, прочий план отброшен", async () => {
  const { yearScenarioDemand } = await import("../orderPlan.js");
  const d = yearScenarioDemand([
    { period: "2026-12", qty: 100 }, { period: "2027-01", qty: 0 }, { period: "2027-02", qty: 300 },
    { period: "2027-03", qty: 350 }, { period: "2027-04", qty: 999 }, { period: "2028-01", qty: 5 },
  ]);
  assert.deepEqual(d.map((x) => x.period), ["2026-12", "2027-01", "2027-02", "2027-03",
    "2027-04", "2027-05", "2027-06", "2027-07", "2027-08", "2027-09", "2027-10", "2027-11", "2027-12"]);
  assert.equal(d.find((x) => x.period === "2026-12").qty, 100);
  assert.ok(d.filter((x) => x.period >= "2027-04").every((x) => x.qty === 350));
});

test("yearScenarioDemand: нет марта — после марта спроса нет", async () => {
  const { yearScenarioDemand } = await import("../orderPlan.js");
  const d = yearScenarioDemand([{ period: "2027-01", qty: 10 }, { period: "2027-05", qty: 40 }]);
  assert.deepEqual(d, [{ period: "2027-01", qty: 10 }]);
});

test("yearScenarioDemand + buildOrderPlan: слоты до конца года", async () => {
  const { yearScenarioDemand } = await import("../orderPlan.js");
  const r = run(model({ demand: yearScenarioDemand(flat(14, "2026-11", "2027-06")) }));
  const last = r.slots[r.slots.length - 1];
  assert.ok(last.arrivalDt <= "2027-12-31" && last.arrivalDt > "2027-12-17");
  assert.ok(r.rows[0].cells.every((c) => c.qty >= 0));
});

test("aggregateSupply: приёмка, заказанное и план по размерам (для «Честного знака»)", () => {
  const part = (o) => ({ qty: 10, date: "2026-12-01", late: false, ...o });
  const row = (o) => ({ lineId: 1, orderId: 1, supplier: "S", orderDt: "2026-10-01", orderStatus: "production",
    groupKey: "a:7", groupLabel: "BK007", label: "BK007", variant: "M", prodDt: null, deliveryDt: "2026-12-01", parts: [], ...o });
  const rows = [
    row({ lineId: 1, variant: "S", parts: [part({ status: "accepted", shipmentId: 11, qty: 5, accepted: 5, date: "2026-11-10" })] }),
    row({ lineId: 2, variant: " m ", parts: [
      part({ status: "accepted", shipmentId: 12, qty: 3, accepted: null, date: "2026-11-12" }),
      part({ status: "production", rest: true, qty: 4 }),
    ] }),
    row({ lineId: 3, orderId: 3, orderStatus: "draft", variant: "S", parts: [part({ status: "draft", rest: true, qty: 50 })] }),
  ];
  const plan = [{ id: "p:1", source: "plan", status: "planned", groupKey: "a:7", variant: "S", qty: 6, deliveryDt: "2027-01-10" }];
  const p = aggregateSupply(rows, plan).per.get(7);
  assert.equal(p.arrived, 8);
  assert.deepEqual(Object.fromEntries(p.arrivedBy), { s: 5, m: 3 });
  assert.deepEqual(Object.fromEntries(p.orderedBy), { m: 4 });
  assert.deepEqual(Object.fromEntries(p.plannedBy), { s: 6 });
});

test("aggregateSupply: принятое без модели → unmatchedAccepted (по названию и размеру), не в unmatched", () => {
  const row = (o) => ({ lineId: 1, orderId: 1, supplier: "S", orderDt: "2026-11-01", orderStatus: "production", groupKey: "l:ng25180",
    groupLabel: "NG25180", label: "NG25180", variant: "M", deliveryDt: "2026-12-01", parts: [], ...o });
  const rows = [
    row({ lineId: 1, parts: [{ status: "accepted", shipmentId: 5, qty: 10, accepted: 9, date: "2026-12-01" }] }),
    row({ lineId: 2, variant: "L", parts: [{ status: "accepted", shipmentId: 5, qty: 4, accepted: null, date: "2026-12-01" }] }),
    row({ lineId: 3, parts: [{ status: "accepted", shipmentId: 6, qty: 3, accepted: 3, date: "2026-12-02" }] }),
  ];
  const r = aggregateSupply(rows, [], { entryLabel: (e) => `маска:${e.groupLabel}` });
  assert.deepEqual(r.unmatched, []);
  assert.deepEqual(r.unmatchedAccepted, [
    { label: "маска:NG25180", variant: "M", qty: 12 },
    { label: "маска:NG25180", variant: "L", qty: 4 },
  ]);
});
