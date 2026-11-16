// lib/__tests__/salesPlanDirectory.test.mjs — жёсткое правило плана продаж (16.11.2026):
// в план — только артикулы из «Справочника артикулов»; гард — все чтения sales_plan под фильтром.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planSkuError, planInDirectorySql, planArticleError, planRowSkus } from "../salesPlanDirectory.js";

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

test("Яндекс: по артикулу площадки нельзя (привязок нет)", () => {
  assert.match(planSkuError("YA", 111, null, skus), /Яндекса/);
});

test("внутренний артикул: только живая модель справочника", () => {
  const ids = new Set([16, 17]);
  assert.equal(planArticleError(16, ids), null);
  assert.equal(planArticleError("17", ids), null);
  assert.match(planArticleError(99, ids), /не найден/);
  assert.match(planArticleError(null, ids), /Выберите товар/);
  assert.match(planArticleError("", ids), /Выберите товар/);
});

test("артикулы строки: прямой артикул старой строки, иначе привязки модели на момент чтения", () => {
  const map = new Map([[16, [{ sku: 111 }, { sku: 112 }]]]);
  assert.deepEqual(planRowSkus({ nm_id: 555, article_id: 16 }, "WB", map), [555]);
  assert.deepEqual(planRowSkus({ nm_id: null, article_id: 16 }, "WB", map), [111, 112]);
  assert.deepEqual(planRowSkus({ product_id: null, article_id: 17 }, "OZON", map), []); // нет карточки
  assert.deepEqual(planRowSkus({ nm_id: null, article_id: null }, "WB", map), []);
  assert.deepEqual(planRowSkus({ nm_id: 1, article_id: 16 }, "YA", map), [111, 112]);
});

test("фрагмент SQL ссылается на алиас и живые артикулы", () => {
  const sql = planInDirectorySql("sp");
  assert.match(sql, /sp\.nm_id/);
  assert.match(sql, /sp\.product_id/);
  assert.match(sql, /deleted_at IS NULL/);
  assert.match(sql, /sp\.article_id/); // строка по внутреннему артикулу (083)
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
