// lib/fileExchange.js — обмен файлами «владелец сервиса ↔ Claude» (01.12.2026): одна папка на сервере
// (SAAS_EXCHANGE_DIR, по умолчанию /opt/agentsDB/exchange), страница /files только для SAAS_OPS_USER_IDS.
// Плоская папка: только обычные файлы прямо в ней — без подпапок, ссылок и скрытых файлов.
import { readdirSync, lstatSync, writeFileSync, renameSync, unlinkSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";

export const EXCHANGE_DIR_DEFAULT = "/opt/agentsDB/exchange";
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const NAME_MAX = 150;

export const exchangeDir = () => process.env.SAAS_EXCHANGE_DIR || EXCHANGE_DIR_DEFAULT;

export function isOpsUser(userId, list = process.env.SAAS_OPS_USER_IDS || "") {
  if (userId == null) return false;
  return String(list).split(",").map((s) => s.trim()).filter(Boolean).includes(String(userId));
}

// Имя файла из того, что прислал браузер: последний сегмент пути, без управляющих символов и точек в начале.
export function safeFileName(raw) {
  if (raw == null) return null;
  let s = String(raw).split(/[\\/]/).pop() || "";
  s = s.replace(/[\u0000-\u001f\u007f]/g, "").replace(/^[.\s]+/, "").trim();
  if (!s || s === "." || s === "..") return null;
  if (s.length > NAME_MAX) {
    const dot = s.lastIndexOf(".");
    const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : "";
    s = s.slice(0, NAME_MAX - ext.length) + ext;
  }
  return s;
}

export function uniqueName(name, existing) {
  if (!existing.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 2; ; i++) {
    const n = `${base} (${i})${ext}`;
    if (!existing.has(n)) return n;
  }
}

const visible = (name) => !name.startsWith(".");

// Полный путь к файлу папки обмена — только если имя ровно имя обычного видимого файла в ней, иначе null.
export function resolveInDir(dir, name) {
  if (typeof name !== "string" || !name || name !== basename(name) || !visible(name)) return null;
  const p = join(dir, name);
  try {
    return lstatSync(p).isFile() ? p : null;
  } catch (e) {
    if (e.code !== "ENOENT") console.error("fileExchange resolve", name, e.message);
    return null;
  }
}

export function listFiles(dir) {
  mkdirSync(dir, { recursive: true });
  const out = [];
  for (const name of readdirSync(dir)) {
    if (!visible(name)) continue;
    const st = lstatSync(join(dir, name));
    if (!st.isFile()) continue;
    out.push({ name, size: st.size, mtime: st.mtime.toISOString() });
  }
  return out.sort((a, b) => b.mtime.localeCompare(a.mtime) || a.name.localeCompare(b.name, "ru"));
}

// Сохраняет под безопасным уникальным именем (через временный файл). Возвращает имя или null.
export function saveFile(dir, rawName, buf) {
  const name = safeFileName(rawName);
  if (!name) return null;
  mkdirSync(dir, { recursive: true });
  const final = uniqueName(name, new Set(readdirSync(dir)));
  const tmp = join(dir, `.upload-${process.pid}-${Date.now()}`);
  writeFileSync(tmp, buf, { mode: 0o640 });
  renameSync(tmp, join(dir, final));
  return final;
}

export function removeFile(dir, name) {
  const p = resolveInDir(dir, name);
  if (!p) return false;
  unlinkSync(p);
  return true;
}

// Content-Disposition с русским именем (RFC 5987) — всегда attachment, браузер ничего не открывает сам.
export function attachmentHeader(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
