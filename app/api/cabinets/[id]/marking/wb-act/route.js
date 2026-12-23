// /api/cabinets/[id]/marking/wb-act — «Акт приёмки товара» WB (xlsx) → CSV кодов для УПД в ЛК «Честного знака» (23.12.2026).
//   POST multipart file=<xlsx ≤ 10 МБ> → { ok, actNo, actDate, count, total, groups, warnings, fileName, csv, csvPerGtin }
// В БД ничего не пишет и не читает. Коды — только owner/manager (наблюдатель кодов не скачивает, правило /marking).
// Ядро lib/wbActCsv.js, спека docs/superpowers/specs/2026-12-23-wb-act-to-cz-csv-design.md
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { parseAct, buildAct, actCsv, actFileName, readActRows } from "@/lib/wbActCsv.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILE = 10 * 1024 * 1024;
const bad = (error, status = 400) => NextResponse.json({ error }, { status });

export const POST = withCabinet(async (req) => {
  let form;
  try { form = await req.formData(); } catch (e) { console.error("wb-act formData", e); return bad("ожидается файл акта (multipart/form-data)"); }
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function") return bad("нет файла");
  if (!/\.xlsx$/i.test(String(file.name || ""))) return bad("нужен акт приёмки WB в формате .xlsx");
  if (file.size > MAX_FILE) return bad("файл больше 10 МБ");
  let rows;
  try { rows = await readActRows(Buffer.from(await file.arrayBuffer())); }
  catch (e) { console.error("wb-act read", e); return bad("не удалось прочитать xlsx"); }
  const parsed = parseAct(rows);
  if (parsed.error) return bad(parsed.error);
  const act = buildAct(parsed);
  if (!act.codes.length) return bad(`в акте нет кодов маркировки${act.warnings.length ? `: ${act.warnings.join("; ")}` : ""}`);
  return NextResponse.json({
    ok: true, actNo: parsed.actNo, actDate: parsed.actDate, total: parsed.total, count: act.codes.length,
    groups: act.groups, warnings: act.warnings, fileName: actFileName(parsed.actNo),
    csv: actCsv(act.codes), csvPerGtin: actCsv(act.codes, { perGtin: true }),
  });
}, { requireRole: "manager" });
