"use client";
// «Поставщики» (16.11.2026, миграция 084) — только владелец: настоящие имена фабрик, контакты, склад карго и что фабрика
// для нас делает. Сотрудники везде видят условное имя (lib/supplierPrivacy.js). Данные — роут suppliers (owner).
import { useCallback, useEffect, useMemo, useState } from "react";
import { C, soft } from "@/lib/palette.js";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const inp = { padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, fontSize: 13 };
const btn = { ...inp, cursor: "pointer", background: "transparent" };
const td = { padding: "7px 8px", verticalAlign: "top", borderTop: `1px solid ${C.line}` };
const th = { ...td, color: C.muted, fontWeight: 500, textAlign: "left", fontSize: 12, borderTop: "none" };
const FIELDS = [
  ["name", "Настоящее имя", "Фабрика Kailyn"],
  ["alias", "Условное имя (видят сотрудники)", "Поставщик 1"],
  ["contact_person", "Контактное лицо", "Имя"],
  ["phone", "Телефон", "+86 …"],
  ["wechat", "WeChat", "wxid_…"],
  ["cargo_address", "Адрес склада карго", "Город, адрес, получатель"],
  ["note", "Заметка", ""],
];

export default function SuppliersPage({ cabinetId }) {
  const [list, setList] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState(null);
  const [card, setCard] = useState(null);
  const [merge, setMerge] = useState(null); // { from, to }
  const api = `/api/cabinets/${cabinetId}/suppliers`;

  const load = useCallback(async () => {
    try {
      const r = await fetch(api, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setList(j.items); setErr("");
    } catch (e) { console.error("suppliers load", e); setErr(String(e.message || e)); }
  }, [api]);
  const loadCard = useCallback(async (id) => {
    if (!id) { setCard(null); return; }
    try {
      const r = await fetch(`${api}?id=${id}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setCard(j);
    } catch (e) { console.error("supplier card", e); setErr(String(e.message || e)); }
  }, [api]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadCard(openId); }, [openId, loadCard]);

  const items = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (list || []).filter((x) => !s || FIELDS.some(([k]) => String(x[k] || "").toLowerCase().includes(s)));
  }, [list, q]);

  async function post(action, body) {
    setBusy(true);
    try {
      const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...body }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      await load();
      if (openId) await loadCard(openId);
      return j;
    } catch (e) {
      console.error(`suppliers ${action}`, e);
      alert(`Не сохранилось: ${e.message || e}`);
      return null;
    } finally { setBusy(false); }
  }

  async function addNew() {
    const name = prompt("Настоящее имя поставщика (фабрика, магазин)", "");
    if (!name?.trim()) return;
    const j = await post("create", { name });
    if (j?.id) setOpenId(j.id);
  }
  async function doMerge() {
    if (!merge?.from || !merge?.to || merge.from === merge.to) return;
    const a = list.find((x) => x.id === Number(merge.from)), b = list.find((x) => x.id === Number(merge.to));
    if (!confirm(`Перенести всё «${a.name}» (заказы, названия товаров, план, архив) в «${b.name}» и удалить «${a.name}»?`)) return;
    if (await post("merge", { from_id: a.id, to_id: b.id })) { setMerge(null); if (openId === a.id) setOpenId(b.id); }
  }

  const s = card?.supplier;
  return (
    <div style={{ fontFamily: FONT, color: C.ink, padding: "20px 28px" }}>
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>Поставщики</h1>
      <div style={{ color: C.muted, fontSize: 13, marginBottom: 14, maxWidth: 900 }}>
        🔒 Эту страницу видят только владельцы. Сотрудники во всех разделах видят условное имя поставщика, а вместо
        кодов товаров фабрики — ваш внутренний артикул из «Справочника артикулов».
      </div>
      {err && <div style={{ color: C.neg, marginBottom: 10 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск: имя, WeChat, телефон…" style={{ ...inp, width: 260 }} />
        <button style={{ ...btn, borderColor: C.accent, color: C.accent }} disabled={busy} onClick={addNew}>+ Добавить</button>
        <button style={btn} disabled={busy || !(list?.length > 1)} onClick={() => setMerge(merge ? null : { from: "", to: "" })}>Объединить…</button>
      </div>
      {merge && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12, padding: 10,
          borderRadius: 10, background: soft("accent", 8) }}>
          <span>Перенести всё из</span>
          <select style={inp} value={merge.from} onChange={(e) => setMerge({ ...merge, from: e.target.value })}>
            <option value="">—</option>{list.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.alias})</option>)}
          </select>
          <span>в</span>
          <select style={inp} value={merge.to} onChange={(e) => setMerge({ ...merge, to: e.target.value })}>
            <option value="">—</option>{list.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.alias})</option>)}
          </select>
          <button style={btn} disabled={busy || !merge.from || !merge.to || merge.from === merge.to} onClick={doMerge}>Объединить</button>
        </div>
      )}
      <div style={{ display: "flex", gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 13, minWidth: 480, flex: "1 1 480px" }}>
          <thead><tr><th style={th}>Условное</th><th style={th}>Настоящее имя</th><th style={th}>WeChat / телефон</th>
            <th style={{ ...th, textAlign: "right" }}>Заказов</th><th style={th}>Последний</th></tr></thead>
          <tbody>
            {!list && <tr><td style={td} colSpan={5}>Загрузка…</td></tr>}
            {items.map((x) => (
              <tr key={x.id} onClick={() => setOpenId(x.id)} style={{ cursor: "pointer", background: x.id === openId ? soft("accent", 10) : undefined }}>
                <td style={{ ...td, color: C.muted }}>{x.alias}</td>
                <td style={{ ...td, fontWeight: 600 }}>{x.name}</td>
                <td style={td}>{[x.wechat, x.phone].filter(Boolean).join(" · ") || <span style={{ color: C.muted }}>—</span>}</td>
                <td style={{ ...td, textAlign: "right" }}>{x.orders || ""}</td>
                <td style={td}>{x.lastOrderDt || ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {s && (
          <div style={{ flex: "1 1 460px", maxWidth: 640, padding: 16, borderRadius: 12, border: `1px solid ${C.line}`, background: C.surface }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <b style={{ fontSize: 16 }}>{s.name}</b>
              <span style={{ display: "flex", gap: 6 }}>
                <button style={btn} disabled={busy} onClick={async () => {
                  if (confirm(`Удалить «${s.name}»?`) && await post("delete", { id: s.id })) setOpenId(null);
                }}>Удалить</button>
                <button style={btn} onClick={() => setOpenId(null)}>✕</button>
              </span>
            </div>
            {FIELDS.map(([k, label, ph]) => (
              <label key={`${s.id}:${k}:${s[k] ?? ""}`} style={{ display: "block", marginBottom: 8 }}>
                <div style={{ fontSize: 12, color: C.muted, marginBottom: 2 }}>{label}</div>
                {k === "cargo_address" || k === "note"
                  ? <textarea defaultValue={s[k] ?? ""} placeholder={ph} rows={2} disabled={busy} style={{ ...inp, width: "100%", boxSizing: "border-box" }}
                      onBlur={(e) => { if (e.target.value !== String(s[k] ?? "")) post("update", { id: s.id, [k]: e.target.value }); }} />
                  : <input defaultValue={s[k] ?? ""} placeholder={ph} disabled={busy} style={{ ...inp, width: "100%", boxSizing: "border-box" }}
                      onBlur={(e) => { if (e.target.value !== String(s[k] ?? "")) post("update", { id: s.id, [k]: e.target.value }); }} />}
              </label>
            ))}
            <h3 style={{ fontSize: 14, margin: "16px 0 6px" }}>Что делает для нас</h3>
            {card.unmatched > 0 && (
              <div style={{ fontSize: 12, color: C.warn, marginBottom: 6 }}>
                {card.unmatched} товар(ов) без модели — сотрудники видят их как «Товар без модели».
                Привяжите их в <a href={`/cabinets/${cabinetId}/supplier-articles`} style={{ color: C.accent }}>Справочнике артикулов</a>.
              </div>
            )}
            {!card.lines.length && !card.models.length && <div style={{ color: C.muted, fontSize: 13 }}>Пока ничего не заказывали.</div>}
            <table style={{ borderCollapse: "collapse", fontSize: 13, width: "100%" }}>
              <tbody>
                {card.lines.map((g) => (
                  <tr key={g.key}>
                    <td style={td}>{g.model ? <b>{g.model.code}</b> : <span style={{ color: C.warn }}>без модели</span>}
                      <div style={{ color: C.muted, fontSize: 12 }}>{g.label}{g.variants.length ? ` · ${g.variants.join(", ")}` : ""}</div></td>
                    <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>{nf0.format(g.qty)} шт</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{g.lastOrderDt || ""}</td>
                  </tr>
                ))}
                {card.models.filter((m) => !card.lines.some((g) => g.model?.id === m.id)).map((m) => (
                  <tr key={`m${m.id}`}>
                    <td style={td}><b>{m.code}</b><div style={{ color: C.muted, fontSize: 12 }}>{m.aliasCodes.join(", ")}</div></td>
                    <td style={{ ...td, color: C.muted }} colSpan={2}>в справочнике, ещё не заказывали</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {card.orders.length > 0 && <>
              <h3 style={{ fontSize: 14, margin: "16px 0 6px" }}>Заказы</h3>
              {card.orders.map((o) => (
                <div key={o.id} style={{ fontSize: 13, marginBottom: 4 }}>
                  <a href={`/cabinets/${cabinetId}/fin-purchases/${o.id}`} style={{ color: C.accent }}>{o.order_no ? `№${o.order_no}` : `Заказ #${o.id}`}</a>
                  <span style={{ color: C.muted }}> · {o.order_dt || ""} · {nf0.format(o.qty)} шт · {nf0.format(o.totalRub)} ₽</span>
                </div>
              ))}
            </>}
          </div>
        )}
      </div>
    </div>
  );
}
