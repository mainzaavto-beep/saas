// lib/__tests__/salesPlanNav.test.mjs — левое меню раздела «План продаж» (16.11.2026):
// «Новый план» → созданные месяцы → 6 кварталов с текущего.
import test from "node:test";
import assert from "node:assert/strict";
import { quartersAhead, salesPlanItems, parsePlanSlug, monthLabel, quarterLabel } from "../salesPlanNav.js";
import { NAV, resolveNav, withSalesPlanItems } from "../cabinetNav.js";

test("quartersAhead: 6 кварталов с текущего, через год", () => {
  assert.deepEqual(quartersAhead("2026-11-16"), ["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4", "2028-Q1"]);
  assert.deepEqual(quartersAhead("2027-01-01", 2), ["2027-Q1", "2027-Q2"]);
});

test("подписи по-русски", () => {
  assert.equal(monthLabel("2026-11"), "Ноябрь 2026");
  assert.equal(quarterLabel("2027-Q1"), "1 квартал 2027");
});

test("salesPlanItems: новый план, месяцы по порядку без дублей, затем кварталы", () => {
  const items = salesPlanItems(["2027-01", "2026-11", "2026-11", "bad"], "2026-11-16");
  assert.deepEqual(items.map((i) => i.href), [
    "/fin-plan",
    "/fin-plan/2026-11", "/fin-plan/2027-01",
    "/fin-plan/2026-Q4", "/fin-plan/2027-Q1", "/fin-plan/2027-Q2", "/fin-plan/2027-Q3", "/fin-plan/2027-Q4", "/fin-plan/2028-Q1",
  ]);
  assert.equal(items[0].exact, true);
  assert.equal(new Set(items.map((i) => i.key)).size, items.length);
});

test("parsePlanSlug", () => {
  assert.deepEqual(parsePlanSlug("2026-11"), { kind: "month", period: "2026-11" });
  assert.deepEqual(parsePlanSlug("2026-Q4"), { kind: "quarter", period: "2026-Q4", months: ["2026-10", "2026-11", "2026-12"] });
  assert.equal(parsePlanSlug("2026-13"), null);
  assert.equal(parsePlanSlug("2026-Q5"), null);
  assert.equal(parsePlanSlug("x"), null);
});

test("меню: месяц и квартал подсвечиваются своим пунктом, «Новый план» — только сам", () => {
  const nav = withSalesPlanItems(NAV, salesPlanItems(["2026-11"], "2026-11-16"));
  assert.deepEqual(resolveNav("/fin-plan", nav), { sectionKey: "sales-plan", itemKey: "new", tabHref: null });
  assert.deepEqual(resolveNav("/fin-plan/2026-11", nav), { sectionKey: "sales-plan", itemKey: "m-2026-11", tabHref: null });
  assert.deepEqual(resolveNav("/fin-plan/2027-Q1", nav), { sectionKey: "sales-plan", itemKey: "q-2027-Q1", tabHref: null });
  // месяц без строк плана (прямая ссылка) — раздел тот же, без активного пункта не падаем
  assert.equal(resolveNav("/fin-plan/2025-01", nav).sectionKey, "sales-plan");
});
