"use client";
// Блок «Сводка в Telegram» в настройках (29.12.2026): токен → группа → пробная отправка → ежедневно утром и в 17:00. Только owner.
import { useEffect, useState } from "react";
import { C } from "@/lib/palette.js";

const input = { padding: "8px 12px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surfaceAlt, color: C.ink, fontSize: 14, fontFamily: "inherit" };
const btn = { padding: "9px 18px", borderRadius: 8, background: C.accent, color: "var(--accentInk)", border: "none", cursor: "pointer", fontWeight: 600, fontFamily: "inherit", fontSize: 13 };
const ghost = { ...btn, background: "transparent", color: C.ink, border: `1px solid ${C.line}` };
const step = { marginTop: 16, paddingTop: 14, borderTop: `1px solid ${C.line}` };
const h3 = { fontSize: 13, fontWeight: 700, margin: "0 0 6px" };
const p = { color: C.muted, fontSize: 12, margin: "0 0 10px" };

export default function TelegramSettings({ cabinetId, style }) {
  const [st, setSt] = useState(null);
  const [token, setToken] = useState("");
  const [groups, setGroups] = useState(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState(null);
  const url = `/api/cabinets/${cabinetId}/telegram`;

  useEffect(() => {
    fetch(url).then(async (r) => {
      if (r.ok) setSt(await r.json());
      else if (r.status !== 403) setSt({ failed: true }); // 403 — не владелец, блока нет
    }).catch((e) => { console.error("telegram:", e); setSt({ failed: true }); });
  }, [url]);
  const card = { background: C.surface, border: `1px solid ${C.line}`, borderRadius: 12, padding: 20, marginBottom: 20, ...style };
  if (!st) return null;
  if (st.failed) return <div style={{ ...card, color: C.neg, fontSize: 13 }}>Сводка в Telegram: не удалось загрузить настройки, обновите страницу</div>;

  const act = async (action, extra = {}, okText = "✅ Сохранено") => {
    setBusy(action); setMsg(null);
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg(`❌ ${d.error || "Ошибка"}`); return; }
      setSt(d);
      if (action === "save_token" || action === "remove") { setToken(""); setGroups(null); }
      if (action === "set_chat") { setGroups(null); setLink(""); }
      if (action === "find_groups") { setGroups(d.groups); if (!d.groups.length) setMsg("⚠️ Группа не найдена. Удалите бота из группы, добавьте снова и нажмите «Найти»"); return; }
      setMsg(okText);
    } catch { setMsg("❌ Сетевая ошибка"); } finally { setBusy(""); }
  };

  return (
    <div style={card}>
      <h2 style={{ fontSize: 15, fontWeight: 700, margin: "0 0 6px" }}>Сводка в Telegram</h2>
      <p style={p}>Утром с 07:00 до 08:00 (МСК), как только готовы данные: факт за вчера, прогноз по вчерашним заказам и текущий месяц. В 17:00 — прогноз по сегодняшним заказам. Прибыль увидят все участники группы.</p>

      <h3 style={h3}>1. Бот {st.has_token && <span style={{ color: C.pos, fontWeight: 400 }}>✓ @{st.bot}</span>}</h3>
      <p style={p}>В Telegram откройте @BotFather, отправьте /newbot и вставьте сюда полученный токен. Он хранится зашифрованным.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input type="password" autoComplete="new-password" aria-label="Токен бота" value={token} onChange={(e) => setToken(e.target.value)}
          placeholder={st.has_token ? "•••••••• (введите новый для замены)" : "Токен бота"} style={{ ...input, flex: "1 1 260px" }} />
        <button style={btn} disabled={!!busy || !token.trim()} onClick={() => act("save_token", { token }, "✅ Токен проверен и сохранён")}>{busy === "save_token" ? "Проверяю…" : "Сохранить токен"}</button>
        {st.has_token && <button style={ghost} disabled={!!busy} onClick={() => confirm("Удалить бота? Сводка перестанет приходить.") && act("remove", {}, "✅ Удалено")}>Удалить</button>}
      </div>

      {st.has_token && <div style={step}>
        <h3 style={h3}>2. Куда отправлять {st.chat_id && <span style={{ color: C.pos, fontWeight: 400 }}>✓ {st.chat_title}{st.thread_title ? ` → ${st.thread_title}` : ""}</span>}</h3>
        <p style={p}>Добавьте @{st.bot} в группу. Если в группе есть разделы, напишите в нужном разделе <b>/start@{st.bot}</b>, затем нажмите «Найти».</p>
        {st.chat_id && st.is_forum && !st.thread_id && <p style={{ ...p, color: C.warn }}>Раздел не выбран: сводка придёт в общий раздел группы.</p>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={st.chat_id ? ghost : btn} disabled={!!busy} onClick={() => act("find_groups")}>{busy === "find_groups" ? "Ищу…" : st.chat_id ? "Найти другой раздел" : "Найти"}</button>
          {(groups || []).flatMap((g) => [...g.topics.map((t) => ({ g, t })), { g, t: null }]).map(({ g, t }) => (
            <button key={`${g.id}/${t?.id || 0}`} style={t ? btn : ghost} disabled={!!busy}
              onClick={() => act("set_chat", { chat_id: g.id, thread_id: t?.id, thread_title: t?.title }, "✅ Выбрано")}>{g.title}{t ? ` → ${t.title}` : " (без раздела)"}</button>))}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          <input aria-label="Ссылка на раздел" value={link} onChange={(e) => setLink(e.target.value)} placeholder="или ссылка на раздел: https://t.me/c/…" style={{ ...input, flex: "1 1 260px" }} />
          <button style={ghost} disabled={!!busy || !link.trim()} onClick={() => act("set_chat", { link }, "✅ Раздел выбран")}>Выбрать по ссылке</button>
        </div>
      </div>}

      {st.has_token && st.chat_id && <div style={step}>
        <h3 style={h3}>3. Отправка</h3>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, cursor: "pointer", marginBottom: 12 }}>
          <input type="checkbox" checked={st.enabled} disabled={!!busy} onChange={(e) => act("set_enabled", { enabled: e.target.checked }, e.target.checked ? "✅ Включено" : "✅ Выключено")} />
          Отправлять каждый день: утром отчёт, в 17:00 прогноз
        </label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
          {[["morning", "Отправить утренний отчёт", "отчёт за вчера"], ["evening", "Отправить прогноз на сегодня", "прогноз на сегодня"]].map(([kind, label, what]) => (
            <button key={kind} style={ghost} disabled={!!busy} onClick={() => confirm(`Отправить ${what} в «${st.chat_title}${st.thread_title ? ` → ${st.thread_title}` : ""}» прямо сейчас?`) && act("send_now", { kind }, "✅ Отправлено, проверьте группу")}>{busy === "send_now" ? "Отправляю…" : label}</button>))}
        </div>
        {st.last_sent_at && <span style={{ fontSize: 12, color: C.muted }}>Последняя: {new Date(st.last_sent_at).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "short" })}</span>}
      </div>}

      {msg && <div role="status" style={{ marginTop: 12, fontSize: 13, color: msg.startsWith("✅") ? C.pos : msg.startsWith("⚠️") ? C.warn : C.neg }}>{msg}</div>}
    </div>
  );
}
