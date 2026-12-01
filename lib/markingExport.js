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

// Раскладка этикетки (pt): слева DataMatrix (не шире половины этикетки), справа колонка подписей.
export function labelLayout(labelSize) {
  const [wMm, hMm] = LABEL_SIZES[labelSize] || LABEL_SIZES[LABEL_DEFAULT];
  const W = wMm * MM, H = hMm * MM, m = 1.5 * MM;
  const small = hMm < 25;
  const dm = Math.min(H - 2 * m, W * 0.5);
  const textX = m + dm + 1.5 * MM;
  return { W, H, m, dm, textX, textW: W - textX - m, small, fontSize: small ? 9 : hMm < 30 ? 6 : 7.5 };
}

// Одна этикетка на страницу (под термопринтер). Слева DataMatrix, справа: модель, размер, GTIN, конец серийного;
// на 30×20 — только размер.
export async function labelsPdf(codes, { model = "", size = "", labelSize = LABEL_DEFAULT } = {}) {
  const L = labelLayout(labelSize);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const f = await doc.embedFont(font(), { subset: true });
  for (const c of codes) {
    const page = doc.addPage([L.W, L.H]);
    const img = await doc.embedPng(await datamatrixPng(c.full));
    page.drawImage(img, { x: L.m, y: (L.H - L.dm) / 2, width: L.dm, height: L.dm });
    const lines = L.small
      ? [[String(size), L.fontSize]]
      : [[model, L.fontSize], [`Размер ${size}`, L.fontSize + 2], [c.gtin, L.fontSize], [`…${String(c.serial).slice(-6)}`, L.fontSize]];
    let y = L.H - L.m;
    for (const [text, sz] of lines) {
      const r = fitText(f, text, L.textW, sz, 4.5);
      y -= r.size * 1.25;
      page.drawText(r.text, { x: L.textX, y, size: r.size, font: f, color: rgb(0, 0, 0) });
      y -= r.size * 0.2;
    }
  }
  return doc.save();
}
