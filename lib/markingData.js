// lib/markingData.js — БД «Честного знака» (01.12.2026): GTIN, коды маркировки, загрузки, выдачи.
// Всё внутри withCabinet (одна транзакция роута), запросы строго последовательно. Строгость — в самой базе:
// UNIQUE (cabinet_id, gtin, serial) и FOR UPDATE SKIP LOCKED при выдаче. Ни одна функция не пишет, если
// возвращает { error } (withCabinet коммитит и ответ с ошибкой). Спека docs/superpowers/specs/2026-12-01-chestny-znak-codes-design.md.
import { tenantQuery } from "./db.js";
import { classifyUpload, normalizeGtin, isMarketGtin, parseMarkingCode, maskCodeLine, gtinCardConflict } from "./marking.js";
import { loadDirectory } from "./purchaseItemsData.js";
import { buildItems, todayMsk } from "./purchaseItems.js";
import { loadAllBundles } from "./purchaseOrdersData.js";
import { loadPlanItems } from "./productionPlanData.js";
import { planEntries } from "./productionPlan.js";
import { aggregateSupply } from "./orderPlan.js";
import { loadToMpBySize } from "./orderPlanData.js";

const CAB = "current_setting('app.cabinet_id')::bigint";
const INSERT_CHUNK = 5000;
const num = (v) => Number(v) || 0;
const idOrNull = (v) => (v == null || v === "" ? null : Number(v));
const serialTail = (s) => String(s || "").slice(-4);

// ── GTIN ────────────────────────────────────────────────────────────────────────
export async function loadGtins() {
  const r = await tenantQuery(
    `SELECT id, gtin, article_id, size, source, nm_id, product_id FROM tenant.marking_gtins
      WHERE deleted_at IS NULL ORDER BY id`);
  return r.map((g) => ({ id: Number(g.id), gtin: g.gtin, article_id: Number(g.article_id), size: g.size, source: g.source,
    nm_id: idOrNull(g.nm_id), product_id: idOrNull(g.product_id) }));
}

async function loadGtin(id, { lock = false } = {}) {
  const r = await tenantQuery(
    `SELECT id, gtin, article_id, size FROM tenant.marking_gtins WHERE id = $1 AND deleted_at IS NULL${lock ? " FOR UPDATE" : ""}`,
    [Number(id)]);
  return r[0] ? { id: Number(r[0].id), gtin: r[0].gtin, article_id: Number(r[0].article_id), size: r[0].size } : null;
}

async function articleExists(id) {
  const r = await tenantQuery(`SELECT 1 FROM tenant.supplier_articles WHERE id = $1 AND deleted_at IS NULL`, [Number(id)]);
  return r.length > 0;
}

// GTIN из карточек WB/Ozon, ещё не заведённые. directory — loadDirectory() (для подсказки модели по привязке).
export async function gtinCandidates(directory = []) {
  const live = new Set((await loadGtins()).map((g) => g.gtin));
  const wbOwner = new Map(), ozOwner = new Map();
  for (const a of directory) for (const l of a.links || []) {
    if (l.nm_id != null && !wbOwner.has(l.nm_id)) wbOwner.set(l.nm_id, a.id);
    if (l.product_id != null && !ozOwner.has(l.product_id)) ozOwner.set(l.product_id, a.id);
  }
  const out = new Map();
  const wb = await tenantQuery(
    `SELECT b.barcode, b.nm_id, b.tech_size, a.name FROM tenant.wb_barcodes b
       LEFT JOIN tenant.wb_articles a ON a.cabinet_id = b.cabinet_id AND a.nm_id = b.nm_id
      ORDER BY b.nm_id, b.tech_size`);
  for (const x of wb) {
    const g = isMarketGtin(x.barcode);
    if (!g || live.has(g) || out.has(g)) continue;
    const nm = Number(x.nm_id);
    out.set(g, { gtin: g, source: "wb", nm_id: nm, product_id: null, size: x.tech_size || "", cardName: x.name || `WB ${nm}`,
      suggestedArticleId: wbOwner.get(nm) ?? null });
  }
  const oz = await tenantQuery(
    `SELECT product_id, unnest(COALESCE(barcodes, ARRAY[barcode])) AS barcode, size, name FROM tenant.ozon_products
      WHERE barcodes IS NOT NULL OR barcode IS NOT NULL ORDER BY product_id`);
  for (const x of oz) {
    const g = isMarketGtin(x.barcode);
    if (!g || live.has(g)) continue;
    const pid = Number(x.product_id);
    const hit = out.get(g);
    if (hit) {
      if (hit.product_id == null) hit.product_id = pid;
      if (hit.suggestedArticleId == null) hit.suggestedArticleId = ozOwner.get(pid) ?? null;
      continue;
    }
    out.set(g, { gtin: g, source: "ozon", nm_id: null, product_id: pid, size: x.size || "", cardName: x.name || `Ozon ${pid}`,
      suggestedArticleId: ozOwner.get(pid) ?? null });
  }
  return [...out.values()];
}

// Карточки WB/Ozon, где этот GTIN стоит штрихкодом (13- и 14-значная запись — одно и то же).
export async function gtinCards(gtin, directory) {
  const wbOwner = new Map(), ozOwner = new Map();
  for (const a of directory) for (const l of a.links || []) {
    if (l.nm_id != null) wbOwner.set(l.nm_id, [...(wbOwner.get(l.nm_id) || []), a.id]);
    if (l.product_id != null) ozOwner.set(l.product_id, [...(ozOwner.get(l.product_id) || []), a.id]);
  }
  const key = String(gtin).replace(/^0+/, "");
  const wb = await tenantQuery(
    `SELECT DISTINCT nm_id, tech_size FROM tenant.wb_barcodes WHERE ltrim(barcode, '0') = $1`, [key]);
  const oz = await tenantQuery(
    `SELECT product_id, size FROM tenant.ozon_products
      WHERE EXISTS (SELECT 1 FROM unnest(COALESCE(barcodes, ARRAY[barcode])) b WHERE ltrim(b, '0') = $1)`, [key]);
  return [
    ...wb.map((x) => ({ source: "wb", nm_id: Number(x.nm_id), product_id: null, size: x.tech_size || "",
      articleIds: [...new Set(wbOwner.get(Number(x.nm_id)) || [])] })),
    ...oz.map((x) => ({ source: "ozon", nm_id: null, product_id: Number(x.product_id), size: x.size || "",
      articleIds: [...new Set(ozOwner.get(Number(x.product_id)) || [])] })),
  ];
}

async function cardConflict(gtin, size, articleId) {
  const directory = await loadDirectory();
  const codes = new Map(directory.map((a) => [a.id, a.code]));
  return gtinCardConflict({ size, articleId }, await gtinCards(gtin, directory), codes);
}

const cleanSize = (s) => String(s ?? "").trim().slice(0, 40);

export async function addGtin(v, userId) {
  const gtin = normalizeGtin(v?.gtin);
  if (!gtin) return { error: "GTIN — 13 или 14 цифр с верной контрольной цифрой" };
  const size = cleanSize(v?.size);
  if (!size) return { error: "укажите размер" };
  if (!(await articleExists(v?.article_id))) return { error: "выберите модель из справочника" };
  const conflict = await cardConflict(gtin, size, v.article_id);
  if (conflict) return { error: conflict };
  const source = ["wb", "ozon"].includes(v?.source) ? v.source : "manual";
  const r = await tenantQuery(
    `INSERT INTO tenant.marking_gtins (cabinet_id, gtin, article_id, size, source, nm_id, product_id, created_by)
     VALUES (${CAB}, $1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (cabinet_id, gtin) WHERE deleted_at IS NULL DO NOTHING RETURNING id`,
    [gtin, Number(v.article_id), size, source, idOrNull(v?.nm_id), idOrNull(v?.product_id), userId ?? null]);
  if (!r.length) return { error: "GTIN уже заведён" };
  return { id: Number(r[0].id) };
}

export async function updateGtin(id, v) {
  const g = await loadGtin(id, { lock: true });
  if (!g) return { error: "GTIN не найден" };
  const size = cleanSize(v?.size ?? g.size);
  if (!size) return { error: "укажите размер" };
  const articleId = v?.article_id != null ? Number(v.article_id) : g.article_id;
  if (!(await articleExists(articleId))) return { error: "выберите модель из справочника" };
  const conflict = await cardConflict(g.gtin, size, articleId);
  if (conflict) return { error: conflict };
  await tenantQuery(`UPDATE tenant.marking_gtins SET article_id = $2, size = $3 WHERE id = $1`, [g.id, articleId, size]);
  return { ok: true };
}

export async function deleteGtin(id) {
  const g = await loadGtin(id, { lock: true });
  if (!g) return { error: "GTIN не найден" };
  const c = await tenantQuery(`SELECT COUNT(*)::int AS n FROM tenant.marking_codes WHERE gtin_id = $1`, [g.id]);
  if (num(c[0]?.n) > 0) return { error: "у GTIN есть коды — удалить нельзя, только перепривязать модель/размер" };
  await tenantQuery(`UPDATE tenant.marking_gtins SET deleted_at = now() WHERE id = $1`, [g.id]);
  return { ok: true };
}

// ── коды ────────────────────────────────────────────────────────────────────────
export async function codeCounts() {
  const r = await tenantQuery(`SELECT gtin_id, status, COUNT(*)::int AS n FROM tenant.marking_codes GROUP BY gtin_id, status`);
  const out = new Map();
  for (const x of r) {
    const id = Number(x.gtin_id);
    const c = out.get(id) || { free: 0, issued: 0, spoiled: 0 };
    c[x.status] = num(x.n);
    out.set(id, c);
  }
  return out;
}

// Загрузка строк файла в GTIN. Строка GTIN блокируется — параллельные загрузки в один GTIN идут по очереди.
export async function uploadCodes(gtinId, fileName, lines, userId) {
  const g = await loadGtin(gtinId, { lock: true });
  if (!g) return { error: "GTIN не найден" };
  const serials = [];
  for (const l of lines) {
    const p = parseMarkingCode(l);
    if (p && p.gtin === g.gtin) serials.push(p.serial);
  }
  const existing = new Set();
  for (let i = 0; i < serials.length; i += INSERT_CHUNK) {
    const r = await tenantQuery(`SELECT serial FROM tenant.marking_codes WHERE gtin = $1 AND serial = ANY($2::text[])`,
      [g.gtin, serials.slice(i, i + INSERT_CHUNK)]);
    for (const x of r) existing.add(`${g.gtin}|${x.serial}`);
  }
  const { accepted, rejected, counts } = classifyUpload(lines, { gtin: g.gtin, existing });
  const up = await tenantQuery(
    `INSERT INTO tenant.marking_uploads (cabinet_id, gtin_id, file_name, total_lines, created_by)
     VALUES (${CAB}, $1, $2, $3, $4) RETURNING id`, [g.id, String(fileName || "").slice(0, 200) || null, counts.total, userId ?? null]);
  const uploadId = Number(up[0].id);
  const inserted = new Set();
  for (let i = 0; i < accepted.length; i += INSERT_CHUNK) {
    const part = accepted.slice(i, i + INSERT_CHUNK);
    const r = await tenantQuery(
      `INSERT INTO tenant.marking_codes (cabinet_id, gtin_id, gtin, serial, code_full, upload_id)
       SELECT ${CAB}, $1, $2, s, f, $3 FROM unnest($4::text[], $5::text[]) AS t(s, f)
       ON CONFLICT (cabinet_id, gtin, serial) DO NOTHING RETURNING serial`,
      [g.id, g.gtin, uploadId, part.map((c) => c.serial), part.map((c) => c.full)]);
    for (const x of r) inserted.add(x.serial);
  }
  // Гонка мимо блокировки (тот же GTIN под другой строкой marking_gtins не бывает, но страхуемся): не вставленное — дубль в базе.
  for (const c of accepted) {
    if (inserted.has(c.serial)) continue;
    counts.accepted--;
    counts.dup_in_db++;
    rejected.push({ line: c.full, reason: "dup_in_db" });
  }
  await tenantQuery(
    `UPDATE tenant.marking_uploads SET accepted = $2, dup_in_db = $3, dup_in_file = $4, wrong_gtin = $5, bad_format = $6, no_tail = $7
      WHERE id = $1`,
    [uploadId, counts.accepted, counts.dup_in_db, counts.dup_in_file, counts.wrong_gtin, counts.bad_format, counts.no_tail]);
  // Полные строки КМ наружу не отдаём — только начало (GTIN + серийный) и причину.
  return { uploadId, counts, rejected: rejected.map((x) => ({ line: maskCodeLine(x.line), reason: x.reason })) };
}

export async function listUploads(gtinId) {
  return (await tenantQuery(
    `SELECT id, file_name, total_lines, accepted, dup_in_db, dup_in_file, wrong_gtin, bad_format, no_tail, created_by,
            created_at::text AS created_at
       FROM tenant.marking_uploads WHERE gtin_id = $1 ORDER BY id DESC LIMIT 200`, [Number(gtinId)]))
    .map((u) => ({ ...u, id: Number(u.id), created_by: idOrNull(u.created_by) }));
}

// ── выдача ──────────────────────────────────────────────────────────────────────
// Всё или ничего: свободных меньше qty → { error, free } без единой записи.
export async function issueCodes(gtinId, v, userId) {
  const g = await loadGtin(gtinId);
  if (!g) return { error: "GTIN не найден" };
  if (v.recipient_supplier_id != null) {
    const s = await tenantQuery(`SELECT 1 FROM tenant.suppliers WHERE id = $1 AND deleted_at IS NULL`, [Number(v.recipient_supplier_id)]);
    if (!s.length) return { error: "поставщик не найден" };
  }
  const picked = await tenantQuery(
    `SELECT id FROM tenant.marking_codes WHERE gtin_id = $1 AND status = 'free' ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED`,
    [g.id, Number(v.qty)]);
  if (picked.length < Number(v.qty)) {
    const f = await tenantQuery(`SELECT COUNT(*)::int AS n FROM tenant.marking_codes WHERE gtin_id = $1 AND status = 'free'`, [g.id]);
    const free = num(f[0]?.n);
    return { error: `свободно только ${free} кодов`, free };
  }
  const iss = await tenantQuery(
    `INSERT INTO tenant.marking_issues (cabinet_id, gtin_id, qty, recipient_supplier_id, recipient_text, note, created_by)
     VALUES (${CAB}, $1, $2, $3, $4, $5, $6) RETURNING id`,
    [g.id, Number(v.qty), v.recipient_supplier_id ?? null, v.recipient_text ?? null, v.note ?? null, userId ?? null]);
  const issueId = Number(iss[0].id);
  await tenantQuery(`UPDATE tenant.marking_codes SET status = 'issued', issue_id = $1 WHERE id = ANY($2::bigint[])`,
    [issueId, picked.map((x) => Number(x.id))]);
  return { issueId };
}

async function loadIssue(issueId, { lock = false } = {}) {
  const r = await tenantQuery(
    `SELECT i.id, i.gtin_id, i.qty, i.recipient_supplier_id, i.recipient_text, i.note, i.created_by, i.created_at::text AS created_at,
            i.returned_count, g.gtin, g.article_id, g.size
       FROM tenant.marking_issues i JOIN tenant.marking_gtins g ON g.cabinet_id = i.cabinet_id AND g.id = i.gtin_id
      WHERE i.id = $1${lock ? " FOR UPDATE OF i" : ""}`, [Number(issueId)]);
  const x = r[0];
  return x ? { ...x, id: Number(x.id), gtin_id: Number(x.gtin_id), article_id: Number(x.article_id),
    recipient_supplier_id: idOrNull(x.recipient_supplier_id), created_by: idOrNull(x.created_by) } : null;
}

// Для скачивания: только коды этой выдачи, которые сейчас выданы (списанные и возвращённые не идут).
export async function issueCodesForExport(issueId) {
  const issue = await loadIssue(issueId);
  if (!issue) return null;
  const codes = (await tenantQuery(
    `SELECT code_full AS full, gtin, serial FROM tenant.marking_codes WHERE issue_id = $1 AND status = 'issued' ORDER BY id`,
    [issue.id]));
  return { issue, codes };
}

// Коды выдачи для выбора списания/возврата — без полной строки КМ.
export async function listIssueCodes(issueId) {
  return (await tenantQuery(`SELECT id, serial, status FROM tenant.marking_codes WHERE issue_id = $1 ORDER BY id`, [Number(issueId)]))
    .map((c) => ({ id: Number(c.id), serialTail: serialTail(c.serial), status: c.status }));
}

export async function listIssues() {
  const r = await tenantQuery(
    `SELECT i.id, i.gtin_id, i.qty, i.recipient_supplier_id, i.recipient_text, i.note, i.created_by,
            i.created_at::text AS created_at, i.returned_count, i.returned_at::text AS returned_at,
            g.gtin, g.article_id, g.size,
            (SELECT COUNT(*)::int FROM tenant.marking_codes c WHERE c.issue_id = i.id AND c.status = 'issued') AS issued_now,
            (SELECT COUNT(*)::int FROM tenant.marking_codes c WHERE c.issue_id = i.id AND c.status = 'spoiled') AS spoiled
       FROM tenant.marking_issues i JOIN tenant.marking_gtins g ON g.cabinet_id = i.cabinet_id AND g.id = i.gtin_id
      ORDER BY i.id DESC LIMIT 500`);
  return r.map((x) => ({ ...x, id: Number(x.id), gtin_id: Number(x.gtin_id), article_id: Number(x.article_id),
    recipient_supplier_id: idOrNull(x.recipient_supplier_id), created_by: idOrNull(x.created_by) }));
}

// ── списание и возврат ──────────────────────────────────────────────────────────
const idList = (a) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter((x) => Number.isInteger(x) && x > 0))];

export async function spoilCodes(codeIds, reason, userId) {
  const ids = idList(codeIds);
  const why = String(reason ?? "").trim().slice(0, 300);
  if (!ids.length) return { error: "выберите коды" };
  if (!why) return { error: "укажите причину списания" };
  const r = await tenantQuery(
    `UPDATE tenant.marking_codes SET status = 'spoiled', spoiled_reason = $2, spoiled_at = now(), spoiled_by = $3
      WHERE id = ANY($1::bigint[]) AND status IN ('free', 'issued') RETURNING id`, [ids, why, userId ?? null]);
  return { count: r.length };
}

// Выданные коды выдачи → свободные (вся выдача либо выбранные коды). Только владелец — проверяет роут.
// codeIds: null — вся выдача, иначе непустой список id (разбирает parseReturnCodeIds в роуте).
export async function returnIssue(issueId, codeIds, userId) {
  const ids = codeIds == null ? null : idList(codeIds);
  if (ids && !ids.length) return { error: "выберите коды" };
  const issue = await loadIssue(issueId, { lock: true });
  if (!issue) return { error: "выдача не найдена" };
  const r = await tenantQuery(
    `UPDATE tenant.marking_codes SET status = 'free', issue_id = NULL
      WHERE issue_id = $1 AND status = 'issued'${ids ? " AND id = ANY($2::bigint[])" : ""} RETURNING id`,
    ids ? [issue.id, ids] : [issue.id]);
  if (r.length) {
    await tenantQuery(
      `UPDATE tenant.marking_issues SET returned_count = returned_count + $2, returned_at = now(), returned_by = $3 WHERE id = $1`,
      [issue.id, r.length, userId ?? null]);
  }
  return { count: r.length };
}

// ── потребность по размерам ─────────────────────────────────────────────────────
// Map(articleId → Map(normSize → { ff, ordered, plan })). Тот же расчёт, что «План заказов» (aggregateSupply):
// ff = принятое на ФФ − ушедшее на WB/Ozon (≈, по размеру; null — у модели нет карточек), ordered — не принятые
// части живых не-черновых заказов, plan — партии производственного плана.
export async function loadMarkingNeed(directory, today = todayMsk()) {
  const { rows } = buildItems(await loadAllBundles(), { today, directory });
  const { per } = aggregateSupply(rows, planEntries(await loadPlanItems(), directory));
  const out = new Map();
  for (const a of directory) {
    const p = per.get(a.id);
    if (!p) continue;
    const wbIds = [...new Set(a.links.filter((l) => l.nm_id != null).map((l) => l.nm_id))];
    const ozIds = [...new Set(a.links.filter((l) => l.product_id != null).map((l) => l.product_id))];
    const hasCards = wbIds.length + ozIds.length > 0;
    const toMp = hasCards && p.ffStart ? await loadToMpBySize(wbIds, ozIds, p.ffStart) : new Map();
    const sizes = new Set([...p.arrivedBy.keys(), ...p.orderedBy.keys(), ...p.plannedBy.keys()]);
    const m = new Map();
    for (const s of sizes) {
      m.set(s, {
        ff: hasCards ? Math.max(0, (p.arrivedBy.get(s) || 0) - (toMp.get(s) || 0)) : null,
        ordered: p.orderedBy.get(s) || 0,
        plan: p.plannedBy.get(s) || 0,
      });
    }
    out.set(a.id, m);
  }
  return out;
}

