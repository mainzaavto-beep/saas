// lib/__tests__/supplierPrivacy.test.mjs — маска поставщика и кода фабрики для не-владельца
// (спека docs/superpowers/specs/2026-11-16-suppliers-directory-design.md).
import test from "node:test";
import assert from "node:assert/strict";
import { makePrivacy, NO_MODEL, NO_CARD, stripSupplierSecrets } from "../supplierPrivacy.js";

const suppliers = [
  { id: 6, name: "Фабрика N528", alias: "Поставщик 6" },
  { id: 5, name: "Фабрика Kailyn", alias: "Поставщик 5" },
];
const directory = [
  { id: 26, code: "BK011", name: "Цветочек-танго-черный", aliases: [{ id: 1, supplier: "Фабрика Kailyn", code: "NG25180 Черный" }], links: [] },
  { id: 16, code: "BK001", name: null, aliases: [], links: [] },
];
const mk = (role) => makePrivacy({ role, suppliers, directory, secret: "s3cret" });

test("владелец видит всё как есть", () => {
  const ctx = mk("owner");
  const e = { supplier: "Фабрика N528", label: "NG25180 Черный", groupKey: "l:ng25180 черный", groupLabel: "NG25180 Черный" };
  assert.equal(ctx.owner, true);
  assert.deepEqual(ctx.entry(e), e);
  assert.equal(ctx.supplier("Фабрика N528"), "Фабрика N528");
  assert.equal(ctx.key("l:abc"), "l:abc");
});

test("менеджер: условное имя, модель вместо кода, «Товар без модели»", () => {
  const ctx = mk("manager");
  assert.equal(ctx.supplier("  фабрика n528 "), "Поставщик 6");
  assert.equal(ctx.supplier("wxid_zzz"), NO_CARD);
  assert.equal(ctx.supplier(""), null);
  assert.equal(ctx.supplier(null), null);
  assert.equal(ctx.label("NG25180 Черный"), "BK011 · Цветочек-танго-черный");
  assert.equal(ctx.label("что-то", { article_id: 16 }), "BK001");
  assert.equal(ctx.label("A25003-баклажан"), NO_MODEL);
});

test("менеджер: ключи l: → необратимые h:, стабильные и различные", () => {
  const ctx = mk("manager");
  const k1 = ctx.key("l:ng25180 черный");
  assert.match(k1, /^h:[0-9a-f]{16}$/);
  assert.ok(!k1.includes("ng25180"));
  assert.equal(ctx.key("l:ng25180 черный"), k1);
  assert.notEqual(ctx.key("l:a25003-винный"), k1);
  assert.equal(ctx.key("a:5"), "a:5");
  assert.equal(ctx.key("x:order:3"), "x:order:3");
  assert.equal(ctx.unkey(ctx.key("l:abc"), ["l:def", "l:abc"]), "l:abc");
  assert.equal(ctx.unkey("h:0000000000000000", ["l:abc"]), null);
  assert.equal(ctx.unkey("a:5", []), "a:5");
  assert.deepEqual(ctx.keys({ "l:abc": 1, "a:5": 2 }), { [ctx.key("l:abc")]: 1, "a:5": 2 });
});

test("менеджер: entry не содержит секретов", () => {
  const ctx = mk("manager");
  const out = ctx.entry({
    supplier: "Фабрика N528", label: "A25003-баклажан M", groupKey: "l:a25003-баклажан m", groupLabel: "A25003-баклажан M",
    suppliers: ["Фабрика N528", "Фабрика Kailyn"], qty: 5,
  });
  assert.equal(out.supplier, "Поставщик 6");
  assert.equal(out.label, NO_MODEL);
  assert.equal(out.groupLabel, NO_MODEL);
  assert.match(out.groupKey, /^h:/);
  assert.deepEqual(out.suppliers, ["Поставщик 6", "Поставщик 5"]);
  assert.equal(out.qty, 5);
  const s = JSON.stringify(out);
  assert.ok(!/N528|A25003|Kailyn/.test(s), s);
  // Строка, сопоставленная с моделью (ключ a:), — название модели, а не текст позиции.
  const m = ctx.entry({ label: "NG25180 Черный", groupKey: "a:26", groupLabel: "BK011",
    supplierArticle: { id: 26, code: "BK011", aliases: [{ code: "NG25180 Черный" }] } });
  assert.equal(m.label, "BK011 · Цветочек-танго-черный");
  assert.equal(m.groupLabel, "BK011");
  assert.ok(!JSON.stringify(m).includes("NG25180"));
});

test("stripSupplierSecrets: из тела не-владельца уходят поля-секреты", () => {
  const b = { action: "line_update", id: 1, label: "x", supplier: "y", supplier_id: 3, supplier_contact: "z", article_id: 2,
    platform: "wb", nm_id: 1, product_id: 2, price_cny: 10, stage: "ready", prod_dt: "2026-12-01" };
  assert.deepEqual(stripSupplierSecrets({ ...b }, "manager"), { action: "line_update", id: 1, stage: "ready", prod_dt: "2026-12-01" });
  assert.deepEqual(stripSupplierSecrets({ ...b }, "owner"), b);
});

test("staffConflict: сотрудник не проверяет догадки — код/название, совпавшее с чужим кодом, алиасом или названием, занято без подробностей", async () => {
  const { staffConflict } = await import("../supplierPrivacy.js");
  const dir = [
    { id: 26, code: "BK011", name: "Танго", aliases: [{ code: "NG25180 Черный" }] },
    { id: 16, code: "BK001", name: null, aliases: [] },
  ];
  assert.equal(staffConflict(dir, { code: "BK099", name: "ng25180  черный" }, 16), "код или название уже занято");
  assert.equal(staffConflict(dir, { code: "ng25180 черный" }), "код или название уже занято");
  assert.equal(staffConflict(dir, { code: "BK099", name: "танго" }, 16), "код или название уже занято");
  assert.equal(staffConflict(dir, { code: "bk011" }, 16), "код или название уже занято");
  assert.equal(staffConflict(dir, { code: "BK011", name: "Танго" }, 26), null); // своя модель
  assert.equal(staffConflict(dir, { code: "BK099", name: "Новая" }), null);
});
