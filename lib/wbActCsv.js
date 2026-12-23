// Акт приёмки товара WB (xlsx) → CSV кодов маркировки для УПД в ЛК «Честного знака» (23.12.2026).
// Раньше этот CSV отдавал сам WB, теперь — только акт с колонкой «КИЗ» (строка на штуку).
// Формат CSV — как у прежнего файла WB: `№,,,<кол-во>,796,без НДС,КИЗ,<коды…>`, UTF-8 без BOM, \n.
// Чистое ядро + чтение xlsx; в БД ничего не пишет. Спека docs/superpowers/specs/2026-12-23-wb-act-to-cz-csv-design.md
import ExcelJS from "exceljs";
import { parseMarkingCode } from "./marking.js";

const norm = (v) => String(v ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const text = (v) => (v == null ? "" : String(v).trim());
const HEADERS = {
  barcode: (h) => h === "баркод",
  article: (h) => h === "артикул продавца",
  size: (h) => h.startsWith("сорт") || h.includes("размер"),
  kiz: (h) => h === "киз",
  qty: (h) => h === "кол-во" || h === "количество",
};

const isPosNo = (v) => (typeof v === "number" && Number.isInteger(v) && v > 0) || /^\d+$/.test(text(v));

export function parseAct(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const hdrAt = list.findIndex((r) => (r || []).some((c) => HEADERS.kiz(norm(c))));
  if (hdrAt < 0) return { error: "не похоже на акт приёмки WB: нет колонки «КИЗ»" };
  const col = {};
  (list[hdrAt] || []).forEach((c, i) => {
    const h = norm(c);
    for (const [key, is] of Object.entries(HEADERS)) if (col[key] == null && h && is(h)) col[key] = i;
  });

  let actNo = null, actDate = null;
  for (const r of list.slice(0, hdrAt)) {
    for (const c of r || []) {
      const s = text(c);
      const n = /Акт\s+при[её]мки.*№\s*(\d+)/i.exec(s);
      if (n && !actNo) actNo = n[1];
      const d = /"?(\d{1,2})"?\s+(\d{1,2})\s+(\d{4})/.exec(s);
      if (d && !actDate) actDate = `${d[1].padStart(2, "0")}.${d[2].padStart(2, "0")}.${d[3]}`;
    }
  }

  const lines = [];
  let total = null;
  for (const r of list.slice(hdrAt + 1)) {
    const row = r || [];
    if (norm(row[0]) === "итого") {
      const asNum = (c) => (text(c) === "" ? NaN : Number(c));
      const inQty = col.qty != null ? asNum(row[col.qty]) : NaN;
      const nums = row.slice(1).map(asNum).filter(Number.isFinite);
      total = Number.isFinite(inQty) ? inQty : nums.length ? nums[nums.length - 1] : null;
      continue;
    }
    const kiz = text(row[col.kiz]);
    // Позиция — строка с № п/п; без номера, но с кодом в колонке КИЗ — тоже (код не должен пропасть молча).
    const posNo = isPosNo(row[0]);
    if (!posNo && !parseMarkingCode(kiz)) continue;
    const qtyRaw = col.qty != null ? row[col.qty] : null;
    // Строка нумерации колонок «1 2 3 … 8» под шапкой — не позиция.
    if (text(row[1]) && row.every((c) => c == null || /^\d+$/.test(text(c)))) continue;
    lines.push({
      row: posNo ? Number(row[0]) : null,
      barcode: col.barcode != null ? text(row[col.barcode]) : "",
      article: col.article != null ? text(row[col.article]) : "",
      size: col.size != null ? text(row[col.size]) : "",
      kiz,
      qty: text(qtyRaw) === "" ? null : Number(qtyRaw),
    });
  }
  return { actNo, actDate, total, lines };
}

export function buildAct(parsed) {
  const codes = [], groups = [], warnings = [];
  const byGtin = new Map();
  const seen = new Set();
  let empty = 0, dups = 0, qtyOff = 0, noPos = 0;
  const bad = [];
  const mixed = new Set();
  for (const l of parsed?.lines || []) {
    if (l.qty != null && l.qty !== 1) qtyOff++;
    if (l.row == null) noPos++;
    if (!l.kiz) { empty++; continue; }
    const p = parseMarkingCode(l.kiz);
    if (!p) { bad.push(l.row); continue; }
    const code = `01${p.gtin}21${p.serial}`;
    if (seen.has(code)) { dups++; continue; }
    seen.add(code);
    codes.push({ gtin: p.gtin, code, article: l.article, size: l.size });
    let g = byGtin.get(p.gtin);
    if (!g) { g = { gtin: p.gtin, article: l.article, size: l.size, count: 0 }; byGtin.set(p.gtin, g); groups.push(g); }
    else if (g.article !== l.article || g.size !== l.size) mixed.add(p.gtin);
    g.count++;
  }
  if (empty) warnings.push(`${empty} шт без кода`);
  if (dups) warnings.push(`${dups} повтор(ов) кода убрано`);
  if (bad.length) warnings.push(`${bad.length} код(ов) не разобрано: строки ${bad.slice(0, 10).join(", ")}${bad.length > 10 ? "…" : ""}`);
  if (noPos) warnings.push(`${noPos} строк(и) без номера позиции — коды взяты, проверьте акт`);
  if (qtyOff) warnings.push(`кол-во не 1 в ${qtyOff} строк(ах)`);
  if (parsed?.total != null && parsed.total !== codes.length) warnings.push(`кодов ${codes.length}, а в «Итого» акта ${parsed.total}`);
  for (const g of mixed) warnings.push(`GTIN ${g} встречается у разных артикулов/размеров — проверьте акт`);
  return { codes, groups, warnings };
}

const csvField = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const csvRow = (no, list) => [String(no), "", "", String(list.length), "796", "без НДС", "КИЗ", ...list].map(csvField).join(",");

export function actCsv(codes, { perGtin = false } = {}) {
  const list = codes || [];
  if (!perGtin) return `${csvRow(1, list.map((c) => c.code))}\n`;
  const by = new Map();
  for (const c of list) {
    if (!by.has(c.gtin)) by.set(c.gtin, []);
    by.get(c.gtin).push(c.code);
  }
  return [...by.values()].map((l, i) => `${csvRow(i + 1, l)}\n`).join("");
}

export const actFileName = (actNo) => (actNo ? `chestniy-znak-${actNo}.csv` : "chestniy-znak.csv");

function cellValue(v) {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text ?? "").join("");
    if ("result" in v) return cellValue(v.result);
    if ("text" in v) return v.text;
    return null;
  }
  return v;
}

// Значения первого листа построчно (индекс 0 = колонка A). Пустые строки — [].
export async function readActRows(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const out = [];
  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const vals = [];
    for (let c = 1; c <= row.cellCount; c++) vals.push(cellValue(row.getCell(c).value));
    out.push(vals);
  }
  return out;
}
