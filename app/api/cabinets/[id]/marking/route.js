// /api/cabinets/[id]/marking — коды маркировки «Честный знак» (01.12.2026, миграция 093).
// Спека docs/superpowers/specs/2026-12-01-chestny-znak-codes-design.md. Строгость учёта — в БД (lib/markingData.js).
//   GET                         → { rows, issues, models, suppliers, members, role } — без полных строк КМ
//   GET ?candidates=1           → GTIN из карточек WB/Ozon, ещё не заведённые
//   GET ?uploads=<gtinId>       → история загрузок GTIN
//   GET ?issue=<id>&format=txt|csv|pdf[&label=58x40][&part=N] → файл выдачи (только выданные сейчас коды); наблюдатель — 403;
//       PDF — частями по PDF_PART_SIZE этикеток (генерация синхронная), part с 1
//   POST multipart action=upload, gtin_id, file (.txt/.csv ≤ 20 МБ) → итог загрузки
//   POST JSON action: gtin_add | gtin_update | gtin_delete | issue | spoil | return_issue (только owner) | issue_codes
// Поставщик-получатель не-владельцу — условным именем (loadPrivacy). Справочник наружу — только id/код/название.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { tenantQuery } from "@/lib/db.js";
import { loadDirectory } from "@/lib/purchaseItemsData.js";
import { loadPrivacy, loadSuppliers } from "@/lib/suppliersData.js";
import { buildMarkingRows, splitCodeLines, validateIssueInput, parseReturnCodeIds } from "@/lib/marking.js";
import {
  loadGtins, gtinCandidates, addGtin, updateGtin, deleteGtin, codeCounts, uploadCodes, listUploads,
  issueCodes, issueCodesForExport, listIssueCodes, listIssues, spoilCodes, returnIssue, loadMarkingNeed,
} from "@/lib/markingData.js";
import { codesTxt, codesCsv, labelsPdf, LABEL_SIZES, LABEL_DEFAULT } from "@/lib/markingExport.js";
import { PDF_PART_SIZE, pdfParts } from "@/lib/markingLabels.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400, extra = {}) => NextResponse.json({ error, ...extra }, { status });
const ok = (extra = {}) => NextResponse.json({ ok: true, ...extra });
const posId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const MAX_FILE = 20 * 1024 * 1024;
const MAX_LINES = 200000;
const REJECTED_SHOWN = 200;

async function loadMembers(cabinetId) {
  const r = await tenantQuery(
    `SELECT u.user_id, COALESCE(NULLIF(btrim(u.name), ''), u.email) AS name
       FROM auth.memberships m JOIN auth.users u ON u.user_id = m.user_id WHERE m.cabinet_id = $1`, [cabinetId]);
  return Object.fromEntries(r.map((u) => [Number(u.user_id), u.name]));
}

const modelOf = (directory, id) => directory.find((a) => a.id === Number(id)) || null;

export const GET = withCabinet(async (req, { cabinet }) => {
  const url = new URL(req.url);
  const role = cabinet.role;
  const directory = await loadDirectory();

  if (url.searchParams.get("candidates") === "1") return ok({ candidates: await gtinCandidates(directory) });

  const upl = url.searchParams.get("uploads");
  if (upl != null) {
    const id = posId(upl);
    if (!id) return bad("uploads: нужен id GTIN");
    return ok({ uploads: await listUploads(id) });
  }

  const issueParam = url.searchParams.get("issue");
  if (issueParam != null) {
    if (role === "viewer") return bad("скачивать коды может владелец или менеджер", 403);
    const id = posId(issueParam);
    const format = url.searchParams.get("format");
    if (!id || !["txt", "csv", "pdf"].includes(format)) return bad("нужны issue и format=txt|csv|pdf");
    const data = await issueCodesForExport(id);
    if (!data) return bad("выдача не найдена", 404);
    const a = modelOf(directory, data.issue.article_id);
    const model = a ? a.code : "";
    const size = data.issue.size;
    const name = `marking-${data.issue.gtin}-${id}.${format}`;
    const headers = { "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" };
    if (format === "txt") return new NextResponse(codesTxt(data.codes), { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
    if (format === "csv") return new NextResponse(codesCsv(data.codes, { model, size }), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } });
    const label = LABEL_SIZES[url.searchParams.get("label")] ? url.searchParams.get("label") : LABEL_DEFAULT;
    const part = posId(url.searchParams.get("part") ?? 1);
    const parts = pdfParts(data.codes.length);
    if (!part || part > Math.max(parts, 1)) return bad(`нет такой части PDF (всего частей: ${parts})`);
    const slice = data.codes.slice((part - 1) * PDF_PART_SIZE, part * PDF_PART_SIZE);
    if (parts > 1) headers["Content-Disposition"] = `attachment; filename="marking-${data.issue.gtin}-${id}-part${part}of${parts}.pdf"`;
    const pdf = await labelsPdf(slice, { model, modelName: a?.name || "", size, labelSize: label, startNo: (part - 1) * PDF_PART_SIZE + 1 });
    return new NextResponse(Buffer.from(pdf), { headers: { ...headers, "Content-Type": "application/pdf" } });
  }

  const ctx = await loadPrivacy(role, { directory });
  const suppliersRaw = await loadSuppliers();
  const supName = new Map(suppliersRaw.map((s) => [Number(s.id), ctx.supplier(s.name)]));
  const need = await loadMarkingNeed(directory);
  const rows = buildMarkingRows({ directory, gtins: await loadGtins(), counts: await codeCounts(), need });
  const members = await loadMembers(cabinet.cabinet_id);
  const issues = (await listIssues()).map((i) => {
    const a = modelOf(directory, i.article_id);
    return {
      id: i.id, gtin_id: i.gtin_id, gtin: i.gtin, size: i.size, articleId: i.article_id, model: a ? a.code : `#${i.article_id}`,
      modelName: a?.name || null, qty: i.qty, issuedNow: i.issued_now, spoiled: i.spoiled, returned: i.returned_count,
      recipient: i.recipient_supplier_id != null ? (supName.get(i.recipient_supplier_id) || "поставщик удалён") : i.recipient_text,
      recipientIsSupplier: i.recipient_supplier_id != null, note: i.note, createdAt: i.created_at,
      createdBy: members[i.created_by] || null,
    };
  });
  return ok({
    rows, issues, role,
    models: directory.map((a) => ({ id: a.id, code: a.code, name: a.name })),
    suppliers: suppliersRaw.map((s) => ({ id: Number(s.id), name: supName.get(Number(s.id)) })),
  });
});

export const POST = withCabinet(async (req, { cabinet, session }) => {
  const userId = session?.user_id ?? null;
  const ctype = req.headers.get("content-type") || "";

  if (ctype.startsWith("multipart/form-data")) {
    let form;
    try { form = await req.formData(); } catch (e) { console.error("marking formData", e); return bad("ожидается multipart/form-data"); }
    if (form.get("action") !== "upload") return bad("unknown action");
    const gtinId = posId(form.get("gtin_id"));
    const file = form.get("file");
    if (!gtinId) return bad("выберите GTIN");
    if (!file || typeof file.arrayBuffer !== "function") return bad("нет файла");
    if (!/\.(txt|csv)$/i.test(String(file.name || ""))) return bad("выгрузите CSV/TXT из СУЗ (PDF пока не принимается)");
    if (file.size > MAX_FILE) return bad("файл больше 20 МБ — разбейте на части");
    const text = Buffer.from(await file.arrayBuffer()).toString("utf8");
    const lines = splitCodeLines(text);
    if (!lines.length) return bad("в файле нет кодов");
    if (lines.length > MAX_LINES) return bad(`слишком много строк (${lines.length}), до ${MAX_LINES} за раз`);
    const r = await uploadCodes(gtinId, file.name, lines, userId);
    if (r.error) return bad(r.error);
    return ok({ uploadId: r.uploadId, counts: r.counts, rejected: r.rejected.slice(0, REJECTED_SHOWN) });
  }

  let b;
  try { b = await req.json(); } catch (e) { console.error("marking json", e); return bad("bad json"); }
  const done = (r, extra) => (r?.error ? bad(r.error, 400, r.free != null ? { free: r.free } : {}) : ok(extra ? extra(r) : {}));
  switch (b?.action) {
    case "gtin_add":
      return done(await addGtin(b, userId), (r) => ({ id: r.id }));
    case "gtin_update": {
      const id = posId(b.id);
      if (!id) return bad("id required");
      return done(await updateGtin(id, b));
    }
    case "gtin_delete": {
      const id = posId(b.id);
      if (!id) return bad("id required");
      return done(await deleteGtin(id));
    }
    case "issue": {
      const gtinId = posId(b.gtin_id);
      if (!gtinId) return bad("выберите GTIN");
      const v = validateIssueInput(b);
      if (v.error) return bad(v.error);
      return done(await issueCodes(gtinId, { qty: v.qty, recipient_supplier_id: v.recipient_supplier,
        recipient_text: v.recipient_supplier ? null : v.recipient_text, note: v.note }, userId), (r) => ({ issueId: r.issueId }));
    }
    case "spoil":
      return done(await spoilCodes(b.code_ids, b.reason, userId), (r) => ({ count: r.count }));
    case "return_issue": {
      if (cabinet.role !== "owner") return bad("вернуть коды в свободные может только владелец", 403);
      const id = posId(b.issue_id);
      if (!id) return bad("issue_id required");
      const sel = parseReturnCodeIds(b.code_ids);
      if (sel.error) return bad(sel.error);
      return done(await returnIssue(id, sel.ids, userId), (r) => ({ count: r.count }));
    }
    case "issue_codes": {
      const id = posId(b.issue_id);
      if (!id) return bad("issue_id required");
      return ok({ codes: await listIssueCodes(id) });
    }
    default:
      return bad("unknown action");
  }
}, { requireRole: "manager" });
