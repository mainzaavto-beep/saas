// Коды маркировки «Честный знак»: чистое ядро (без БД).
// КМ лёгкой промышленности: 01<GTIN14>21<серийный>␝91<4>␝92<44>. Ключ кода — GTIN + серийный.
// Спека: docs/superpowers/specs/2026-12-01-chestny-znak-codes-design.md
import { compareSizes, normLabel } from "./purchaseItems.js";

export const GS = "\x1d";
export const ISSUE_QTY_MAX = 100000;
const SERIAL_FIXED = 13; // длина серийного без разделителя (лёгкая промышленность)
const SERIAL_MAX = 20; // GS1 AI 21
// Набор символов GS1 AI 82 (серийный), ключ проверки 91 и криптоподпись 92 лёгкой промышленности.
const SERIAL_RE = /^[!"%&'()*+,\-./0-9:;<=>?A-Z_a-z]{1,20}$/;
const K91_RE = /^[A-Za-z0-9]{4}$/;
const K92_RE = /^[A-Za-z0-9+/=]{44}$/;

// GS1 mod-10: веса 3,1,3,… справа налево, не считая контрольной цифры.
export function gtinCheckDigitOk(digits) {
  const d = String(digits ?? "");
  if (!/^\d+$/.test(d) || ![8, 12, 13, 14].includes(d.length)) return false;
  const body = d.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += +body[i] * ((body.length - i) % 2 === 1 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === +d[d.length - 1];
}

export function normalizeGtin(raw) {
  const s = String(raw ?? "").replace(/\s+/g, "");
  if (!/^\d{13,14}$/.test(s)) return null;
  const g = s.length === 13 ? "0" + s : s;
  return gtinCheckDigitOk(g) ? g : null;
}

// GTIN из штрихкода карточки: 13/14 цифр, верная контрольная, не внутренний ШК WB (20… → после нормализации 02…).
export function isMarketGtin(barcode) {
  const g = normalizeGtin(barcode);
  if (!g || g.startsWith("02")) return null;
  return g;
}

// Текстовые формы разделителя GS из файлов/сканеров → настоящий \x1d.
function unifyGs(s) {
  return s.replace(/\\u001d|\\x1d|<GS>|\{GS\}|␝/gi, GS);
}

function stripPrefix(s) {
  let t = s.trim();
  if (t.length > 1 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1).replace(/""/g, '"');
  t = t.replace(/^\][a-zA-Z]\d/, ""); // префикс символики сканера (]d2, ]C1)
  while (t.startsWith(GS)) t = t.slice(1);
  return t;
}

// tail:false — код без криптохвоста 91/92: распознан, но для печати непригоден (загрузка его отклоняет).
function build(gtin, serial, k91, k92) {
  if (!gtinCheckDigitOk(gtin)) return null;
  if (!SERIAL_RE.test(serial || "")) return null;
  const head = `01${gtin}21${serial}`;
  if (k91 == null) return { gtin, serial, full: head, tail: false };
  if (!K91_RE.test(k91) || !K92_RE.test(k92)) return null;
  return { gtin, serial, full: `${head}${GS}91${k91}${GS}92${k92}`, tail: true };
}

// Хвост после серийного: «91xxxx 92yyyy» (с GS или без) либо пусто.
function parseTail(rest) {
  let t = rest;
  if (t.startsWith(GS)) t = t.slice(1);
  if (!t) return { k91: null, k92: null };
  if (!t.startsWith("91") || t.length < 6) return null;
  const k91 = t.slice(2, 6);
  if (k91.includes(GS)) return null;
  t = t.slice(6);
  if (t.startsWith(GS)) t = t.slice(1);
  if (!t.startsWith("92")) return null;
  const k92 = t.slice(2);
  if (!k92 || k92.includes(GS)) return null;
  return { k91, k92 };
}

export function parseMarkingCode(raw) {
  if (raw == null) return null;
  const s = stripPrefix(unifyGs(String(raw)));
  if (!s) return null;

  // Человекочитаемая форма: (01)…(21)…(91)…(92)…
  if (s.startsWith("(01)")) {
    const m = /^\(01\)(\d{14})\(21\)(.+?)(?:\(91\)(.{4})\(92\)(.+))?$/.exec(s.replace(new RegExp(GS, "g"), ""));
    if (!m) return null;
    return build(m[1], m[2], m[3] ?? null, m[4] ?? null);
  }

  const m = /^01(\d{14})21/.exec(s);
  if (!m) return null;
  const afterAi = s.slice(m[0].length);
  const gsAt = afterAi.indexOf(GS);
  let serial, rest;
  if (gsAt >= 0) {
    serial = afterAi.slice(0, gsAt);
    rest = afterAi.slice(gsAt);
  } else {
    // Без разделителя: серийный фиксированной длины, дальше 91/92 подряд (или ничего).
    if (afterAi.length === 0) return null;
    if (afterAi.length <= SERIAL_MAX && !/^.{13}91/.test(afterAi)) {
      serial = afterAi;
      rest = "";
    } else {
      serial = afterAi.slice(0, SERIAL_FIXED);
      rest = afterAi.slice(SERIAL_FIXED);
    }
  }
  const tail = parseTail(rest);
  if (!tail) return null;
  return build(m[1], serial, tail.k91, tail.k92);
}

const looksLikeKm = (s) => /^(01\d{14}21|\(01\)\d{14}\(21\))/.test(s);

// Ячейки CSV-строки с учётом кавычек.
function csvCells(line, delim) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"' && cur === "") q = true;
    else if (c === delim) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

// Строки файла кодов. Строка, где код не найден, остаётся как есть (будет «не разобрано») — кроме первой
// строки-заголовка CSV. Пустые строки пропускаются.
export function splitCodeLines(text) {
  const lines = String(text ?? "").replace(/^﻿/, "").split(/\r\n|\r|\n/);
  const out = [];
  let first = true;
  for (const rawLine of lines) {
    const line = unifyGs(rawLine).trim();
    if (!line) continue;
    const isFirst = first;
    first = false;
    if (parseMarkingCode(line)) { out.push(line); continue; }
    let found = null;
    for (const d of [";", "\t", ","]) {
      if (!line.includes(d)) continue;
      found = csvCells(line, d).find((c) => looksLikeKm(stripPrefix(c)));
      if (found) break;
    }
    if (found) out.push(found);
    else if (!(isFirst && !looksLikeKm(stripPrefix(line)))) out.push(line);
  }
  return out;
}

// Классификация строк загрузки в конкретный GTIN. existing — Set ключей `${gtin}|${serial}` уже в базе.
export function classifyUpload(lines, { gtin, existing = new Set() }) {
  const counts = { total: lines.length, accepted: 0, dup_in_db: 0, dup_in_file: 0, wrong_gtin: 0, bad_format: 0, no_tail: 0 };
  const accepted = [], rejected = [], seen = new Set();
  const reject = (line, reason) => { counts[reason]++; rejected.push({ line, reason }); };
  for (const line of lines) {
    const p = parseMarkingCode(line);
    if (!p) { reject(line, "bad_format"); continue; }
    if (p.gtin !== gtin) { reject(line, "wrong_gtin"); continue; }
    if (!p.tail) { reject(line, "no_tail"); continue; }
    const key = `${p.gtin}|${p.serial}`;
    if (seen.has(key)) { reject(line, "dup_in_file"); continue; }
    seen.add(key);
    if (existing.has(key)) { reject(line, "dup_in_db"); continue; }
    accepted.push({ gtin: p.gtin, serial: p.serial, full: p.full });
    counts.accepted++;
  }
  return { accepted, rejected, counts };
}

// GTIN ↔ модель + размер против карточек WB/Ozon, где этот GTIN стоит штрихкодом.
// cards: [{ source, nm_id, product_id, size, articleIds: [id моделей, к которым привязана карточка] }].
// Ошибка — текст; null — противоречий нет (или карточек нет: тогда проверить не с чем).
// Размер: годится совпадение хотя бы с одной карточкой, где размер указан. Модель: если карточки привязаны к моделям,
// выбранная должна быть среди них. articleCodes — Map(id модели → код) для текста ошибки.
export function gtinCardConflict({ size, articleId }, cards = [], articleCodes = new Map()) {
  const where = (c) => (c.source === "wb" ? `WB ${c.nm_id}` : `Ozon ${c.product_id}`);
  const sized = cards.filter((c) => normLabel(c.size));
  if (sized.length && !sized.some((c) => normLabel(c.size) === normLabel(size))) {
    const list = sized.map((c) => `${where(c)} — размер ${String(c.size).trim()}`).join("; ");
    return `GTIN в карточке ${list}, а выбран размер ${String(size ?? "").trim() || "—"}`;
  }
  const linked = [...new Set(cards.flatMap((c) => c.articleIds || []))];
  if (linked.length && !linked.includes(Number(articleId))) {
    const names = linked.map((id) => articleCodes.get(id) || `#${id}`).join(", ");
    return `карточка с этим GTIN привязана к модели ${names} — выберите её или поправьте привязку в «Справочнике артикулов»`;
  }
  return null;
}

// Строка отклонённого кода для ответа страницы — без криптохвоста (полные КМ только в скачивании).
export function maskCodeLine(line) {
  const s = String(line ?? "").replace(/\\u001d|\\x1d|<GS>/gi, GS);
  return s.split(GS)[0].slice(0, 40);
}

// code_ids возврата: не передано → вся выдача ({ids:null}); иначе непустой массив положительных целых.
export function parseReturnCodeIds(v) {
  if (v === undefined || v === null) return { ids: null };
  if (!Array.isArray(v)) return { error: "code_ids — список кодов" };
  const ids = [...new Set(v.map(Number).filter((x) => Number.isInteger(x) && x > 0))];
  if (!ids.length) return { error: "выберите коды" };
  return { ids };
}

const cleanText = (v, max) => {
  const t = String(v ?? "").trim();
  return t ? t.slice(0, max) : null;
};

export function validateIssueInput(raw) {
  const q = String(raw?.qty ?? "").trim();
  if (!/^\d+$/.test(q)) return { error: "количество — целое число" };
  const qty = Number(q);
  if (qty < 1 || qty > ISSUE_QTY_MAX) return { error: `количество от 1 до ${ISSUE_QTY_MAX}` };
  const sup = String(raw?.recipient_supplier ?? "").trim();
  const recipient_supplier = /^\d+$/.test(sup) && Number(sup) > 0 ? Number(sup) : null;
  const recipient_text = cleanText(raw?.recipient_text, 200);
  if (!recipient_supplier && !recipient_text) return { error: "укажите, кому выдаёте коды" };
  return { qty, recipient_supplier, recipient_text, note: cleanText(raw?.note, 500) };
}

// Строки страницы: модель × размер. need: Map(articleId → Map(normSize → {ff, ordered, plan})).
export function buildMarkingRows({ directory = [], gtins = [], counts = new Map(), need = new Map() }) {
  const arts = new Map(directory.map((a) => [a.id, a]));
  const rows = new Map();
  const rowOf = (aid, key, label) => {
    const k = `${aid}|${key}`;
    if (!rows.has(k)) {
      const a = arts.get(aid);
      const n = need.get(aid)?.get(key);
      rows.set(k, {
        articleId: aid,
        code: a?.code ?? `#${aid}`,
        name: a ? a.name : "(модель не найдена)",
        photo: a?.photo ?? null,
        size: label,
        gtins: [],
        free: 0,
        ff: n ? n.ff : null,
        ordered: n?.ordered ?? 0,
        plan: n?.plan ?? 0,
      });
    }
    return rows.get(k);
  };
  for (const g of gtins) {
    const label = String(g.size ?? "").trim();
    const r = rowOf(g.article_id, normLabel(label), label);
    const c = counts.get(g.id) || { free: 0, issued: 0, spoiled: 0 };
    r.gtins.push({ id: g.id, gtin: g.gtin, free: c.free, issued: c.issued, spoiled: c.spoiled });
    r.free += c.free;
  }
  for (const [aid, sizes] of need) {
    for (const [key, n] of sizes) {
      if (!(n.ordered > 0 || n.plan > 0 || (n.ff ?? 0) > 0)) continue;
      rowOf(aid, key, key.toUpperCase());
    }
  }
  const out = [...rows.values()];
  for (const r of out) {
    r.gtins.sort((a, b) => a.id - b.id);
    r.short = r.free < r.plan;
  }
  out.sort((a, b) => String(a.code).localeCompare(String(b.code), "ru", { numeric: true })
    || compareSizes(a.size, b.size));
  return out;
}
