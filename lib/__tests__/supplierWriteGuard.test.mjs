// lib/__tests__/supplierWriteGuard.test.mjs — заказы закупки ведут владельцы (решение владельца 16.11.2026):
// роут purchase-orders режет действия OWNER_ORDER_ACTIONS не-владельцу ДО разбора действий и чистит тело.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER_ORDER_ACTIONS } from "../supplierPrivacy.js";

const src = readFileSync(new URL("../../app/api/cabinets/[id]/purchase-orders/route.js", import.meta.url), "utf8");

test("список действий только для владельца", () => {
  assert.deepEqual([...OWNER_ORDER_ACTIONS].sort(), ["create", "delete", "line_add", "line_copy", "line_delete"]);
});

test("роут purchase-orders проверяет роль до первого действия и чистит тело", () => {
  const guard = src.indexOf("OWNER_ORDER_ACTIONS.includes(");
  const strip = src.indexOf("stripSupplierSecrets(");
  const first = src.indexOf('action === "create"');
  assert.ok(guard > 0 && guard < first, "проверка OWNER_ORDER_ACTIONS должна стоять до action === \"create\"");
  assert.ok(strip > 0 && strip < first, "stripSupplierSecrets должен стоять до разбора действий");
  assert.match(src, /loadPrivacy\(/);
});

test("deliveries: привязка карточки к позиции заказа (ship_link_line) — только владелец", () => {
  const d = readFileSync(new URL("../../app/api/cabinets/[id]/deliveries/route.js", import.meta.url), "utf8");
  assert.match(d, /action === "ship_link_line"[^\n]*\n?[^\n]*cabinet\.role !== "owner"[^\n]*403/);
});

test("supplier-articles: create/update сотрудника идут через staffConflict", () => {
  const s = readFileSync(new URL("../../app/api/cabinets/[id]/supplier-articles/route.js", import.meta.url), "utf8");
  assert.ok((s.match(/staffConflict\(/g) || []).length >= 2, "staffConflict в create и update");
});
