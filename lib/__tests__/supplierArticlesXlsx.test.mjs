// lib/__tests__/supplierArticlesXlsx.test.mjs — выгрузка справочника артикулов в Excel (30.11.2026).
import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { directorySizeUsage, sizeColumns, buildSupplierArticlesXlsx, NO_SIZE } from "../supplierArticlesXlsx.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const directory = [
  { id: 1, code: "BK001", name: "Сердце-белый", photo: PNG, aliases: [{ supplier: "Фабрика А", code: "Сердце-белый" }], links: [] },
  { id: 2, code: "BK002", name: "Стринги", photo: null, aliases: [{ supplier: "Фабрика А", code: "A1" }, { supplier: "Фабрика Б", code: "B1" }],
    links: [{ platform: "wb", nm_id: 555, variant: null }] },
  { id: 3, code: "TD001", name: "Новинка", photo: "data:image/webp;base64,AAAA", aliases: [], links: [] },
];
const bundles = [
  { order: { id: 10 }, lines: [
    { label: "Сердце-белый", variant: "m", qty: 5 },
    { label: "сердце-белый ", variant: "M", qty: 3 },
    { label: "BK001", variant: "XS", qty: 2 },
    { label: "B1", variant: "", qty: 4 },
    { label: "Чужой товар", variant: "L", qty: 99 },
  ] },
];

test("заказано по модели и размеру: сопоставление как на странице, чужое не входит", () => {
  const u = directorySizeUsage(directory, bundles);
  assert.deepEqual([...u.get(1)], [["M", 8], ["XS", 2]]);
  assert.deepEqual([...u.get(2)], [[NO_SIZE, 4]]);
  assert.equal(u.has(3), false);
  assert.deepEqual(sizeColumns(u), ["XS", "M", NO_SIZE]);
});

test("книга: строка на модель, фото jpeg/png картинкой, формулы итогов, метки и поставщики", async () => {
  const items = directory.map((a, i) => ({ ...a, badge: ["first_order", "live", "dev"][i], note: null, created_at: "2026-11-16 10:00:00+03" }));
  const buf = await buildSupplierArticlesXlsx(items, directorySizeUsage(directory, bundles), { day: "30.11.2026" });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  const hdr = ws.getRow(4).values.slice(1);
  assert.deepEqual(hdr.slice(0, 7), ["Фото", "Код", "Название модели", "Метка", "Поставщик", "Название у поставщика", "Карточки WB / Ozon"]);
  assert.deepEqual(hdr.slice(7, 10), ["XS", "M", NO_SIZE]);
  assert.equal(ws.getCell("B5").value, "BK001");
  assert.equal(ws.getCell("D5").value, "Первый заказ");
  assert.equal(ws.getCell("I5").value, 8);
  assert.equal(ws.getCell("K5").value.formula, "SUM(H5:J5)");
  assert.equal(ws.getCell("E6").value, "Фабрика А\nФабрика Б");
  assert.equal(ws.getCell("F6").value, "A1 (Фабрика А)\nB1 (Фабрика Б)");
  assert.equal(ws.getCell("G6").value, "WB 555");
  assert.equal(ws.getCell("A6").value, "нет фото");
  assert.match(String(ws.getCell("A7").value), /WebP/);
  assert.equal(ws.getCell("C8").value, "Итого");
  assert.equal(ws.getCell("K8").value.formula, "SUM(K5:K7)");
  assert.equal(ws.getImages().length, 1);
});
