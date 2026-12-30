// Запасной путь на кабинетные креды в «Деньгах в кабинете МП» (фикс 21.11.2026):
// у legacy-кабинета #1 ключ WB лежит на auth.cabinets, а не на auth.shops.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// lib/mpBalance.js импортирует @/lib/db.js — берём чистую функцию из исходника.
const src = readFileSync(new URL("../mpBalance.js", import.meta.url), "utf8");
const body = src.slice(src.indexOf("export function resolveShopCreds"), src.indexOf("export async function getShopCredsForCabinet"));
const resolveShopCreds = new Function(`${body.replace("export ", "")}; return resolveShopCreds;`)();

test("свои креды магазина важнее кабинетных", () => {
  const r = resolveShopCreds("wb", { wb: { token: "S" } }, { wb: { token: "C" } });
  assert.deepEqual(r, { creds: { token: "S" }, legacy: false });
});
test("нет своих — берём кабинетные (как orchestrator)", () => {
  const r = resolveShopCreds("wb", {}, { wb: { token: "C" }, ozon: { client_id: "1" } });
  assert.deepEqual(r, { creds: { token: "C" }, legacy: true });
});
test("пустой объект МП у магазина не считается кредами", () => {
  assert.equal(resolveShopCreds("wb", { wb: {} }, { wb: { token: "C" } }).creds.token, "C");
});
test("нигде нет — пусто", () => {
  assert.deepEqual(resolveShopCreds("ozon", {}, {}), { creds: {}, legacy: false });
  assert.deepEqual(resolveShopCreds("ozon", null, null), { creds: {}, legacy: false });
});
test("в mpBalance нет пустых catch", () => {
  assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), false);
});
