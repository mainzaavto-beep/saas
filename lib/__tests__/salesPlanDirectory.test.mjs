// lib/__tests__/salesPlanDirectory.test.mjs — жёсткое правило плана продаж (16.11.2026):
// в план — только артикулы из «Справочника артикулов»; гард — все чтения sales_plan под фильтром.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planSkuError, planInDirectorySql } from "../salesPlanDirectory.js";

const skus = new Set([111, 222]);

test("WB: только nm_id из справочника", () => {
  assert.equal(planSkuError("WB", 111, null, skus), null);
  assert.match(planSkuError("WB", 999, null, skus), /не привязан/);
  assert.match(planSkuError("WB", null, null, skus), /Выберите товар/);
  assert.match(planSkuError("WB", null, 111, skus), /Выберите товар/); // product_id для WB не считается
});

test("Ozon: только product_id из справочника", () => {
  assert.equal(planSkuError("OZON", null, 222, skus), null);
  assert.match(planSkuError("OZON", 222, null, skus), /Выберите товар/);
  assert.match(planSkuError("OZON", null, 5, skus), /не привязан/);
});

test("Яндекс: в план не ставится", () => {
  assert.match(planSkuError("YA", 111, null, skus), /Яндекса/);
});

test("фрагмент SQL ссылается на алиас и живые артикулы", () => {
  const sql = planInDirectorySql("sp");
  assert.match(sql, /sp\.nm_id/);
  assert.match(sql, /sp\.product_id/);
  assert.match(sql, /deleted_at IS NULL/);
});

test("гард: каждое чтение tenant.sales_plan в роутах — под фильтром справочника", () => {
  const files = [
    "app/api/cabinets/[id]/plan/route.js",
    "app/api/cabinets/[id]/plan/fact/route.js",
    "app/api/cabinets/[id]/plan/purchase/route.js",
    "app/api/cabinets/[id]/plan/approve/route.js",
    "app/api/cabinets/[id]/rnp-summary/route.js",
  ];
  const root = new URL("../../", import.meta.url).pathname;
  for (const f of files) {
    const src = readFileSync(root + f, "utf8");
    assert.ok(src.includes("planInDirectorySql"), `${f}: нет фильтра справочника`);
  }
});
