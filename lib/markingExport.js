// Выгрузка выдачи кодов «Честного знака»: TXT/CSV (как файлы СУЗ, с настоящим GS) и PDF этикеток DataMatrix.
// GS1 DataMatrix: FNC1 в начале (режим GS1), FNC1 между AI переменной длины = разделитель GS.
// Спека docs/superpowers/specs/2026-12-01-chestny-znak-codes-design.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import bwipjs from "bwip-js";
import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";

const GS = "\x1d";
const MM = 72 / 25.4;
import { LABEL_SIZES, LABEL_DEFAULT } from "./markingLabels.js";
export { LABEL_SIZES, LABEL_DEFAULT };

export function codesTxt(codes) {
  return codes.map((c) => c.full).join("\n") + (codes.length ? "\n" : "");
}

const csvCell = (v) => {
  const s = String(v ?? "");
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Код — всегда в кавычках (внутри бывают ; и " — набор символов GS1 AI 82).
export function codesCsv(codes, { model = "", size = "" } = {}) {
  const rows = codes.map((c) => [`"${String(c.full).replace(/"/g, '""')}"`, c.gtin, csvCell(model), csvCell(size)].join(";"));
  return "﻿" + ["Код;GTIN;Модель;Размер", ...rows].join("\r\n") + "\r\n";
}

// PNG символа DataMatrix для полной строки КМ (с \x1d). ^ в КМ не бывает (набор GS1 AI 82), экранировать не нужно.
export async function datamatrixPng(full, { scale = 4 } = {}) {
  const text = "^FNC1" + String(full).split(GS).join("^FNC1");
  return bwipjs.toBuffer({ bcid: "datamatrix", text, parsefnc: true, scale, paddingwidth: 2, paddingheight: 2 });
}

let fontBytes = null;
function font() {
  if (!fontBytes) fontBytes = readFileSync(join(process.cwd(), "lib", "fonts", "DejaVuSans.ttf"));
  return fontBytes;
}

// Текст в ширину: сначала уменьшаем шрифт до minSize, обрезаем только если и так не влезает.
export function fitText(font, text, maxW, size, minSize) {
  const t = String(text ?? "");
  const w = font.widthOfTextAtSize(t, size);
  if (w <= maxW) return { text: t, size };
  const s = Math.floor(((size * maxW) / w) * 10) / 10;
  if (s >= minSize) return { text: t, size: s };
  let cut = t;
  while (cut.length > 1 && font.widthOfTextAtSize(cut, minSize) > maxW) cut = cut.slice(0, -1);
  return { text: cut, size: minSize };
}

// Перенос по словам в ширину maxW: шрифт ужимается от size до minSize, пока текст не влезет в maxLines строк;
// не влез и на minSize — последняя строка с «…». Слово шире строки режется по символам.
export function wrapText(font, text, maxW, size, minSize, maxLines) {
  // Токены: слова через пробел, внутри слова — места переноса после дефиса (sp=false — без пробела перед).
  const tokens = [];
  for (const w of String(text ?? "").trim().split(/\s+/).filter(Boolean)) {
    w.split(/(?<=-)/).forEach((t, i) => tokens.push({ t, sp: i === 0 }));
  }
  const wrap = (sz, cut) => {
    const lines = [];
    let cur = "";
    for (const tok of tokens) {
      const cand = cur ? cur + (tok.sp ? " " : "") + tok.t : tok.t;
      if (font.widthOfTextAtSize(cand, sz) <= maxW) { cur = cand; continue; }
      if (cur) lines.push(cur);
      let piece = tok.t;
      if (font.widthOfTextAtSize(piece, sz) > maxW) {
        if (!cut) return null; // сначала пробуем ужать шрифт
        while (font.widthOfTextAtSize(piece, sz) > maxW && piece.length > 1) { // по символам — крайний случай
          let k = piece.length - 1;
          while (k > 1 && font.widthOfTextAtSize(piece.slice(0, k), sz) > maxW) k--;
          lines.push(piece.slice(0, k));
          piece = piece.slice(k);
        }
      }
      cur = piece;
    }
    if (cur) lines.push(cur);
    return lines;
  };
  for (let sz = size; sz >= minSize - 1e-9; sz = Math.round((sz - 0.25) * 100) / 100) {
    const lines = wrap(sz, false);
    if (lines && lines.length <= maxLines) return { lines, size: sz };
  }
  const all = wrap(minSize, true);
  if (all.length <= maxLines) return { lines: all, size: minSize };
  const lines = all.slice(0, maxLines);
  let last = lines[lines.length - 1] || "";
  while (last && font.widthOfTextAtSize(last + "…", minSize) > maxW) last = last.slice(0, -1);
  lines[lines.length - 1] = last.trimEnd() + "…";
  return { lines, size: minSize };
}

// Подписи этикетки: номер внутри выдачи, код текстом (без криптохвоста — как у Честного знака), модель, размер.
export function labelTexts(c, no, { model = "", modelName = "", size = "" } = {}) {
  return { number: String(no), human: `01${c.gtin}21${c.serial}`, model: String(model || ""), name: String(modelName || ""),
    size: `Размер ${String(size ?? "").trim()}` };
}

// Шрифты (pt) по размеру этикетки.
const LABEL_FONTS = {
  "58x40": { model: 9, name: 7, nameMin: 5, nameLines: 3, size: 11, number: 13, human: 6, humanMin: 4 },
  "43x25": { model: 7, name: 5.5, nameMin: 4.5, nameLines: 2, size: 8, number: 9, human: 5, humanMin: 3.5 },
  "30x20": { model: 6, name: 0, nameMin: 0, nameLines: 0, size: 8, number: 7, human: 0, humanMin: 0 },
};

// Раскладка этикетки (pt) по образцу PDF Честного знака: слева DataMatrix, справа модель / название / размер,
// внизу слева код текстом, справа крупный номер. На 30×20 — символ, модель, размер и номер.
export function labelLayout(labelSize) {
  const key = LABEL_SIZES[labelSize] ? labelSize : LABEL_DEFAULT;
  const [wMm, hMm] = LABEL_SIZES[key];
  const W = wMm * MM, H = hMm * MM, m = 1.5 * MM;
  const small = hMm < 25;
  const stripH = small ? 0 : H * 0.17;
  const dm = Math.min(H - stripH - 2 * m, W * 0.45);
  const dmX = 2 * MM;
  const colX = dmX + dm + 2 * MM;
  return { W, H, m, dm, dmX, dmY: H - m - dm, stripH, colX, colW: W - m - colX, small, fonts: LABEL_FONTS[key] };
}

let boldBytes = null;
function boldFont() {
  if (!boldBytes) boldBytes = readFileSync(join(process.cwd(), "lib", "fonts", "DejaVuSans-Bold.ttf"));
  return boldBytes;
}

// Одна этикетка на страницу (под термопринтер). startNo — номер первой этикетки (части PDF продолжают нумерацию).
export async function labelsPdf(codes, { model = "", modelName = "", size = "", labelSize = LABEL_DEFAULT, startNo = 1 } = {}) {
  const L = labelLayout(labelSize);
  const F = L.fonts;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`Коды маркировки ${model} · ${String(size).trim()} · №${startNo}–${startNo + codes.length - 1}`);
  const f = await doc.embedFont(font(), { subset: true });
  const b = await doc.embedFont(boldFont(), { subset: true });
  const black = rgb(0, 0, 0);
  const center = (page, text, sz, y, fnt) => {
    const w = fnt.widthOfTextAtSize(text, sz);
    page.drawText(text, { x: L.colX + Math.max(0, (L.colW - w) / 2), y, size: sz, font: fnt, color: black });
  };
  for (const [i, c] of codes.entries()) {
    const t = labelTexts(c, startNo + i, { model, modelName, size });
    const page = doc.addPage([L.W, L.H]);
    const img = await doc.embedPng(await datamatrixPng(c.full));
    page.drawImage(img, { x: L.dmX, y: L.dmY, width: L.dm, height: L.dm });

    // Правая колонка: блок строк по центру по вертикали над нижней полосой.
    const rows = [];
    if (t.model) { const r = fitText(b, t.model, L.colW, F.model, 4.5); rows.push([r.text, r.size, b]); }
    if (F.nameLines && t.name) {
      const r = wrapText(b, t.name, L.colW, F.name, F.nameMin, F.nameLines);
      for (const l of r.lines) rows.push([l, r.size, b]);
    }
    { const r = fitText(b, t.size, L.colW, F.size, 5); rows.push([r.text, r.size, b]); }
    if (L.small) { const r = fitText(b, `№ ${t.number}`, L.colW, F.number, 4.5); rows.push([r.text, r.size, b]); }
    const gap = (sz) => sz * 1.2;
    const blockH = rows.reduce((a, [, sz]) => a + gap(sz), 0);
    const top = L.H - L.m, bottom = L.stripH + L.m;
    let y = bottom + (top - bottom + blockH) / 2;
    for (const [text, sz, fnt] of rows) { y -= gap(sz); center(page, text, sz, y + sz * 0.2, fnt); }

    // Нижняя полоса: код текстом слева, номер справа.
    if (!L.small) {
      const numW = b.widthOfTextAtSize(t.number, F.number);
      page.drawText(t.number, { x: L.W - L.m - numW, y: L.m + 0.3 * MM, size: F.number, font: b, color: black });
      const h = fitText(f, t.human, L.W - 2 * L.m - numW - 2 * MM, F.human, F.humanMin);
      page.drawText(h.text, { x: L.m, y: L.m + 0.6 * MM, size: h.size, font: f, color: black });
    }
  }
  return doc.save();
}
