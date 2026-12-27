// lib/supplierArticlesXlsx.js — выгрузка «Справочника артикулов» в Excel с фото (30.11.2026, просьба владельца).
// Только для владельца (в файле настоящие названия у поставщиков) — роут режет остальных. Строка = модель
// (внутренний артикул); заказано по размерам — те же позиции, что колонка «В заказах» на странице
// (directoryUsage: articleMatcher по всем живым заказам), разложенные по варианту позиции.
import ExcelJS from "exceljs";
import { articleMatcher } from "./purchaseItems.js";
import { BADGES } from "./novelty.js";

const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "3XL", "XXXL", "4XL", "5XL"];
export const NO_SIZE = "без размера";

// Заказано по моделям и размерам: Map(id модели → Map(размер → шт)). Размер — вариант позиции (без регистра/пробелов
// по краям, в верхнем регистре); пустой вариант — «без размера».
export function directorySizeUsage(directory = [], bundles = []) {
  const match = articleMatcher(directory);
  const out = new Map();
  for (const { lines = [] } of bundles || []) {
    for (const line of lines) {
      const a = match(line);
      if (!a) continue;
      const size = String(line.variant || "").trim().toUpperCase() || NO_SIZE;
      const m = out.get(Number(a.id)) || new Map();
      m.set(size, (m.get(size) || 0) + (Number(line.qty) || 0));
      out.set(Number(a.id), m);
    }
  }
  return out;
}

// Порядок колонок размеров: известная линейка XS…XL, затем прочие по алфавиту, «без размера» — последней.
export function sizeColumns(sizeUsage) {
  const all = new Set();
  for (const m of sizeUsage.values()) for (const s of m.keys()) all.add(s);
  const rank = (s) => (s === NO_SIZE ? 1e4 : SIZE_ORDER.includes(s) ? SIZE_ORDER.indexOf(s) : 1e3);
  return [...all].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "ru"));
}

const photoOf = (dataUrl) => {
  const m = /^data:image\/(jpeg|png);base64,(.+)$/.exec(String(dataUrl || ""));
  return m ? { extension: m[1], base64: m[2] } : null;
};

// items — строки GET справочника (модель + aliases + links + badge), sizeUsage — directorySizeUsage.
export async function buildSupplierArticlesXlsx(items = [], sizeUsage = new Map(), { day = "" } = {}) {
  const sizes = sizeColumns(sizeUsage);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Справочник артикулов", { views: [{ state: "frozen", ySplit: 4, xSplit: 3 }] });
  const font = { name: "Arial", size: 10 };
  const cols = [
    { h: "Фото", w: 16 }, { h: "Код", w: 10 }, { h: "Название модели", w: 30 }, { h: "Метка", w: 14 },
    { h: "Поставщик", w: 20 }, { h: "Название у поставщика", w: 34 }, { h: "Карточки WB / Ozon", w: 22 },
    ...sizes.map((s) => ({ h: s, w: s === NO_SIZE ? 12 : 7, num: true })),
    { h: "Заказано, шт", w: 12, num: true, total: true }, { h: "Примечание", w: 24 }, { h: "Заведён", w: 12 },
  ];
  cols.forEach((c, i) => { ws.getColumn(i + 1).width = c.w; });
  ws.getCell("A1").value = "Справочник артикулов";
  ws.getCell("A1").font = { name: "Arial", size: 14, bold: true };
  ws.getCell("A2").value = `Выгрузка из панели${day ? ` ${day}` : ""}. «Заказано» — позиции заказов закупки, как колонка «В заказах» на странице, шт.`;
  ws.getCell("A2").font = { name: "Arial", size: 9, italic: true, color: { argb: "FF666666" } };

  const HR = 4;
  const border = { top: { style: "thin", color: { argb: "FFBFBFBF" } }, left: { style: "thin", color: { argb: "FFBFBFBF" } },
    bottom: { style: "thin", color: { argb: "FFBFBFBF" } }, right: { style: "thin", color: { argb: "FFBFBFBF" } } };
  const head = ws.getRow(HR);
  cols.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.value = c.h;
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF305496" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = border;
  });

  const IMG = 110;
  const sz0 = 8, szN = sz0 + sizes.length - 1, totCol = szN + 1;
  const L = (n) => ws.getColumn(n).letter;
  let r = HR + 1;
  for (const a of items) {
    const suppliers = [...new Set((a.aliases || []).map((x) => x.supplier || "—"))];
    const many = suppliers.length > 1;
    const cards = (a.links || []).map((k) => (k.platform === "wb" ? `WB ${k.nm_id}` : `Ozon ${k.product_id}`) + (k.variant ? ` (${k.variant})` : "")).join("\n");
    const sz = sizeUsage.get(Number(a.id)) || new Map();
    const values = [null, a.code, a.name || null, a.badge ? BADGES[a.badge] : "—", suppliers.join("\n") || "—",
      (a.aliases || []).map((x) => (many ? `${x.code} (${x.supplier || "—"})` : x.code)).join("\n") || "—",
      cards || "нет карточек", ...sizes.map((s) => sz.get(s) || null),
      sizes.length ? { formula: `SUM(${L(sz0)}${r}:${L(szN)}${r})` } : 0,
      a.note || null, a.created_at ? new Date(String(a.created_at).slice(0, 10) + "T00:00:00Z") : null];
    const row = ws.getRow(r);
    values.forEach((v, i) => {
      const cell = row.getCell(i + 1), c = cols[i];
      cell.value = v;
      cell.font = { ...font, bold: i === 1 || !!c.total };
      cell.alignment = { vertical: "middle", wrapText: true, horizontal: c.num || i === 1 || i === 3 ? "center" : "left" };
      cell.border = border;
      if (c.num) cell.numFmt = '#,##0;-#,##0;"—"';
    });
    row.getCell(cols.length).numFmt = "DD.MM.YYYY";
    row.height = IMG * 0.75 + 6;
    const p = photoOf(a.photo);
    if (p) {
      const id = wb.addImage(p);
      ws.addImage(id, { tl: { col: 0.05, row: r - 1 + 0.05 }, ext: { width: IMG, height: IMG } });
    } else {
      const cell = row.getCell(1);
      cell.value = a.photo ? "фото WebP — смотрите в панели" : "нет фото";
      cell.font = { name: "Arial", size: 9, italic: true, color: { argb: "FF999999" } };
    }
    r++;
  }
  const foot = ws.getRow(r);
  foot.getCell(3).value = "Итого";
  foot.getCell(3).font = { name: "Arial", size: 10, bold: true };
  for (let c = sz0; c <= totCol; c++) {
    const cell = foot.getCell(c);
    cell.value = items.length ? { formula: `SUM(${L(c)}${HR + 1}:${L(c)}${r - 1})` } : 0;
    cell.font = { name: "Arial", size: 10, bold: true };
    cell.alignment = { horizontal: "center" };
    cell.numFmt = '#,##0;-#,##0;"—"';
    cell.border = border;
  }
  ws.autoFilter = { from: { row: HR, column: 2 }, to: { row: HR, column: cols.length } };
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  wb.calcProperties = { fullCalcOnLoad: true };
  return wb.xlsx.writeBuffer();
}
