// lib/__tests__/purchaseNeed.test.mjs — страница «Потребность» (06.10.2026):
// товар = связная компонента позиций склада и артикулов МП; остаток = МП + свой склад + в пути.
import test from "node:test";
import assert from "node:assert/strict";
import { buildPurchaseNeed, splitByWeight } from "../purchaseNeed.js";

const opts = { windowDays: 7, horizonDays: 30 };

test("WB и Ozon одной позиции склада — одна строка, остатки и продажи суммируются", () => {
  const out = buildPurchaseNeed({
    positions: [{ id: 1, internal_name: "Камера", qty: 10, unit_cost: 500, skus: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }],
    mpStock: [{ platform: "wb", sku_key: 11, available: 20, inWayFrom: 2 }, { platform: "ozon", sku_key: 22, available: 5, inWayFrom: 0 }],
    orders: [{ platform: "wb", sku_key: 11, qty: 14 }, { platform: "ozon", sku_key: 22, qty: 7 }],
    ...opts,
  });
  assert.equal(out.rows.length, 1);
  const r = out.rows[0];
  assert.equal(r.mpQty, 25);
  assert.equal(r.ownQty, 10);
  assert.equal(r.transitQty, 2);
  assert.equal(r.velocity, 3); // (14 + 7) / 7
  assert.equal(r.coverageDays, 37 / 3);
  assert.equal(r.needQty, 90 - 37); // 3 × 30 − (25 + 10 + 2)
  assert.equal(r.unitCost, 500);
  assert.equal(r.needCost, 53 * 500);
  assert.deepEqual(r.skus, { wb: [11], ozon: [22] });
});

test("артикул без привязки — отдельная строка своей площадки", () => {
  const out = buildPurchaseNeed({
    positions: [],
    mpStock: [{ platform: "wb", sku_key: 11, available: 3, name: "Чехол", cost: 100 }],
    orders: [{ platform: "wb", sku_key: 11, qty: 7 }],
    ...opts,
  });
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].name, "Чехол");
  assert.equal(out.rows[0].needQty, 27);
  assert.equal(out.rows[0].unitCost, 100);
});

test("две позиции с общим артикулом сливаются транзитивно", () => {
  const out = buildPurchaseNeed({
    positions: [
      { id: 1, internal_name: "A", qty: 4, skus: [{ platform: "wb", sku_key: 11 }] },
      { id: 2, internal_name: "A2", qty: 6, skus: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] },
    ],
    mpStock: [], orders: [], ...opts,
  });
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].ownQty, 10);
});

test("позиция склада без артикула — в список «без привязки», не в строки", () => {
  const out = buildPurchaseNeed({
    positions: [{ id: 5, internal_name: "Коробки", qty: 100, skus: [] }],
    mpStock: [], orders: [], ...opts,
  });
  assert.equal(out.rows.length, 0);
  assert.deepEqual(out.unlinked, [{ id: 5, name: "Коробки", qty: 100 }]);
});

test("неактивные артикулы скрыты; товар с хотя бы одним активным артикулом виден целиком", () => {
  const status = { "wb|11|0": "inactive", "wb|33|0": "inactive" };
  const out = buildPurchaseNeed({
    positions: [{ id: 1, internal_name: "A", qty: 1, skus: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }],
    mpStock: [{ platform: "wb", sku_key: 11, available: 5 }, { platform: "wb", sku_key: 33, available: 9 }],
    orders: [], status, ...opts,
  });
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].mpQty, 5);
});

test("без продаж: скорость 0, хватит «—», закупать 0; пустые строки (0 остатка и 0 продаж) не показываются", () => {
  const out = buildPurchaseNeed({
    positions: [],
    mpStock: [{ platform: "wb", sku_key: 11, available: 5 }, { platform: "wb", sku_key: 12, available: 0 }],
    orders: [], ...opts,
  });
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].velocity, 0);
  assert.equal(out.rows[0].coverageDays, null);
  assert.equal(out.rows[0].needQty, 0);
});

test("в пути на МП по документу отгрузки зачисляется товару позиции", () => {
  const out = buildPurchaseNeed({
    positions: [{ id: 1, internal_name: "A", qty: 0, skus: [{ platform: "wb", sku_key: 11 }] }],
    mpStock: [], orders: [{ platform: "wb", sku_key: 11, qty: 7 }],
    inTransit: [{ ff_inventory_id: 1, qty: 20 }], ...opts,
  });
  assert.equal(out.rows[0].transitQty, 20);
  assert.equal(out.rows[0].needQty, 10);
});

test("сортировка: сначала по «хватит на» (меньше — выше), без продаж — в конце; итоги", () => {
  const out = buildPurchaseNeed({
    positions: [],
    mpStock: [
      { platform: "wb", sku_key: 1, available: 70, cost: 10 },
      { platform: "wb", sku_key: 2, available: 7, cost: 10 },
      { platform: "wb", sku_key: 3, available: 5 },
    ],
    orders: [{ platform: "wb", sku_key: 1, qty: 7 }, { platform: "wb", sku_key: 2, qty: 7 }],
    ...opts,
  });
  assert.deepEqual(out.rows.map((r) => r.skus.wb[0]), [2, 1, 3]);
  assert.deepEqual(out.totals, { items: 3, toBuyItems: 1, needQty: 23, needCost: 230, orderedQty: 0, needQtyOrdered: 23, needCostOrdered: 230,
    plannedQty: 0, needQtyPlanned: 23, needCostPlanned: 230 });
});

test("горизонт меняет потребность", () => {
  const inp = { positions: [], mpStock: [{ platform: "wb", sku_key: 1, available: 0 }], orders: [{ platform: "wb", sku_key: 1, qty: 7 }] };
  assert.equal(buildPurchaseNeed({ ...inp, windowDays: 7, horizonDays: 30 }).rows[0].needQty, 30);
  assert.equal(buildPurchaseNeed({ ...inp, windowDays: 7, horizonDays: 45 }).rows[0].needQty, 45);
});

test("фильтр площадки: только артикулы и отгрузки площадки, свой склад целиком", () => {
  const inp = {
    positions: [{ id: 1, internal_name: "Камера", qty: 10, skus: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }],
    mpStock: [{ platform: "wb", sku_key: 11, available: 20, inWayFrom: 2 }, { platform: "ozon", sku_key: 22, available: 5 }, { platform: "ozon", sku_key: 33, available: 4 }],
    orders: [{ platform: "wb", sku_key: 11, qty: 14 }, { platform: "ozon", sku_key: 22, qty: 7 }],
    inTransit: [{ ff_inventory_id: 1, qty: 3, platform: "wb" }, { ff_inventory_id: 1, qty: 6, platform: "ozon" }],
    ...opts,
  };
  const wb = buildPurchaseNeed({ ...inp, platform: "wb" });
  assert.equal(wb.rows.length, 1);
  assert.deepEqual(wb.rows[0].skus, { wb: [11], ozon: [] });
  assert.equal(wb.rows[0].mpQty, 20);
  assert.equal(wb.rows[0].ownQty, 10);
  assert.equal(wb.rows[0].transitQty, 5);
  assert.equal(wb.rows[0].ordersQty, 14);
  const oz = buildPurchaseNeed({ ...inp, platform: "ozon" });
  assert.equal(oz.rows.length, 2);
  assert.equal(oz.rows.find((r) => r.skus.ozon[0] === 22).transitQty, 6);
  assert.equal(buildPurchaseNeed(inp).rows.length, 2);
});

test("заказано у поставщика: отдельная колонка, старое «Закупить» не меняется", () => {
  const out = buildPurchaseNeed({
    positions: [{ id: 1, internal_name: "Камера", qty: 10, unit_cost: 500, skus: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }],
    mpStock: [{ platform: "wb", sku_key: 11, available: 20, inWayFrom: 2 }, { platform: "ozon", sku_key: 22, available: 5 }],
    orders: [{ platform: "wb", sku_key: 11, qty: 14 }, { platform: "ozon", sku_key: 22, qty: 7 }],
    ordered: [{ platform: "wb", sku_key: 11, qty: 30 }, { platform: "ozon", sku_key: 22, qty: 10 }],
    ...opts,
  });
  const r = out.rows[0];
  assert.equal(r.needQty, 53);           // без заказанного — как раньше
  assert.equal(r.orderedQty, 40);
  assert.equal(r.needQtyOrdered, 13);    // 90 − (37 + 40)
  assert.equal(r.needCostOrdered, 13 * 500);
  assert.equal(out.totals.needQtyOrdered, 13);
  assert.equal(out.totals.needCostOrdered, 13 * 500);
});

test("заказано: фильтр площадки, перезаказ больше потребности → 0", () => {
  const base = {
    positions: [{ id: 1, internal_name: "Камера", qty: 0, unit_cost: 100, skus: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }],
    mpStock: [],
    orders: [{ platform: "wb", sku_key: 11, qty: 7 }, { platform: "ozon", sku_key: 22, qty: 7 }],
    ordered: [{ platform: "ozon", sku_key: 22, qty: 500 }],
    ...opts,
  };
  const wb = buildPurchaseNeed({ ...base, platform: "wb" }).rows[0];
  assert.equal(wb.orderedQty, 0);
  assert.equal(wb.needQtyOrdered, wb.needQty);
  const oz = buildPurchaseNeed({ ...base, platform: "ozon" }).rows[0];
  assert.equal(oz.orderedQty, 500);
  assert.equal(oz.needQtyOrdered, 0);
});

test("заказано на артикул без остатка и продаж — строка видна", () => {
  const out = buildPurchaseNeed({ positions: [], mpStock: [], orders: [], ordered: [{ platform: "wb", sku_key: 77, qty: 5 }], ...opts });
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].orderedQty, 5);
  assert.equal(out.rows[0].needQtyOrdered, 0);
});

// ── 15.11.2026: заказ записан текстом, к артикулам ведёт справочник артикулов поставщика ──
test("splitByWeight: сумма частей = количеству, нулевые веса — поровну", () => {
  assert.deepEqual(splitByWeight(10, [3, 1, 0]), [8, 2, 0]);
  assert.deepEqual(splitByWeight(10, [0, 0, 0]), [4, 3, 3]);
  assert.deepEqual(splitByWeight(7, [1, 1]), [4, 3]);
  assert.deepEqual(splitByWeight(0, [1, 2]), [0, 0]);
  assert.deepEqual(splitByWeight(5, []), []);
  for (const [q, w] of [[101, [7, 3, 5]], [1, [9, 9, 9]], [4225, [0.5, 12, 0, 3]]]) {
    assert.equal(splitByWeight(q, w).reduce((a, x) => a + x, 0), q);
  }
});

test("заказано через справочник: делится между артикулами по доле продаж, «Закупить» не меняется", () => {
  const base = {
    positions: [],
    mpStock: [{ platform: "wb", sku_key: 11, available: 10 }, { platform: "ozon", sku_key: 22, available: 10 }],
    orders: [{ platform: "wb", sku_key: 11, qty: 21 }, { platform: "ozon", sku_key: 22, qty: 7 }],
    ...opts,
  };
  const before = buildPurchaseNeed(base);
  const after = buildPurchaseNeed({ ...base, orderedShared: [{ qty: 40, targets: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }] });
  const row = (out, key) => out.rows.find((r) => r.key === key);
  assert.equal(row(after, "wb:11").orderedQty, 30);   // 40 × 21/28
  assert.equal(row(after, "ozon:22").orderedQty, 10);
  assert.equal(after.totals.orderedQty, 40);          // не задвоилось
  for (const k of ["wb:11", "ozon:22"]) {
    assert.equal(row(after, k).needQty, row(before, k).needQty);
    assert.equal(row(after, k).needQtyOrdered, Math.max(0, row(before, k).needQty - row(after, k).orderedQty));
  }
  assert.equal(after.totals.needQty, before.totals.needQty);
  assert.equal(before.totals.orderedQty, 0);
});

test("заказано через справочник: складывается с прямым артикулом, фильтр площадки берёт свою долю", () => {
  const base = {
    positions: [{ id: 1, internal_name: "Камера", qty: 0, unit_cost: 100, skus: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }],
    mpStock: [],
    orders: [{ platform: "wb", sku_key: 11, qty: 7 }, { platform: "ozon", sku_key: 22, qty: 7 }],
    ordered: [{ platform: "wb", sku_key: 11, qty: 5 }],
    orderedShared: [{ qty: 20, targets: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }],
    ...opts,
  };
  assert.equal(buildPurchaseNeed(base).rows[0].orderedQty, 25);
  assert.equal(buildPurchaseNeed({ ...base, platform: "wb" }).rows[0].orderedQty, 15);
  assert.equal(buildPurchaseNeed({ ...base, platform: "ozon" }).rows[0].orderedQty, 10);
});

test("заказано через справочник: неактивный артикул пропускается, пока есть активный; без целей — ничего", () => {
  const out = buildPurchaseNeed({
    positions: [], mpStock: [],
    orders: [{ platform: "wb", sku_key: 11, qty: 7 }, { platform: "wb", sku_key: 12, qty: 70 }],
    orderedShared: [{ qty: 9, targets: [{ platform: "wb", sku_key: 11 }, { platform: "wb", sku_key: 12 }] }, { qty: 100, targets: [] }],
    status: { "wb|12|0": "inactive" },
    ...opts,
  });
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].orderedQty, 9);
  assert.equal(out.totals.orderedQty, 9);
});

test("план производства: третья цифра, «Закупить» и «с учётом заказанного» не меняются", () => {
  const base = {
    positions: [],
    mpStock: [{ platform: "wb", sku_key: 11, available: 10 }, { platform: "ozon", sku_key: 22, available: 10 }],
    orders: [{ platform: "wb", sku_key: 11, qty: 21 }, { platform: "ozon", sku_key: 22, qty: 7 }],
    ordered: [{ platform: "wb", sku_key: 11, qty: 20 }],
    ...opts,
  };
  const before = buildPurchaseNeed(base);
  const after = buildPurchaseNeed({ ...base, plannedShared: [{ qty: 40, targets: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }] });
  const row = (out, key) => out.rows.find((r) => r.key === key);
  assert.equal(row(after, "wb:11").plannedQty, 30);   // 40 × 21/28
  assert.equal(row(after, "ozon:22").plannedQty, 10);
  assert.equal(after.totals.plannedQty, 40);
  for (const k of ["wb:11", "ozon:22"]) {
    const a = row(after, k), b = row(before, k);
    assert.equal(a.needQty, b.needQty);
    assert.equal(a.needQtyOrdered, b.needQtyOrdered);
    assert.equal(a.orderedQty, b.orderedQty);
    assert.equal(a.needQtyPlanned, Math.max(0, b.needQty - a.orderedQty - a.plannedQty));
    assert.equal(b.plannedQty, 0);
    assert.equal(b.needQtyPlanned, b.needQtyOrdered);  // без плана третья цифра = второй
  }
  assert.equal(after.totals.needQty, before.totals.needQty);
  assert.equal(after.totals.needQtyOrdered, before.totals.needQtyOrdered);
  assert.equal(after.totals.needQtyPlanned, after.rows.reduce((s, r) => s + r.needQtyPlanned, 0));
});

test("план производства: фильтр площадки берёт свою долю; товар только из плана виден; без целей — ничего", () => {
  const base = {
    positions: [{ id: 1, internal_name: "Камера", qty: 0, unit_cost: 100, skus: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }],
    mpStock: [],
    orders: [{ platform: "wb", sku_key: 11, qty: 7 }, { platform: "ozon", sku_key: 22, qty: 7 }],
    plannedShared: [{ qty: 20, targets: [{ platform: "wb", sku_key: 11 }, { platform: "ozon", sku_key: 22 }] }, { qty: 100, targets: [] }],
    ...opts,
  };
  assert.equal(buildPurchaseNeed(base).rows[0].plannedQty, 20);
  assert.equal(buildPurchaseNeed({ ...base, platform: "wb" }).rows[0].plannedQty, 10);
  assert.equal(buildPurchaseNeed({ ...base, platform: "ozon" }).rows[0].plannedQty, 10);
  const only = buildPurchaseNeed({ positions: [], mpStock: [], orders: [], plannedShared: [{ qty: 5, targets: [{ platform: "wb", sku_key: 33 }] }], ...opts });
  assert.equal(only.rows.length, 1);
  assert.equal(only.rows[0].plannedQty, 5);
  assert.equal(only.rows[0].needQtyPlanned, 0);
  assert.equal(only.rows[0].needCostPlanned, null);
});
