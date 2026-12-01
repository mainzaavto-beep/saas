// /api/files — обмен файлами «владелец сервиса ↔ Claude» (01.12.2026). Только SAAS_OPS_USER_IDS (как /health):
// сервер общий, владельцы чужих кабинетов эту папку не видят. Правила имён и путей — lib/fileExchange.js.
//   GET               → { files: [{name, size, mtime}] }
//   GET ?name=<имя>   → файл (всегда attachment)
//   POST multipart file[] → { ok, saved: [имя на сервере] }
//   DELETE ?name=<имя> → { ok }
import { NextResponse } from "next/server";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { getSession } from "@/lib/session.js";
import {
  exchangeDir, isOpsUser, listFiles, resolveInDir, saveFile, removeFile, attachmentHeader, MAX_UPLOAD_BYTES,
} from "@/lib/fileExchange.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });

async function guard() {
  const session = await getSession();
  if (!session?.user_id) return bad("unauthorized", 401);
  if (!isOpsUser(session.user_id)) return bad("forbidden", 403);
  return null;
}

export async function GET(req) {
  const deny = await guard();
  if (deny) return deny;
  const dir = exchangeDir();
  const name = new URL(req.url).searchParams.get("name");
  if (name == null) return NextResponse.json({ files: listFiles(dir) });
  const p = resolveInDir(dir, name);
  if (!p) return bad("файл не найден", 404);
  return new NextResponse(Readable.toWeb(createReadStream(p)), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": attachmentHeader(name),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

export async function POST(req) {
  const deny = await guard();
  if (deny) return deny;
  let form;
  try { form = await req.formData(); } catch (e) { console.error("files formData", e); return bad("ожидается multipart/form-data"); }
  const files = form.getAll("file").filter((f) => f && typeof f.arrayBuffer === "function");
  if (!files.length) return bad("нет файлов");
  const tooBig = files.find((f) => f.size > MAX_UPLOAD_BYTES);
  if (tooBig) return bad(`«${tooBig.name}» больше ${MAX_UPLOAD_BYTES / 1024 / 1024} МБ`);
  const saved = [];
  for (const f of files) {
    const name = saveFile(exchangeDir(), f.name, Buffer.from(await f.arrayBuffer()));
    if (!name) return bad(`недопустимое имя файла «${f.name}»`);
    saved.push(name);
  }
  return NextResponse.json({ ok: true, saved });
}

export async function DELETE(req) {
  const deny = await guard();
  if (deny) return deny;
  const name = new URL(req.url).searchParams.get("name");
  if (!removeFile(exchangeDir(), name)) return bad("файл не найден", 404);
  return NextResponse.json({ ok: true });
}
