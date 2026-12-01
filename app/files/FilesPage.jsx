"use client";
// «Обмен файлами» (01.12.2026): одна папка на сервере между владельцем сервиса и Claude — вместо FileZilla и ссылок
// на диск. Видна только SAAS_OPS_USER_IDS. Вы загружаете — Claude видит файл в папке сервера; Claude кладёт
// результат — он появляется здесь. API — /api/files, правила — lib/fileExchange.js.
import { useCallback, useEffect, useRef, useState } from "react";
import { C, soft } from "@/lib/palette.js";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const btn = { padding: "6px 12px", borderRadius: 8, border: `1px solid ${C.line}`, background: "transparent", color: C.ink, fontSize: 13, cursor: "pointer" };
const th = { padding: "8px", textAlign: "left", fontWeight: 600, fontSize: 12, color: C.muted, borderBottom: `1px solid ${C.line}` };
const td = { padding: "8px", borderBottom: `1px solid ${soft("line", 50)}`, fontSize: 13 };

function fmtSize(n) {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} КБ`;
  return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}
const fmtDt = (s) => new Date(s).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });

export default function FilesPage() {
  const [files, setFiles] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [note, setNote] = useState("");
  const input = useRef(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/files", { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (r.status === 403) throw new Error("Эта страница только для владельца сервиса.");
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setFiles(j.files); setErr("");
    } catch (e) {
      console.error("files load", e);
      setErr(String(e.message || e));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function upload(list) {
    if (!list?.length) return;
    setBusy(true); setNote("");
    try {
      const fd = new FormData();
      for (const f of list) fd.append("file", f);
      const r = await fetch("/api/files", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setNote(`Загружено: ${j.saved.join(", ")}`);
      await load();
    } catch (e) {
      console.error("files upload", e);
      alert(`Не загрузилось: ${e.message || e}`);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove(name) {
    if (!confirm(`Удалить «${name}» с сервера?`)) return;
    const r = await fetch(`/api/files?name=${encodeURIComponent(name)}`, { method: "DELETE" });
    if (!r.ok) alert("Не удалилось");
    await load();
  }

  return (
    <div style={{ padding: 24, fontFamily: FONT, color: C.ink, maxWidth: 980, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 6 }}>
        <a href="/cabinets" style={{ color: C.muted, textDecoration: "none", fontSize: 13 }}>← Кабинеты</a>
        <h1 style={{ fontSize: 20, margin: 0 }}>Обмен файлами</h1>
      </div>
      <div style={{ color: C.muted, fontSize: 13, marginBottom: 16 }}>
        Папка на сервере между вами и Claude. Загрузите файл — и скажите Claude его имя; результаты работы Claude появляются здесь.
      </div>

      {err ? <div style={{ color: C.neg }}>{err}</div> : (
        <>
          <div
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); upload([...e.dataTransfer.files]); }}
            onClick={() => !busy && input.current?.click()}
            style={{ border: `2px dashed ${drag ? C.accent : C.line}`, background: drag ? soft("accent", 10) : "transparent",
              borderRadius: 12, padding: 22, textAlign: "center", cursor: busy ? "wait" : "pointer", marginBottom: 8 }}>
            {busy ? "Загружаю…" : "Перетащите файлы сюда или нажмите, чтобы выбрать (до 200 МБ)"}
            <input ref={input} type="file" multiple style={{ display: "none" }} onChange={(e) => upload([...e.target.files])} />
          </div>
          {note && <div style={{ color: C.pos, fontSize: 13, marginBottom: 8 }}>{note}</div>}

          {!files ? <div style={{ color: C.muted }}>Загрузка…</div> : files.length === 0 ? (
            <div style={{ color: C.muted, padding: 12 }}>Файлов пока нет.</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr><th style={th}>Файл</th><th style={{ ...th, textAlign: "right" }}>Размер</th><th style={th}>Изменён</th><th style={th} /></tr></thead>
              <tbody>{files.map((f) => (
                <tr key={f.name}>
                  <td style={{ ...td, wordBreak: "break-all" }}>{f.name}</td>
                  <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>{fmtSize(f.size)}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtDt(f.mtime)}</td>
                  <td style={{ ...td, whiteSpace: "nowrap", textAlign: "right" }}>
                    <a style={{ ...btn, textDecoration: "none", marginRight: 6 }} href={`/api/files?name=${encodeURIComponent(f.name)}`}>Скачать</a>
                    <button style={btn} onClick={() => remove(f.name)}>Удалить</button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
