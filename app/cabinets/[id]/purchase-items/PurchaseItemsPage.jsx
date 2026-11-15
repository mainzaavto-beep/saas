"use client";
// «Товары в закупке» (15.11.2026): позиции всех заказов одним списком — товар → размеры → позиции заказов,
// статус каждой части, ориентировочные даты и сетка недель «когда приедет». Расчёт — lib/purchaseItems.js,
// данные — GET purchase-items; этап и даты позиции пишет прежний роут purchase-orders (line_update).
import { useCallback, useEffect, useMemo, useState } from "react";
import { C, soft } from "@/lib/palette.js";
import {
  groupRows, gridCells, isDoneStatus, autoStage, LINE_STAGES,
  ITEM_STATUSES, ITEM_STATUS_LABELS, ITEM_STATUS_TONE, PROD_DAYS_DEFAULT, DELIVERY_DAYS_DEFAULT,
} from "@/lib/purchaseItems.js";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "—");
const inp = { padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, fontSize: 13 };
const td = { padding: "6px 8px" };

const Chip = ({ status, qty, title }) => (
  <span title={title} style={{ display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 12, marginRight: 4, whiteSpace: "nowrap",
    background: soft(ITEM_STATUS_TONE[status] || "muted", 20) }}>
    {ITEM_STATUS_LABELS[status] || status}{qty != null && <b> · {nf0.format(qty)}</b>}
  </span>
);
const linkText = (k) => (k.platform === "wb" ? `WB ${k.nm_id}` : `Ozon ${k.article || k.product_id}`) + (k.variant ? ` · ${k.variant}` : "");

export default function PurchaseItemsPage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("list");
  const [f, setF] = useState({ q: "", supplier: "", status: "", done: false });
  const [closed, setClosed] = useState(() => new Set()); // свёрнутые товары

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/purchase-items`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setData(j); setErr("");
    } catch (e) {
      console.error("purchase-items load", e);
      setErr(String(e.message || e));
    }
  }, [cabinetId]);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    return (data?.rows || []).filter((r) => {
      if (!f.done && !r.parts.some((p) => !isDoneStatus(p.status))) return false;
      if (f.supplier && r.supplier !== f.supplier) return false;
      if (f.status && !r.parts.some((p) => p.status === f.status)) return false;
      if (!q) return true;
      const hay = [r.groupLabel, r.label, r.variant, r.supplier, r.orderNo, r.article, r.nm_id, r.product_id,
        r.supplierArticle?.code, r.supplierArticle?.name,
        ...(r.supplierArticle?.links || []).flatMap((k) => [k.nm_id, k.product_id, k.article])];
      return hay.some((v) => v != null && String(v).toLowerCase().includes(q));
    });
  }, [data, f]);
  const groups = useMemo(() => groupRows(rows), [rows]);
  const total = useMemo(() => {
    const parts = rows.flatMap((r) => r.parts);
    const open = parts.filter((p) => !isDoneStatus(p.status));
    const byStatus = {};
    for (const p of parts) byStatus[p.status] = (byStatus[p.status] || 0) + p.qty;
    return { open: open.reduce((s, p) => s + p.qty, 0), late: open.filter((p) => p.late).reduce((s, p) => s + p.qty, 0),
      next: open.map((p) => p.date).filter(Boolean).sort()[0] || null, byStatus, cells: gridCells(rows) };
  }, [rows]);

  const canEdit = !!data && data.role !== "viewer";

  async function update(r, body) {
    setBusy(true);
    try {
      const res = await fetch(`/api/cabinets/${cabinetId}/purchase-orders`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "line_update", order_id: r.orderId, id: r.lineId, ...body }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      await load();
    } catch (e) {
      console.error("purchase-items update", e);
      alert(`Не сохранилось: ${e.message || e}`);
      await load();
    } finally { setBusy(false); }
  }

  const dateCell = (r, k, value, isDefault) => (
    <input key={`${r.lineId}:${k}:${value ?? ""}`} type="date" defaultValue={value ?? ""} disabled={!canEdit || busy}
      title={isDefault ? "расчётная дата — поставьте свою, если знаете точнее" : "своя дата — сотрите, чтобы вернуть расчётную"}
      style={{ ...inp, padding: "4px 6px", width: 128, color: isDefault ? C.muted : C.ink }}
      onBlur={(e) => {
        const v = e.target.value || null;
        const own = isDefault ? null : value ?? null;
        if (v === own) { if (!v) e.target.value = value ?? ""; return; } // не меняли (стёрли расчётную — вернули)
        if (isDefault && v === (value ?? null)) return;                   // расчётную в БД не пишем
        update(r, { [k]: v });
      }} />
  );
  const toggle = (key) => setClosed((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const tab = (key, label) => (
    <button onClick={() => setMode(key)} style={{ ...inp, cursor: "pointer", border: `1px solid ${mode === key ? C.accent : C.line}`,
      background: mode === key ? soft("accent", 15) : "transparent" }}>{label}</button>
  );
  const orderLink = (r) => (
    <a href={`/cabinets/${cabinetId}/fin-purchases/${r.orderId}`} style={{ color: C.accent, textDecoration: "none" }}>
      {r.supplier || "Заказ"}{r.orderNo ? ` · ${r.orderNo}` : ""}
    </a>
  );

  const weeks = data?.weeks || [];
  const weekTh = (w) => ({ ...td, textAlign: "center", whiteSpace: "nowrap", minWidth: 74, fontWeight: 500,
    color: w.key === "late" ? C.neg : w.current ? C.ink : C.muted, background: w.current ? soft("accent", 14) : "transparent" });
  const gridCell = (cells, w) => {
    const c = cells[w.key];
    return (
      <td key={w.key} style={{ ...td, textAlign: "center", background: w.current ? soft("accent", 7) : "transparent" }}>
        {c && <span title={ITEM_STATUS_LABELS[c.status]} style={{ display: "inline-block", minWidth: 38, padding: "2px 6px", borderRadius: 6, fontSize: 12,
          background: soft(w.key === "late" ? "neg" : ITEM_STATUS_TONE[c.status] || "muted", 24) }}>{nf0.format(c.qty)}</span>}
      </td>
    );
  };
  const sticky = { position: "sticky", left: 0, background: C.surface, zIndex: 1 };

  return (
    <div style={{ fontFamily: FONT, color: C.ink, padding: "20px 28px" }}>
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>Товары в закупке</h1>
      <div style={{ color: C.muted, fontSize: 13, marginBottom: 14 }}>
        Все заказанные позиции по товарам и размерам. Даты без своей отметки — расчётные: производство {PROD_DAYS_DEFAULT} дн от даты заказа,
        доставка ещё {DELIVERY_DAYS_DEFAULT} дн. Позиции объединяются в товар по названию или по «Справочнику артикулов».
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        {tab("list", "Список")}{tab("grid", "Сетка по датам")}
        <input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Товар, размер, артикул, поставщик" style={{ ...inp, minWidth: 240 }} />
        <select value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} style={inp}>
          <option value="">Все поставщики</option>
          {(data?.suppliers || []).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} style={inp}>
          <option value="">Все статусы</option>
          {ITEM_STATUSES.map((s) => <option key={s} value={s}>{ITEM_STATUS_LABELS[s]}</option>)}
        </select>
        <label style={{ fontSize: 13 }}><input type="checkbox" checked={f.done} onChange={(e) => setF({ ...f, done: e.target.checked })} /> показывать приехавшее</label>
        <a href={`/cabinets/${cabinetId}/supplier-articles`} style={{ marginLeft: "auto", color: C.accent, fontSize: 13, textDecoration: "none" }}>🔗 Справочник артикулов</a>
      </div>

      {err && <div style={{ color: C.neg, marginBottom: 12 }}>Ошибка: {err}</div>}
      {!data && !err && <div style={{ color: C.muted }}>Загрузка…</div>}

      {data && (
        <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap", marginBottom: 12, fontSize: 13 }}>
          <span>Едет и в работе: <b>{nf0.format(total.open)} шт</b></span>
          <span style={{ color: total.late ? C.neg : C.muted }}>Просрочено: <b>{nf0.format(total.late)} шт</b></span>
          <span>Ближайшая дата: <b>{ddmm(total.next)}</b></span>
          <span>{ITEM_STATUSES.filter((s) => total.byStatus[s]).map((s) => <Chip key={s} status={s} qty={total.byStatus[s]} />)}</span>
        </div>
      )}
      {data && !groups.length && <div style={{ color: C.muted }}>Позиций нет{data.rows.length ? " — попробуйте изменить фильтры" : ": добавьте позиции в заказ в разделе «Закупки»"}.</div>}

      {groups.length > 0 && mode === "list" && (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr style={{ color: C.muted, textAlign: "left", borderBottom: `1px solid ${C.line}` }}>
            <th style={td}>Товар / размер</th><th style={{ ...td, textAlign: "right" }}>Кол-во</th><th style={td}>Статус</th>
            <th style={td} title="Ориентировочный срок окончания производства">Произв. до</th>
            <th style={td} title="Примерная дата доставки">Доставка ≈</th><th style={td}>Заказ</th>
          </tr></thead>
          <tbody>
            {groups.map((g) => {
              const open = !closed.has(g.key);
              return [
                <tr key={g.key} onClick={() => toggle(g.key)} style={{ cursor: "pointer", background: soft("line", 22), borderTop: `1px solid ${C.line}` }}>
                  <td style={td}>
                    <span style={{ color: C.muted, marginRight: 6 }}>{open ? "▾" : "▸"}</span>
                    {g.photo && <img src={g.photo} alt="" style={{ width: 28, height: 28, objectFit: "cover", borderRadius: 4, verticalAlign: "middle", marginRight: 6 }} />}
                    <b>{g.label}</b>
                    {g.article?.name && <span style={{ color: C.muted }}> · {g.article.name}</span>}
                    {(g.article?.links || []).map((k, i) => (
                      <span key={i} style={{ marginLeft: 6, padding: "1px 6px", borderRadius: 6, fontSize: 11, border: `1px solid ${C.line}`, color: C.muted }}>{linkText(k)}</span>
                    ))}
                    <div style={{ color: C.muted, fontSize: 12, marginLeft: 20 }}>{g.suppliers.join(", ")}{g.sizes.length > 1 ? ` · размеров: ${g.sizes.length}` : ""}</div>
                  </td>
                  <td style={{ ...td, textAlign: "right" }}><b>{nf0.format(g.qty)}</b></td>
                  <td style={td}>{ITEM_STATUSES.filter((s) => g.byStatus[s]).map((s) => <Chip key={s} status={s} qty={g.byStatus[s]} />)}</td>
                  <td style={td} />
                  <td style={td}>
                    {g.nextDate ? <>ближайшая <b>{ddmm(g.nextDate)}</b></> : <span style={{ color: C.muted }}>—</span>}
                    {g.late && <span style={{ color: C.neg, marginLeft: 6 }}>просрочено {nf0.format(g.lateQty)} шт</span>}
                  </td>
                  <td style={td} />
                </tr>,
                ...(open ? g.sizes.flatMap((s) => s.lines.map((r) => {
                  const rest = r.parts.find((p) => p.rest);
                  const auto = autoStage(r.orderStatus);
                  return (
                    <tr key={`${g.key}:${r.lineId}`} style={{ borderBottom: `1px solid ${soft("line", 50)}` }}>
                      <td style={{ ...td, paddingLeft: 34 }}>
                        <b>{s.variant || "без размера"}</b>
                        {r.label !== g.label && <span style={{ color: C.muted }}> · {r.label}</span>}
                      </td>
                      <td style={{ ...td, textAlign: "right" }}>{nf0.format(r.qty)}</td>
                      <td style={td}>
                        {r.parts.length === 0 && <span style={{ color: C.muted, fontSize: 12 }}>заказ закрыт, не отправлено</span>}
                        {r.parts.map((p, i) => (p.rest && canEdit ? (
                          <span key={i} style={{ marginRight: 6, whiteSpace: "nowrap" }}>
                            <select value={r.stage || ""} disabled={busy} onChange={(e) => update(r, { stage: e.target.value || null })}
                              title="Этап ещё не отправленных штук" style={{ ...inp, padding: "3px 6px", fontSize: 12, background: soft(ITEM_STATUS_TONE[p.status] || "muted", 20) }}>
                              <option value="">{ITEM_STATUS_LABELS[auto] || "—"} (по заказу)</option>
                              {LINE_STAGES.map((st) => <option key={st} value={st}>{ITEM_STATUS_LABELS[st]}</option>)}
                            </select>
                            {r.parts.length > 1 && <b style={{ fontSize: 12 }}> · {nf0.format(p.qty)}</b>}
                          </span>
                        ) : (
                          <Chip key={i} status={p.status} qty={r.parts.length > 1 ? p.qty : null}
                            title={p.shipmentId ? `отправка${p.shipmentNo ? ` ${p.shipmentNo}` : ""}, ожидается ${ddmm(p.date)}` : undefined} />
                        )))}
                      </td>
                      <td style={td}>{dateCell(r, "prod_dt", r.prodDt, r.prodDefault)}</td>
                      <td style={td}>
                        {dateCell(r, "delivery_dt", r.deliveryDt, r.deliveryDefault)}
                        {r.late && <span style={{ color: C.neg, fontSize: 12, marginLeft: 6 }}>просрочено</span>}
                      </td>
                      <td style={td}>{orderLink(r)}<div style={{ color: C.muted, fontSize: 12 }}>от {ddmm(r.orderDt)}</div></td>
                    </tr>
                  );
                })) : []),
              ];
            })}
          </tbody>
        </table>
      )}

      {groups.length > 0 && mode === "grid" && (
        <div style={{ overflowX: "auto", border: `1px solid ${C.line}`, borderRadius: 10, background: C.surface }}>
          <table style={{ borderCollapse: "collapse", fontSize: 13, minWidth: "100%" }}>
            <thead><tr style={{ borderBottom: `1px solid ${C.line}` }}>
              <th style={{ ...td, ...sticky, textAlign: "left", color: C.muted, minWidth: 240 }}>Товар / размер</th>
              <th style={{ ...td, textAlign: "right", color: C.muted }}>Едет, шт</th>
              {weeks.map((w) => <th key={w.key} style={weekTh(w)} title={w.from ? `${ddmm(w.from)} – ${ddmm(w.to)}` : undefined}>{w.label}{w.current && <div style={{ fontSize: 10 }}>эта неделя</div>}</th>)}
            </tr></thead>
            <tbody>
              {groups.map((g) => {
                const open = !closed.has(g.key);
                const gc = gridCells(g.sizes.flatMap((s) => s.lines));
                return [
                  <tr key={g.key} onClick={() => toggle(g.key)} style={{ cursor: "pointer", borderTop: `1px solid ${C.line}`, fontWeight: 600 }}>
                    <td style={{ ...td, ...sticky, whiteSpace: "nowrap" }}>
                      <span style={{ color: C.muted, marginRight: 6 }}>{open ? "▾" : "▸"}</span>
                      {g.photo && <img src={g.photo} alt="" style={{ width: 22, height: 22, objectFit: "cover", borderRadius: 4, verticalAlign: "middle", marginRight: 6 }} />}
                      {g.label}
                    </td>
                    <td style={{ ...td, textAlign: "right" }}>{nf0.format(g.openQty)}</td>
                    {weeks.map((w) => gridCell(gc, w))}
                  </tr>,
                  ...(open ? g.sizes.map((s) => {
                    const sc = gridCells(s.lines);
                    return (
                      <tr key={`${g.key}:${s.key}`} style={{ borderTop: `1px solid ${soft("line", 45)}` }}>
                        <td style={{ ...td, ...sticky, paddingLeft: 34, whiteSpace: "nowrap" }}>
                          {s.variant || "без размера"} <Chip status={s.status} />
                        </td>
                        <td style={{ ...td, textAlign: "right", color: C.muted }}>{nf0.format(s.openQty)}</td>
                        {weeks.map((w) => gridCell(sc, w))}
                      </tr>
                    );
                  }) : []),
                ];
              })}
            </tbody>
            <tfoot><tr style={{ borderTop: `2px solid ${C.line}`, fontWeight: 600 }}>
              <td style={{ ...td, ...sticky }}>Итого</td>
              <td style={{ ...td, textAlign: "right" }}>{nf0.format(total.open)}</td>
              {weeks.map((w) => gridCell(total.cells, w))}
            </tr></tfoot>
          </table>
        </div>
      )}
      {groups.length > 0 && mode === "grid" && (
        <div style={{ color: C.muted, fontSize: 12, marginTop: 8 }}>
          В ячейке — сколько штук ожидается на этой неделе; цвет — этап: {ITEM_STATUSES.filter((s) => !isDoneStatus(s)).map((s) => <Chip key={s} status={s} />)}
          Даты правятся во вкладке «Список» и в карточке заказа.
        </div>
      )}
    </div>
  );
}
