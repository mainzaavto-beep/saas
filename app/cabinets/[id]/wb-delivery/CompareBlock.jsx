"use client";
// «Было → стало» на странице «Доставка WB»: два снимка (вручную или кнопкой поставки WB) — срок по городам и
// товарам, разница, смена склада. Спека docs/superpowers/specs/2026-12-20-wb-delivery-compare-design.md.
// Расчёт — compareSnapshots/supplyCompareDates в lib/wbDelivery.js; данные — поля compare/supplies ответа API.
import { useState } from "react";
import { C, soft } from "@/lib/palette.js";
import { SAME_HOURS, SUPPLY_AFTER_DAYS, supplyCompareDates } from "@/lib/wbDelivery.js";
import { fmtH } from "./RegionMap.jsx";

const sel = { background: C.surfaceAlt, color: C.ink, border: `1px solid ${C.line}`, borderRadius: 8, padding: "6px 10px", fontSize: 13 };
const th = { textAlign: "left", fontWeight: 600, color: C.muted, fontSize: 12, padding: "6px 8px", borderBottom: `1px solid ${C.line}`, whiteSpace: "nowrap" };
const td = { padding: "6px 8px", borderBottom: `1px solid ${soft("line", 60)}`, fontSize: 13, whiteSpace: "nowrap" };
export const ddmm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : "—");
const cities = (n) => (n % 10 === 1 && n % 100 !== 11 ? "городе" : "городах");
export const supplyQty = (s) => (s.accepted != null ? `принято ${s.accepted} шт` : `заявлено ${s.declared ?? "?"} шт`);

function Side({ s }) {
  if (s == null) return <span style={{ color: C.muted }}>—</span>;
  if (typeof s === "number") return <>{fmtH(s)}</>;
  if (s.status === "ok") return <>{fmtH(s.hours)}</>;
  if (s.status === "out_of_stock") return <span style={{ color: C.warn }}>нет в наличии</span>;
  return <span style={{ color: C.muted }}>не замерялся</span>;
}

function Diff({ d }) {
  if (d == null) return <span style={{ color: C.muted }}>—</span>;
  if (Math.abs(d) < SAME_HOURS) return <span style={{ color: C.muted }}>без изменений</span>;
  return <span style={{ color: d < 0 ? C.pos : C.neg, fontWeight: 600 }}>{d < 0 ? "▼ быстрее на" : "▲ медленнее на"} {fmtH(Math.abs(d))}</span>;
}

const wh = (s) => (s?.status === "ok" && s.whId != null ? `№${s.whId} · ${s.distKm ?? "?"} км` : "—");

export default function CompareBlock({ data, nm, onDates, itemName }) {
  const [afterDays, setAfterDays] = useState(7);
  const [active, setActive] = useState(null);
  const [open, setOpen] = useState(() => new Set());
  const dates = data.snapshot.dates || [];
  const cmp = data.compare || { cities: [], summary: {} };
  const supplies = (data.supplies || []).filter((s) => !nm || s.nmIds.includes(Number(nm)));
  const act = active ? supplies.find((s) => s.incomeId === active.id) : null;
  const res = act ? supplyCompareDates(act, dates, active.days) : null;

  const pick = (s, days) => {
    setActive({ id: s.incomeId, days });
    const r = supplyCompareDates(s, dates, days);
    if (!r.reason) onDates(r.from, r.to);
  };
  const toggle = (k) => setOpen((o) => { const n = new Set(o); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const sm = cmp.summary || {};

  return (
    <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: 12, padding: 16, marginTop: 16, overflowX: "auto" }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
        <div style={{ fontWeight: 700, marginRight: 6 }}>Было → стало</div>
        <span style={{ fontSize: 13, color: C.muted }}>Было</span>
        <select style={sel} value={cmp.from || ""} onChange={(e) => { setActive(null); onDates(e.target.value, cmp.to); }}>
          {!cmp.from ? <option value="">—</option> : null}
          {dates.map((d) => <option key={d} value={d}>{ddmm(d)}</option>)}
        </select>
        <span style={{ fontSize: 13, color: C.muted }}>Стало</span>
        <select style={sel} value={cmp.to || ""} onChange={(e) => { setActive(null); onDates(cmp.from, e.target.value); }}>
          {dates.map((d) => <option key={d} value={d}>{ddmm(d)}</option>)}
        </select>
      </div>

      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginBottom: 8, fontSize: 12 }}>
        <span style={{ color: C.muted }}>Поставки WB за 60 дней{nm ? " с этим товаром" : ""}:</span>
        {supplies.length ? supplies.map((s) => (
          <button key={s.incomeId} onClick={() => pick(s, afterDays)}
            style={{ ...sel, fontSize: 12, padding: "4px 8px", cursor: "pointer", borderColor: active?.id === s.incomeId ? C.accent : C.line, color: active?.id === s.incomeId ? C.accent : C.ink }}>
            №{s.incomeId} · {s.warehouse || "склад ?"} · {ddmm(s.date)} · {supplyQty(s)}
            {s.stalled ? <span style={{ color: C.warn }}> · не принята — возможно, не состоялась</span> : null}
          </button>
        )) : <span style={{ color: C.muted }}>нет</span>}
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 10, fontSize: 12, color: C.muted }}>
        «стало» через
        {SUPPLY_AFTER_DAYS.map((n) => (
          <label key={n} style={{ display: "inline-flex", gap: 3, alignItems: "center", cursor: "pointer", color: C.ink }}>
            <input type="radio" checked={afterDays === n} onChange={() => { setAfterDays(n); if (act) pick(act, n); }} />{n}
          </label>
        ))}
        дней после приёмки
      </div>

      {res?.reason === "no_before" ? <div style={{ fontSize: 13, color: C.warn, marginBottom: 8 }}>Замеров до этой поставки нет (замеры с {ddmm(res.firstDate)}).</div> : null}
      {res?.reason === "no_after" ? <div style={{ fontSize: 13, color: C.warn, marginBottom: 8 }}>Замеров после этой поставки ещё нет.</div> : null}
      {res?.note === "not_accepted" ? <div style={{ fontSize: 13, color: C.muted, marginBottom: 8 }}>Поставка ещё не принята — «стало» = последний замер.</div> : null}
      {res?.note === "too_early" ? <div style={{ fontSize: 13, color: C.muted, marginBottom: 8 }}>После приёмки прошло меньше {active.days} дней — «стало» = последний замер.</div> : null}

      {!cmp.from ? (
        <div style={{ fontSize: 13, color: C.muted }}>Сравнивать пока не с чем — нужен второй замер (замеры раз в сутки, первый — {ddmm(dates.at(-1))}).</div>
      ) : (
        <>
          <div style={{ fontSize: 14, marginBottom: 8 }}>
            <b style={{ color: C.pos }}>Быстрее в {sm.faster} {cities(sm.faster)}</b> · <b style={{ color: C.neg }}>медленнее в {sm.slower}</b> · без изменений {sm.same}
            {sm.noData ? <span style={{ color: C.muted }}> · нет данных {sm.noData}</span> : null}
            <span style={{ color: C.muted, fontSize: 12 }}> ({ddmm(cmp.from)} → {ddmm(cmp.to)})</span>
          </div>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr>
              <th style={th}>Город / товар</th><th style={th}>Было, {ddmm(cmp.from)}</th><th style={th}>Стало, {ddmm(cmp.to)}</th>
              <th style={th}>Разница</th><th style={th}>Склад было → стало</th>
            </tr></thead>
            <tbody>
              {cmp.cities.filter((c) => c.items.length).map((c) => {
                const isOpen = open.has(c.code);
                const moved = c.items.filter((i) => i.newWh).length;
                return [
                  <tr key={c.code} onClick={() => toggle(c.code)} style={{ cursor: "pointer", fontWeight: 600 }}>
                    <td style={td}>{isOpen ? "▾" : "▸"} {c.city}{c.n ? <span style={{ color: C.muted, fontWeight: 400, fontSize: 12 }}> · по {c.n} тов.</span> : null}</td>
                    <td style={td}><Side s={c.before} /></td>
                    <td style={td}><Side s={c.after} /></td>
                    <td style={td}><Diff d={c.diff} /></td>
                    <td style={{ ...td, color: C.muted, fontWeight: 400 }}>{moved ? `новый склад у ${moved} тов.` : ""}</td>
                  </tr>,
                  ...(isOpen ? c.items.map((i) => (
                    <tr key={`${c.code}|${i.nmId}`} style={{ background: soft("muted", 6) }}>
                      <td style={{ ...td, paddingLeft: 24, maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis" }}>{itemName(i.nmId)}</td>
                      <td style={td}><Side s={i.before} /></td>
                      <td style={td}><Side s={i.after} /></td>
                      <td style={td}><Diff d={i.diff} /></td>
                      <td style={td}>
                        {i.before.status === "ok" || i.after.status === "ok" ? `${wh(i.before)} → ${wh(i.after)}` : "—"}
                        {i.newWh ? <span style={{ marginLeft: 6, color: C.accent, fontWeight: 600 }}>новый склад</span> : null}
                      </td>
                    </tr>
                  )) : []),
                ];
              })}
            </tbody>
          </table>
        </>
      )}
      <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>
        Поставка идёт в сортировочный центр; по региональным складам WB развозит сам — эффект может появиться через несколько дней.
        Срок города — медиана по товарам, которые были в наличии на обеих датах; товара — медиана по размерам в наличии.
      </div>
    </div>
  );
}
