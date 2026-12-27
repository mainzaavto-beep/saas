// lib/__tests__/mpSupplyState.test.mjs — двухэтапное списание с ФФ по поставкам на МП (21.12.2026).
import test from "node:test";
import assert from "node:assert/strict";
import { classifyWbItem, classifyOzonItem, sumSupplyBySize, outBySize, supplySummary } from "../mpSupplyState.js";

const today = "2026-12-21";
const wb = (o = {}) => ({ platform: "wb", status: "2", declared: 10, accepted: null, acceptedLive: 0, unloading: 0,
  readyForSale: 0, factDate: null, actualWarehouseId: null, deleted: false, shippedAt: null, size: "S", ...o });
const oz = (o = {}) => ({ platform: "ozon", status: "READY_TO_SUPPLY", declared: 10, accepted: null, shippedAt: null, size: "S", ...o });
const pick = (c) => [c.state, c.provisional, c.final, c.shortage];

test("WB: запланирована без сигналов и отметки — не списано", () => {
  assert.deepEqual(pick(classifyWbItem(wb(), { today })), ["planned", 0, 0, 0]);
  assert.deepEqual(pick(classifyWbItem(wb({ status: "3" }), { today })), ["planned", 0, 0, 0]);
});

test("WB: ручная отметка — едет, предварительно заявленное", () => {
  assert.deepEqual(pick(classifyWbItem(wb({ shippedAt: "2026-12-20T10:00:00Z" }), { today })), ["shipped", 10, 0, 0]);
});

test("WB: сигналы склада WB — принимается", () => {
  for (const o of [{ status: "4" }, { status: "6" }, { unloading: 3 }, { acceptedLive: 2 }, { actualWarehouseId: 5 }])
    assert.deepEqual(pick(classifyWbItem(wb(o), { today })), ["accepting", 10, 0, 0], JSON.stringify(o));
});

test("WB: принято, в продаже — окончательно; часть ещё не в продаже — остаток предварительно", () => {
  assert.deepEqual(pick(classifyWbItem(wb({ status: "5", factDate: "2026-12-20", accepted: 10, readyForSale: 10 }), { today })),
    ["accepted", 0, 10, 0]);
  assert.deepEqual(pick(classifyWbItem(wb({ status: "5", factDate: "2026-12-20", accepted: 10, readyForSale: 6 }), { today })),
    ["accepting", 4, 6, 0]);
});

test("WB: недостача при приёмке — отдельно, не на ФФ", () => {
  assert.deepEqual(pick(classifyWbItem(wb({ status: "5", factDate: "2026-12-20", accepted: 8, readyForSale: 8 }), { today })),
    ["accepted", 0, 8, 2]);
});

test("WB: не в продаже дольше READY_DAYS или поле пустое (старые строки) — всё принятое окончательно", () => {
  assert.deepEqual(pick(classifyWbItem(wb({ status: "5", factDate: "2026-12-01", accepted: 10, readyForSale: 3 }), { today })),
    ["accepted", 0, 10, 0]);
  assert.deepEqual(pick(classifyWbItem(wb({ status: "5", factDate: "2026-12-20", accepted: 10, readyForSale: null }), { today })),
    ["accepted", 0, 10, 0]);
});

test("WB: удалена — отменена, даже с ручной отметкой", () => {
  assert.deepEqual(pick(classifyWbItem(wb({ deleted: true, shippedAt: "2026-12-20" }), { today })), ["cancelled", 0, 0, 0]);
});

test("Ozon: состояния", () => {
  assert.deepEqual(pick(classifyOzonItem(oz({ status: "DATA_FILLING" }))), ["planned", 0, 0, 0]);
  assert.deepEqual(pick(classifyOzonItem(oz())), ["planned", 0, 0, 0]);
  assert.deepEqual(pick(classifyOzonItem(oz({ shippedAt: "2026-12-20" }))), ["shipped", 10, 0, 0]);
  assert.deepEqual(pick(classifyOzonItem(oz({ status: "IN_TRANSIT" }))), ["shipped", 10, 0, 0]);
  assert.deepEqual(pick(classifyOzonItem(oz({ status: "ACCEPTED_AT_SUPPLY_WAREHOUSE" }))), ["shipped", 10, 0, 0]);
  assert.deepEqual(pick(classifyOzonItem(oz({ status: "ACCEPTANCE_AT_STORAGE_WAREHOUSE" }))), ["accepting", 10, 0, 0]);
  assert.deepEqual(pick(classifyOzonItem(oz({ status: "COMPLETED" }))), ["accepted", 0, 10, 0]);
  assert.deepEqual(pick(classifyOzonItem(oz({ status: "COMPLETED", accepted: 7 }))), ["accepted", 0, 7, 3]);
  for (const s of ["CANCELLED", "OVERDUE", "REJECTED_AT_SUPPLY_WAREHOUSE"])
    assert.deepEqual(pick(classifyOzonItem(oz({ status: s, shippedAt: "2026-12-20" }))), ["cancelled", 0, 0, 0], s);
});

test("Σ по размерам и площадкам; ушло = предв. + оконч. + недостача", () => {
  const items = [
    wb({ size: "S", shippedAt: "2026-12-20" }),
    wb({ size: "M", status: "5", factDate: "2026-12-20", declared: 5, accepted: 4, readyForSale: 4 }),
    oz({ size: "S", status: "COMPLETED", declared: 3 }),
    oz({ size: "M", status: "CANCELLED", declared: 100 }),
  ];
  const s = sumSupplyBySize(items, { today });
  assert.equal(s.wb.provisional.get("s"), 10);
  assert.equal(s.wb.final.get("m"), 4);
  assert.equal(s.wb.shortage.get("m"), 1);
  assert.equal(s.ozon.final.get("s"), 3);
  assert.equal(s.ozon.final.get("m"), undefined);
  const out = outBySize(s);
  assert.equal(out.get("s"), 13);
  assert.equal(out.get("m"), 5);
});

test("поставка: состояние, «зависла», «отмечена, но отменена»", () => {
  const a = supplySummary([wb({ shippedAt: "2026-12-01T09:00:00Z" }), wb({ size: "M", shippedAt: "2026-12-01T09:00:00Z" })], { today });
  assert.equal(a.state, "shipped");
  assert.equal(a.provisional, 20);
  assert.equal(a.stuck, true);
  const b = supplySummary([wb({ shippedAt: "2026-12-15" })], { today });
  assert.equal(b.stuck, false);
  const c = supplySummary([wb({ deleted: true, shippedAt: "2026-12-15" })], { today });
  assert.deepEqual([c.state, c.markedButCancelled, c.provisional], ["cancelled", true, 0]);
  const d = supplySummary([wb({ status: "5", factDate: "2026-12-20", accepted: 10, readyForSale: 10 }),
    wb({ size: "M", status: "5", factDate: "2026-12-20", accepted: 10, readyForSale: 4 })], { today });
  assert.equal(d.state, "accepting");
});
