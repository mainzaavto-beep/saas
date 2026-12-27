// lib/__tests__/supplierPrivacyGuard.test.mjs — роут, отдающий заказы закупки / позиции / названия у поставщиков /
// архив закупок, обязан маскировать ответ для не-владельца (спека 2026-11-16-suppliers-directory-design.md).
// Новый такой роут без маски — красный тест: либо loadPrivacy, либо явная ветка не-владельца, либо owner-only.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("../../app/api/cabinets/[id]/", import.meta.url).pathname;
const MASKED = ["purchase-orders", "purchase-items", "production-plan", "money-schedule", "deliveries", "purchases", "purchase-need", "marking", "inventory/ff-orders"];
const OWNER_BRANCH = ["supplier-articles"]; // сотруднику — без алиасов/«из заказов», явной веткой role !== "owner"
const OWNER_ONLY = ["suppliers", "purchase-orders/files", "balance"];
// Читают заказы, но в ответ ни поставщика, ни текста позиций не отдают (проверено 16.11.2026).
const NO_SECRETS = ["payment-calendar", "dds"];
// «План заказов» (20.11.2026): несопоставленное маскирует loadOrderPlanInput (loadPrivacy по роли), сырое имя поставщика
// последнего заказа (lastSupplier) роут вырезает из каждой строки для любой роли — проверка ниже.
const ORDER_PLAN = "order-plan";

function routes(dir) {
  const out = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...routes(p));
    else if (n === "route.js") out.push(p);
  }
  return out;
}
const all = routes(ROOT).map((p) => ({ key: relative(ROOT, p).replace(/\/route\.js$/, ""), src: readFileSync(p, "utf8") }));
const RISKY = /loadAllBundles|loadDirectory|purchase_order_lines|purchase_orders|supplier_article_aliases|tenant\.purchases|purchaseNeedData|loadPurchaseNeed/;

test("роуты из списка маскируют ответ", () => {
  for (const k of MASKED) {
    const r = all.find((x) => x.key === k);
    assert.ok(r, `нет роута ${k}`);
    assert.match(r.src, /loadPrivacy\(/, `${k}: нет loadPrivacy(...)`);
  }
  for (const k of OWNER_BRANCH) assert.match(all.find((x) => x.key === k).src, /cabinet\.role !== "owner"/, `${k}: нет ветки не-владельца`);
});

test("любой роут, читающий заказы/алиасы/архив закупок, учтён", () => {
  const known = new Set([...MASKED, ...OWNER_BRANCH, ...OWNER_ONLY, ...NO_SECRETS, ORDER_PLAN]);
  const strays = all.filter((r) => RISKY.test(r.src) && !known.has(r.key)).map((r) => r.key);
  assert.deepEqual(strays, [], `роуты без маски поставщика: ${strays.join(", ")}`);
});

test("«План заказов»: данные через loadOrderPlanInput с ролью, lastSupplier вырезан из ответа GET", () => {
  const src = all.find((x) => x.key === ORDER_PLAN)?.src || "";
  assert.match(src, /loadOrderPlanInput\(\{[^}]*role/, "order-plan: loadOrderPlanInput без роли");
  assert.match(src, /delete r\.lastSupplier/, "order-plan: lastSupplier не вырезан");
  const data = readFileSync(new URL("../orderPlanData.js", import.meta.url), "utf8");
  assert.match(data, /loadPrivacy\(role/, "orderPlanData: несопоставленное без маски");
});
