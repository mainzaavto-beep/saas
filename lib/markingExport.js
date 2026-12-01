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
export const LABEL_SIZES = { "58x40": [58, 40], "43x25": [43, 25], "30x20": [30, 20] };
export const LABEL_DEFAULT = "58x40";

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

// Одна этикетка на страницу (под термопринтер). Слева DataMatrix, справа подписи; на 30×20 — только размер.
export async function labelsPdf(codes, { model = "", size = "", labelSize = LABEL_DEFAULT } = {}) {
  const [wMm, hMm] = LABEL_SIZES[labelSize] || LABEL_SIZES[LABEL_DEFAULT];
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const f = await doc.embedFont(font(), { subset: true });
  const W = wMm * MM, H = hMm * MM, m = 1.5 * MM;
  const small = hMm < 25;
  const dm = Math.min(H - 2 * m, W * 0.6);
  const fs = small ? 7 : hMm < 30 ? 5.5 : 7;
  const tx = m + dm + 1.5 * MM, tw = W - tx - m;
  const fit = (s, sz) => {
    let t = String(s);
    while (t.length > 1 && f.widthOfTextAtSize(t, sz) > tw) t = t.slice(0, -1);
    return t;
  };
  for (const c of codes) {
    const page = doc.addPage([W, H]);
    const img = await doc.embedPng(await datamatrixPng(c.full));
    page.drawImage(img, { x: m, y: (H - dm) / 2, width: dm, height: dm });
    const lines = small
      ? [String(size)]
      : [`${model}`, `Размер ${size}`, `GTIN ${c.gtin}`, `…${String(c.serial).slice(-6)}`];
    let y = H - m - fs;
    for (const [i, l] of lines.entries()) {
      const sz = small ? 9 : i === 1 ? fs + 1.5 : fs;
      page.drawText(fit(l, sz), { x: tx, y, size: sz, font: f, color: rgb(0, 0, 0) });
      y -= sz * 1.35;
    }
  }
  return doc.save();
}
