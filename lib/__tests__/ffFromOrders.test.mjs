// lib/__tests__/ffFromOrders.test.mjs — блок «На ФФ из закупок ≈» на /inventory (02.12.2026).
import test from "node:test";
import assert from "node:assert/strict";
import { buildFfFromOrders, buildSupplyList } from "../ffFromOrders.js";
import { ffLeft, aggregateSupply } from "../orderPlan.js";
import { makePrivacy, NO_MODEL } from "../supplierPrivacy.js";

const art = (id, o = {}) => ({ id, code: `BK00${id}`, name: `Модель ${id}`, photo: null, links: [{ nm_id: 100 + id, product_id: null }], ...o });
const per = (sizes) => ({
  arrivedBy: new Map(Object.entries(sizes).map(([k, q]) => [k.toLowerCase(), q])),
  variants: new Map(Object.keys(sizes).map((k) => [k.toLowerCase(), { variant: k, qty: sizes[k] }])),
});
const M = (o = {}) => new Map(Object.entries(o).map(([k, q]) => [k.toLowerCase(), q]));
// С 21.12.2026 toMp — sumSupplyBySize: { wb, ozon } × { provisional, final, shortage }. wb/ozon здесь — окончательно.
const mp = (wb = {}, ozon = {}, x = {}) => ({
  wb: { provisional: M(x.wbProv), final: M(wb), shortage: M(x.wbShort) },
  ozon: { provisional: M(x.ozProv), final: M(ozon), shortage: M(x.ozShort) },
});

test("обычная модель: по размерам принято − WB − Ozon, модель = Σ размеров, размеры по порядку", () => {
  const r = buildFfFromOrders({
    directory: [art(1)], per: new Map([[1, per({ L: 20, S: 10 })]]), toMp: new Map([[1, mp({ S: 3 }, { L: 5 })]]),
  });
  assert.equal(r.models.length, 1);
  const m = r.models[0];
  assert.equal(m.hasCards, true);
  assert.deepEqual(m.sizes, [
    { size: "S", accepted: 10, transit: 0, toWb: 3, toOzon: 0, shortage: 0, ff: 7 },
    { size: "L", accepted: 20, transit: 0, toWb: 0, toOzon: 5, shortage: 0, ff: 15 },
  ]);
  assert.deepEqual([m.accepted, m.toWb, m.toOzon, m.ff], [30, 3, 5, 22]);
  assert.deepEqual(r.totals, { accepted: 30, transit: 0, toWb: 3, toOzon: 5, shortage: 0, ff: 22 });
});

test("ушло на МП больше принятого → 0, не минус", () => {
  const r = buildFfFromOrders({ directory: [art(1)], per: new Map([[1, per({ M: 4 })]]), toMp: new Map([[1, mp({ M: 9 })]]) });
  assert.equal(r.models[0].sizes[0].ff, 0);
  assert.equal(r.models[0].ff, 0);
});

test("модель без карточек: ушло — null, на ФФ = принято, в итог «ушло» не входит", () => {
  const r = buildFfFromOrders({ directory: [art(2, { links: [] })], per: new Map([[2, per({ XL: 6 })]]), toMp: new Map() });
  const m = r.models[0];
  assert.equal(m.hasCards, false);
  assert.deepEqual(m.sizes, [{ size: "XL", accepted: 6, transit: null, toWb: null, toOzon: null, shortage: null, ff: 6 }]);
  assert.deepEqual([m.toWb, m.toOzon, m.ff], [null, null, 6]);
  assert.deepEqual(r.totals, { accepted: 6, transit: 0, toWb: 0, toOzon: 0, shortage: 0, ff: 6 });
});

test("размер, ушедший на МП, но не принятый из заказов, строки не даёт; модель без принятого не выводится", () => {
  const r = buildFfFromOrders({
    directory: [art(1), art(3)],
    per: new Map([[1, per({ S: 5 })], [3, { arrivedBy: new Map(), variants: new Map() }]]),
    toMp: new Map([[1, mp({ S: 1, XXL: 40 })]]),
  });
  assert.deepEqual(r.models.map((m) => m.articleId), [1]);
  assert.deepEqual(r.models[0].sizes.map((s) => s.size), ["S"]);
  assert.equal(r.totals.toWb, 1);
});

test("сортировка по остатку ↓, несопоставленное проходит как есть", () => {
  const un = [{ label: "Поставщик 1 · товар", variant: "M", qty: 7 }];
  const r = buildFfFromOrders({
    directory: [art(1), art(2)], per: new Map([[1, per({ M: 2 })], [2, per({ M: 9 })]]), toMp: new Map(), unmatchedAccepted: un,
  });
  assert.deepEqual(r.models.map((m) => m.articleId), [2, 1]);
  assert.deepEqual(r.unmatched, un);
});

test("одна формула с «Честным знаком»: ff размера = ffLeft(принято, WB + Ozon)", () => {
  assert.equal(ffLeft(10, 3), 7);
  assert.equal(ffLeft(4, 9), 0);
  const r = buildFfFromOrders({ directory: [art(1)], per: new Map([[1, per({ M: 10, L: 4 })]]), toMp: new Map([[1, mp({ M: 2, L: 3 }, { M: 1, L: 5 })]]) });
  for (const s of r.models[0].sizes) assert.equal(s.ff, ffLeft(s.accepted, s.toWb + s.toOzon));
});

test("сотруднику принятое без модели — без кода фабрики", () => {
  const rows = [{ lineId: 1, orderId: 1, supplier: "Фабрика", orderDt: "2026-11-01", orderStatus: "production", groupKey: "l:zz999 factory",
    groupLabel: "ZZ999 factory", label: "ZZ999 factory", variant: "M", deliveryDt: "2026-12-01",
    parts: [{ status: "accepted", shipmentId: 1, qty: 9, accepted: 9, date: "2026-12-01" }] }];
  const ctx = makePrivacy({ role: "manager", secret: "t" });
  const { unmatchedAccepted } = aggregateSupply(rows, [], { entryLabel: (e) => ctx.entry(e).groupLabel });
  assert.deepEqual(unmatchedAccepted, [{ label: NO_MODEL, variant: "M", qty: 9 }]);
  assert.ok(!JSON.stringify(unmatchedAccepted).includes("ZZ999"));
});

test("двухэтапное списание: едет на МП и недостача уменьшают ФФ, видны отдельно", () => {
  const r = buildFfFromOrders({ directory: [art(1)], per: new Map([[1, per({ M: 20 })]]),
    toMp: new Map([[1, mp({ M: 4 }, {}, { wbProv: { M: 5 }, ozProv: { M: 2 }, wbShort: { M: 1 } })]]) });
  const s = r.models[0].sizes[0];
  assert.deepEqual([s.transit, s.toWb, s.toOzon, s.shortage, s.ff], [7, 4, 0, 1, 8]);
  assert.equal(s.ff, ffLeft(s.accepted, s.transit + s.toWb + s.toOzon + s.shortage));
});

test("список поставок: только с карточками справочника, отменённые без отметки скрыты, едущие сверху", () => {
  const today = "2026-12-21";
  const it = (o) => ({ platform: "wb", sku: 101, size: "S", status: "2", declared: 5, deleted: false, shippedAt: null, ...o });
  const { list, cancelledHidden } = buildSupplyList([art(1)], [
    it({ supplyId: 1, supplyDate: "2026-12-27" }),
    it({ supplyId: 2, supplyDate: "2026-12-20", shippedAt: "2026-12-20T08:00:00Z" }),
    it({ supplyId: 2, size: "M", supplyDate: "2026-12-20", shippedAt: "2026-12-20T08:00:00Z" }),
    it({ supplyId: 3, deleted: true }),
    it({ supplyId: 4, deleted: true, shippedAt: "2026-12-19T08:00:00Z" }),
    it({ supplyId: 5, sku: 999 }),
  ], today);
  assert.deepEqual(list.map((x) => [x.supplyId, x.state]), [[2, "shipped"], [1, "planned"], [4, "cancelled"]]);
  assert.equal(cancelledHidden, 1);
  assert.deepEqual(list[0].models, [{ code: "BK001", qty: 10 }]);
  assert.equal(list[0].provisional, 10);
  assert.equal(list[2].markedButCancelled, true);
});
