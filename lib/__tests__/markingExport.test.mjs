import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { PNG } from "pngjs";
import { DataMatrixReader, BinaryBitmap, HybridBinarizer, RGBLuminanceSource } from "@zxing/library";
import { LABEL_SIZES, codesTxt, codesCsv, labelsPdf, datamatrixPng, labelLayout, fitText, wrapText, labelTexts } from "../markingExport.js";
import fontkit from "@pdf-lib/fontkit";
import { readFileSync } from "node:fs";
import { PDF_PART_SIZE, pdfParts } from "../markingLabels.js";

const GS = "\x1d";
const GTIN = "04630726569336";
const T92 = "dGVzdGNyeXB0b3RhaWxmb3J0ZXN0aW5nb25seTEyMzQ1";
const mk = (ser) => ({ gtin: GTIN, serial: ser, full: `01${GTIN}21${ser}${GS}91EE10${GS}92${T92}` });
const CODES = [mk("AbC123dEf4567"), mk("A(1)%&*+,-./:"), mk("Zz9876543210x")];
const MM = 72 / 25.4;

test("codesTxt: строка на код, с настоящим GS", () => {
  const t = codesTxt(CODES.slice(0, 2));
  const lines = t.split("\n").filter(Boolean);
  assert.equal(lines.length, 2);
  for (const l of lines) assert.ok(l.includes(GS));
  assert.equal(lines[0], CODES[0].full);
});

test("codesCsv: BOM, заголовок, код в кавычках", () => {
  const c = codesCsv(CODES.slice(0, 1), { model: "BK005", size: "M" });
  assert.ok(c.startsWith("﻿Код;GTIN;Модель;Размер\r\n"));
  assert.ok(c.includes(`"${CODES[0].full}";${GTIN};BK005;M`));
});

test("LABEL_SIZES", () => {
  assert.deepEqual(LABEL_SIZES["58x40"], [58, 40]);
  assert.deepEqual(Object.keys(LABEL_SIZES), ["58x40", "43x25", "30x20"]);
});

test("labelsPdf: страница на код, размер 58×40 мм", async () => {
  const bytes = await labelsPdf(CODES, { model: "BK005 Сердце", size: "M", labelSize: "58x40" });
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 3);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 58 * MM) < 1 && Math.abs(height - 40 * MM) < 1, `${width}×${height}`);
});

test("labelsPdf: 30×20 и неизвестный размер → по умолчанию 58×40", async () => {
  const d1 = await PDFDocument.load(await labelsPdf(CODES.slice(0, 1), { model: "BK005", size: "M", labelSize: "30x20" }));
  assert.ok(Math.abs(d1.getPage(0).getSize().width - 30 * MM) < 1);
  const d2 = await PDFDocument.load(await labelsPdf(CODES.slice(0, 1), { model: "BK005", size: "M", labelSize: "zzz" }));
  assert.ok(Math.abs(d2.getPage(0).getSize().width - 58 * MM) < 1);
});

function decode(png) {
  const img = PNG.sync.read(png);
  const lum = new Int32Array(img.width * img.height);
  for (let i = 0; i < lum.length; i++) {
    const a = img.data[i * 4 + 3] / 255;
    const px = (c) => Math.round(img.data[i * 4 + c] * a + 255 * (1 - a));
    lum[i] = (0xff << 24) | (px(0) << 16) | (px(1) << 8) | px(2);
  }
  const bmp = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum, img.width, img.height)));
  return new DataMatrixReader().decode(bmp).getText();
}

test("DataMatrix этикетки декодируется в исходную строку с GS (и со спецсимволами серийного)", async () => {
  for (const c of CODES) {
    const text = decode(await datamatrixPng(c.full));
    // zxing отдаёт начальный FNC1 (признак режима GS1, обязателен для Честного знака) как GS — он должен быть.
    assert.equal(text[0], GS, "нет FNC1 в начале — символ не GS1 DataMatrix");
    assert.equal(text.slice(1), c.full);
  }
});

test("pdfParts: PDF режется на части по PDF_PART_SIZE этикеток", () => {
  assert.equal(PDF_PART_SIZE, 2000);
  assert.equal(pdfParts(0), 0);
  assert.equal(pdfParts(1), 1);
  assert.equal(pdfParts(2000), 1);
  assert.equal(pdfParts(2001), 2);
  assert.equal(pdfParts(100000), 50);
});

async function dejavu() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  return doc.embedFont(readFileSync(new URL("../fonts/DejaVuSans.ttf", import.meta.url)));
}

test("fitText: сначала уменьшает шрифт, обрезает только ниже минимума", async () => {
  const f = await dejavu();
  const w = f.widthOfTextAtSize(GTIN, 5.5);
  const a = fitText(f, GTIN, w + 0.5, 8, 4.5);
  assert.equal(a.text, GTIN);
  assert.ok(a.size <= 5.5 && a.size >= 4.5, String(a.size));
  const b = fitText(f, GTIN, 10, 8, 4.5);
  assert.ok(b.text.length < GTIN.length && b.size === 4.5);
});

test("labelLayout: код текстом целиком на 58×40 и 43×25, символ не меньше 15 мм", async () => {
  const f = await dejavu();
  const human = `01${GTIN}21AbC123dEf4567`;
  for (const k of ["58x40", "43x25"]) {
    const L = labelLayout(k);
    const numW = f.widthOfTextAtSize("9999", L.fonts.number);
    const r = fitText(f, human, L.W - 2 * L.m - numW - 2 * MM, L.fonts.human, L.fonts.humanMin);
    assert.equal(r.text, human, k);
    assert.ok(L.dm >= 15 * MM, `${k}: символ ${L.dm / MM} мм`);
    assert.ok(L.colW >= 12 * MM, `${k}: колонка ${L.colW / MM} мм`);
  }
});

test("wrapText: по словам в ширину, при нехватке строк ужимает шрифт", async () => {
  const f = await dejavu();
  const t = "Сердце-цветочек-красный комплект бюстгальтер и трусы";
  const w = 26 * MM;
  const r = wrapText(f, t, w, 8, 5, 3);
  assert.ok(r.lines.length <= 3 && r.lines.length >= 2, JSON.stringify(r));
  for (const l of r.lines) assert.ok(f.widthOfTextAtSize(l, r.size) <= w + 0.01, l);
  const flat = r.lines.join("").replace(/\s/g, "");
  assert.equal(flat, t.replace(/\s/g, ""));
  const one = wrapText(f, "BK005", w, 8, 5, 3);
  assert.deepEqual(one, { lines: ["BK005"], size: 8 });
  // не влезает даже мелким шрифтом в 1 строку — последняя строка с многоточием
  const cut = wrapText(f, t, 15 * MM, 8, 6, 1);
  assert.equal(cut.lines.length, 1);
  assert.ok(cut.lines[0].endsWith("…"));
});

test("labelTexts: номер, код текстом без криптохвоста, модель, размер", () => {
  const c = CODES[0];
  const t = labelTexts(c, 2001, { model: "BK005", modelName: "Сердце-цветочек-красный", size: "L" });
  assert.equal(t.number, "2001");
  assert.equal(t.human, `01${GTIN}21${c.serial}`);
  assert.ok(!t.human.includes(GS));
  assert.equal(t.model, "BK005");
  assert.equal(t.name, "Сердце-цветочек-красный");
  assert.equal(t.size, "Размер L");
});

test("labelsPdf: нумерация с startNo (части PDF продолжают номер)", async () => {
  const bytes = await labelsPdf(CODES, { model: "BK005", modelName: "Сердце", size: "M", labelSize: "58x40", startNo: 2001 });
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 3);
  assert.equal(doc.getTitle(), "Коды маркировки BK005 · M · №2001–2003");
});

test("wrapText: слово через дефисы переносится по дефису, не посреди букв", async () => {
  const f = await dejavu();
  const t = "Сердце-цветочек-красный";
  for (const mm of [26, 17]) {
    const r = wrapText(f, t, mm * MM, 7, 4.5, 3);
    assert.equal(r.lines.join(""), t, `${mm} мм: ${JSON.stringify(r)}`);
    assert.ok(r.lines.length >= 2);
    for (const l of r.lines.slice(0, -1)) assert.ok(l.endsWith("-"), l);
  }
});
