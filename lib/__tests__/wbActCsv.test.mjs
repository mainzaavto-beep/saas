import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { parseAct, buildAct, actCsv, actFileName, readActRows } from "../wbActCsv.js";

const G1 = "04630726569343";
const G2 = "04630726569398";
const S1 = 'AbC,12"dEf45'; // 12 симв.: запятая и кавычка — как в живых кодах WB
const S2 = "XyZ1234567890";
const S3 = "Qwe%rt*y;Ui0P";
const k = (g, s) => `01${g}21${s}`;
const BOX = "$Ts;Nkz;MdVU;1;6M/OGLc;TAS";

// Лист как в акте WB 17.11.2026 (значения построчно, пустые ячейки — null).
function actSheet(lines, total = lines.length) {
  return [
    [],
    [null, "Акт приемки товара № 41997622"],
    [null, '"17" 11 2026г.'],
    [],
    [null, "Продавец (ИП …)"],
    [],
    [null, "Вайлдберриз (ООО \"РВБ\")"],
    [],
    ["№ п\\п", "Товар (наименование)", "Ед. изм.", "Фактически принято"],
    [null, null, null, "баркод", "артикул продавца", "сорт, размер", "КИЗ", "ШК короба", "кол-во"],
    [],
    ["1", "2", "3", "4", "5", "6", "7", "8"],
    ...lines.map(([kiz, size = "S", qty = 1, art = "сердце-черн-леопард", bc = "2054857316553"], i) =>
      [i + 1, "Бюстгальтеры", "шт.", bc, art, size, kiz, BOX, qty]),
    [],
    ["Итого", null, null, null, null, null, null, null, total],
  ];
}

test("parseAct: номер, дата, позиции, Итого", () => {
  const p = parseAct(actSheet([[k(G1, S1)], [k(G2, S2), "XL"], [k(G1, S3)]]));
  assert.equal(p.error, undefined);
  assert.equal(p.actNo, "41997622");
  assert.equal(p.actDate, "17.11.2026");
  assert.equal(p.lines.length, 3);
  assert.equal(p.total, 3);
  assert.equal(p.lines[0].size, "S");
  assert.equal(p.lines[1].size, "XL");
  assert.equal(p.lines[0].kiz, k(G1, S1));
  assert.equal(p.lines[0].qty, 1);
  assert.equal(p.lines[0].barcode, "2054857316553");
  assert.equal(p.lines[0].article, "сердце-черн-леопард");
});

test("parseAct: лист без колонки КИЗ — ошибка", () => {
  const p = parseAct([["номер поставки", "код короба", "баркод товара", "тип расхождения"]]);
  assert.match(p.error, /нет колонки «КИЗ»/);
});

test("parseAct: баркод и кол-во числами", () => {
  const rows = actSheet([[k(G1, S1)]]);
  rows[12][3] = 2054857316553;
  const p = parseAct(rows);
  assert.equal(p.lines[0].barcode, "2054857316553");
});

test("buildAct: коды, группы по GTIN в порядке появления", () => {
  const a = buildAct(parseAct(actSheet([[k(G2, S2), "XL", 1, "сердце-коричн"], [k(G1, S1)], [k(G2, S3), "XL", 1, "сердце-коричн"]])));
  assert.deepEqual(a.warnings, []);
  assert.deepEqual(a.codes.map((c) => c.code), [k(G2, S2), k(G1, S1), k(G2, S3)]);
  assert.deepEqual(a.groups, [
    { gtin: G2, article: "сердце-коричн", size: "XL", count: 2 },
    { gtin: G1, article: "сердце-черн-леопард", size: "S", count: 1 },
  ]);
});

test("buildAct: повтор, пустой код, хвост 91/92, мусор, кол-во ≠ 1, Итого", () => {
  const tail = `\x1d91EE10\x1d92${"A".repeat(44)}`;
  const a = buildAct(parseAct(actSheet([
    [k(G1, S1)], [k(G1, S1)], [""], [k(G1, S2) + tail], ["мусор"], [k(G1, S3), "S", 2],
  ], 9)));
  assert.deepEqual(a.codes.map((c) => c.code), [k(G1, S1), k(G1, S2), k(G1, S3)]);
  assert.ok(a.warnings.includes("1 шт без кода"), a.warnings.join(" | "));
  assert.ok(a.warnings.includes("1 повтор(ов) кода убрано"), a.warnings.join(" | "));
  assert.ok(a.warnings.some((w) => w.startsWith("1 код(ов) не разобрано: строки 5")), a.warnings.join(" | "));
  assert.ok(a.warnings.includes("кол-во не 1 в 1 строк(ах)"), a.warnings.join(" | "));
  assert.ok(a.warnings.includes("кодов 3, а в «Итого» акта 9"), a.warnings.join(" | "));
});

test("buildAct: у одного GTIN разные артикулы — предупреждение", () => {
  const a = buildAct(parseAct(actSheet([[k(G1, S1), "S"], [k(G1, S2), "M"]])));
  assert.ok(a.warnings.some((w) => w.includes(G1)), a.warnings.join(" | "));
});

test("actCsv: одна строка, как у WB, с экранированием", () => {
  const { codes } = buildAct(parseAct(actSheet([[k(G1, S2)], [k(G1, S1)], [k(G2, S3)]])));
  assert.equal(actCsv(codes),
    `1,,,3,796,без НДС,КИЗ,${k(G1, S2)},"010463072656934321AbC,12""dEf45",${k(G2, S3)}\n`);
});

test("actCsv: строка на каждый GTIN", () => {
  const { codes } = buildAct(parseAct(actSheet([[k(G1, S2)], [k(G2, S3)], [k(G1, S1)]])));
  assert.equal(actCsv(codes, { perGtin: true }),
    `1,,,2,796,без НДС,КИЗ,${k(G1, S2)},"010463072656934321AbC,12""dEf45"\n` +
    `2,,,1,796,без НДС,КИЗ,${k(G2, S3)}\n`);
});

test("actFileName", () => {
  assert.equal(actFileName("41997622"), "chestniy-znak-41997622.csv");
  assert.equal(actFileName(null), "chestniy-znak.csv");
});

test("readActRows: число, richText, формула", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Акт принятого товара");
  ws.getCell("A1").value = 1;
  ws.getCell("B1").value = 2054857316553;
  ws.getCell("C1").value = { richText: [{ text: "01046307" }, { text: "26569343215%stFcfL=Y;Pk" }] };
  ws.getCell("D1").value = { formula: "1+0", result: 1 };
  const rows = await readActRows(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.equal(rows[0][0], 1);
  assert.equal(rows[0][1], 2054857316553);
  assert.equal(rows[0][2], "0104630726569343215%stFcfL=Y;Pk");
  assert.equal(rows[0][3], 1);
});

test("parseAct: «Итого» с пустой ячейкой после числа — берётся число из колонки кол-ва", () => {
  const rows = actSheet([[k(G1, S1)]]);
  rows[rows.length - 1] = ["Итого", null, null, null, null, null, null, null, 1, null];
  const a = buildAct(parseAct(rows));
  assert.equal(parseAct(rows).total, 1);
  assert.deepEqual(a.warnings, []);
});

test("parseAct: строка без номера позиции, но с кодом — код не теряется, предупреждение", () => {
  const rows = actSheet([[k(G1, S1)], [k(G1, S2)]], 2);
  rows[13][0] = null; // вторая позиция без № п/п
  const a = buildAct(parseAct(rows));
  assert.deepEqual(a.codes.map((c) => c.code), [k(G1, S1), k(G1, S2)]);
  assert.ok(a.warnings.some((w) => w.includes("без номера позиции")), a.warnings.join(" | "));
});
