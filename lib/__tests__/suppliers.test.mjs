// lib/__tests__/suppliers.test.mjs — правила справочника поставщиков (миграция 084).
import test from "node:test";
import assert from "node:assert/strict";
import { validateSupplierInput, nextAlias } from "../suppliers.js";

test("validateSupplierInput: имя обязательно, поля обрезаются", () => {
  assert.equal(validateSupplierInput({}).ok, false);
  assert.match(validateSupplierInput({ name: "  " }).error, /имя/);
  const v = validateSupplierInput({ name: " Фабрика X ", alias: " ", wechat: " wx1 ", phone: "" });
  assert.equal(v.ok, true);
  assert.deepEqual(v.value, { name: "Фабрика X", alias: null, contact_person: null, phone: null, wechat: "wx1", cargo_address: null, note: null });
  assert.equal(validateSupplierInput({ name: "a".repeat(201) }).ok, false);
  assert.equal(validateSupplierInput({ name: "a", alias: "b".repeat(61) }).ok, false);
});

test("nextAlias: следующий номер «Поставщик N»", () => {
  assert.equal(nextAlias([]), "Поставщик 1");
  assert.equal(nextAlias(["Поставщик 2", "Поставщик 7", "Иван"]), "Поставщик 8");
});
