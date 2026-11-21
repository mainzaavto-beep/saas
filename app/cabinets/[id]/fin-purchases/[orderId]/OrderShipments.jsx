"use client";
import { C, soft } from "@/lib/palette.js";
import { useState } from "react";
import { SHIP_STATUS_LABELS, cargoRub } from "@/lib/purchaseOrders.js";
import { inp, btn } from "./styles";
import PaidToggle from "./PaidToggle";

const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });

// Отправки заказа: состав «позиция → шт», логистика до МСК / МСК→ФФ (помощник $/кг), «✓ Прибыла».
export default function OrderShipments({ d, post, busy, canEdit }) {
  const lineBy = new Map(d.lines.map((l) => [Number(l.id), l]));
  const calcBy = new Map(d.calc.shipments.map((s) => [s.id, s]));
  return (
    <section>
      <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>Отправки</h2>
      {d.shipments.map((s) => (
        <Shipment key={s.id} s={s} c={calcBy.get(Number(s.id))} sl={d.shipmentLines.filter((x) => Number(x.shipment_id) === Number(s.id))}
          lineBy={lineBy} post={post} busy={busy} canEdit={canEdit} rest={remainders(d)}
          dds={d.dds || []} orderId={d.order.id} accounts={d.balanceAccounts} cashMoves={d.cashMoves || []} />
      ))}
      {canEdit && <NewShipment d={d} post={post} busy={busy} />}
    </section>
  );
}

// Сколько штук позиции ещё не попало ни в одну отправку.
function remainders(d) {
  const used = new Map();
  for (const x of d.shipmentLines) used.set(Number(x.line_id), (used.get(Number(x.line_id)) || 0) + Number(x.qty_shipped));
  return d.lines.map((l) => ({ l, rest: Number(l.qty) - (used.get(Number(l.id)) || 0) })).filter((x) => x.rest > 0);
}

// Новая отправка: отмечаем, какие позиции и сколько штук поставщик отправляет сейчас.
function NewShipment({ d, post, busy }) {
  const rest = remainders(d);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState({}); // line_id → кол-во строкой ("" = не выбрана)
  if (!rest.length) return <div style={{ fontSize: 12, color: C.muted }}>Все позиции уже в отправках.</div>;
  const chosen = rest.map(({ l, rest: r }) => ({ line_id: Number(l.id), q: sel[l.id], r }))
    .filter((x) => x.q !== undefined && x.q !== "" && Number(x.q) > 0);
  const bad = chosen.find((x) => !Number.isInteger(Number(x.q)) || Number(x.q) > x.r);
  async function create() {
    if (await post("ship_add", { lines: chosen.map((x) => ({ line_id: x.line_id, qty_shipped: Number(x.q) })) })) { setSel({}); setOpen(false); }
  }
  if (!open) return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      <button style={{ ...btn, borderColor: C.accent }} disabled={busy} onClick={() => setOpen(true)}>+ Отправка (выбрать позиции)</button>
      <button style={btn} disabled={busy} onClick={() => post("ship_add", {})}>+ Отправка (всё неотправленное)</button>
    </div>
  );
  return (
    <div style={{ border: `1px dashed ${C.accent}`, borderRadius: 10, padding: 12 }}>
      <b>Новая отправка — что отправляет поставщик</b>
      <table style={{ borderCollapse: "collapse", fontSize: 13, marginTop: 6 }}>
        <thead><tr style={{ color: C.muted, textAlign: "left" }}>
          <th style={{ padding: 4 }} /><th style={{ padding: 4 }}>Позиция</th>
          <th style={{ padding: 4, textAlign: "right" }}>Не отправлено</th><th style={{ padding: 4, textAlign: "right" }}>Отправить, шт</th>
        </tr></thead>
        <tbody>
          {rest.map(({ l, rest: r }) => {
            const v = sel[l.id];
            const on = v !== undefined && v !== "";
            return (
              <tr key={l.id}>
                <td style={{ padding: 4 }}><input type="checkbox" checked={on}
                  onChange={(e) => setSel({ ...sel, [l.id]: e.target.checked ? String(r) : "" })} /></td>
                <td style={{ padding: 4 }}>{l.label}{l.variant ? ` · ${l.variant}` : ""}
                  {l.stage === "ready" && <span style={{ marginLeft: 6, fontSize: 11, color: C.pink }}>готов</span>}</td>
                <td style={{ padding: 4, textAlign: "right" }}>{r}</td>
                <td style={{ padding: 4, textAlign: "right" }}>
                  <input type="number" min={0} max={r} value={v ?? ""} placeholder="0" style={{ ...inp, width: 70, textAlign: "right" }}
                    onChange={(e) => setSel({ ...sel, [l.id]: e.target.value })} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button style={btn} onClick={() => setSel(Object.fromEntries(rest.map(({ l, rest: r }) => [l.id, String(r)])))}>Выбрать всё</button>
        {rest.some(({ l }) => l.stage === "ready") && <button style={btn}
          onClick={() => setSel(Object.fromEntries(rest.filter(({ l }) => l.stage === "ready").map(({ l, rest: r }) => [l.id, String(r)])))}>Выбрать готовые</button>}
        <button style={{ ...btn, borderColor: C.pos, color: C.pos }} disabled={busy || !chosen.length || !!bad} onClick={create}>
          Создать отправку ({chosen.length} поз., {chosen.reduce((t, x) => t + Number(x.q), 0)} шт)
        </button>
        <button style={btn} onClick={() => { setSel({}); setOpen(false); }}>Отмена</button>
        {bad && <span style={{ color: C.neg, fontSize: 12 }}>штук больше, чем осталось отправить, или дробное число</span>}
      </div>
    </div>
  );
}

function Shipment({ s, c, sl, lineBy, post, busy, canEdit, rest, dds, orderId, accounts, cashMoves }) {
  const [kg, setKg] = useState({ usd: "", rate: "" });
  const locked = s.status === "accepted";
  const totalKg = sl.reduce((t, x) => t + x.qty_shipped * (Number(lineBy.get(Number(x.line_id))?.weight_kg) || 0), 0);
  const field = (k, l, w, type = "text") => (
    <label style={{ fontSize: 12, color: C.muted }}>{l}
      <input key={`${k}:${s[k] ?? ""}`} type={type} defaultValue={s[k] ?? ""} disabled={!canEdit || busy} style={{ ...inp, width: w, display: "block" }}
        onBlur={(e) => { if (e.target.value !== String(s[k] ?? "")) post("ship_update", { id: s.id, [k]: e.target.value }); }} />
    </label>
  );
  const setQty = (lineId, v) => {
    const lines = sl.map((x) => ({ line_id: Number(x.line_id), qty_shipped: Number(x.line_id) === lineId ? Number(v) : x.qty_shipped }))
      .filter((x) => x.qty_shipped > 0);
    post("ship_update", { id: s.id, lines });
  };
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, padding: 12, marginBottom: 12 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <b style={{ alignSelf: "center" }}>#{s.id}</b>
        <span style={{ padding: "2px 8px", borderRadius: 10, fontSize: 12, alignSelf: "center",
          background: soft(s.status === "accepted" ? "pos" : s.status === "arrived" ? "warn" : "accent", 18) }}>{SHIP_STATUS_LABELS[s.status]}</span>
        {field("shipment_no", "Трек / №", 120)}{field("carrier", "Перевозчик", 120)}
        {field("ship_dt", "Отправлена", 140, "date")}{field("eta", "Ожидается", 140, "date")}{field("arrived_dt", "Прибыла", 140, "date")}
        {field("cargo_rub", "До МСК, ₽", 100)}{field("ff_rub", "МСК→ФФ, ₽", 100)}
      </div>
      {["cargo", "ff"].some((k) => Number(s[`${k}_rub`]) > 0) && (
        <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", fontSize: 12, color: C.muted, marginTop: 8 }}>
          {[["cargo", "До МСК"], ["ff", "МСК→ФФ"]].filter(([k]) => Number(s[`${k}_rub`]) > 0).map(([k, l]) => {
            const refKey = `order:${orderId}:ship:${s.id}:${k}`;
            return (
              <span key={k} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                {l}: {nf0.format(Number(s[`${k}_rub`]))} ₽
                <PaidToggle m={dds.find((x) => x.source_ref === refKey)} refKey={refKey} post={post} busy={busy} canEdit={canEdit}
                  accounts={accounts} move={cashMoves.find((x) => x.source_ref === refKey)} />
              </span>
            );
          })}
        </div>
      )}
      {canEdit && (
        <div style={{ fontSize: 12, color: C.muted, margin: "8px 0" }}>
          Карго по весу: {nf2.format(totalKg)} кг ×
          <input value={kg.usd} onChange={(e) => setKg({ ...kg, usd: e.target.value })} placeholder="$/кг" style={{ ...inp, width: 60, margin: "0 4px" }} />×
          <input value={kg.rate} onChange={(e) => setKg({ ...kg, rate: e.target.value })} placeholder="курс $" style={{ ...inp, width: 60, margin: "0 4px" }} />
          = {nf0.format(cargoRub(totalKg, kg.usd, kg.rate))} ₽
          <button style={{ ...btn, marginLeft: 6 }} disabled={busy || !(cargoRub(totalKg, kg.usd, kg.rate) > 0)}
            onClick={() => post("ship_update", { id: s.id, cargo_rub: Math.round(cargoRub(totalKg, kg.usd, kg.rate) * 100) / 100 })}>→ в «До МСК»</button>
          {totalKg === 0 && <span> (вес у позиций не указан)</span>}
        </div>
      )}
      <table style={{ borderCollapse: "collapse", fontSize: 13, marginTop: 6 }}>
        <thead><tr style={{ color: C.muted, textAlign: "left" }}>
          <th style={{ padding: 4 }}>Позиция</th><th style={{ padding: 4, textAlign: "right" }}>Шт</th>
          <th style={{ padding: 4, textAlign: "right" }}>Логистика, ₽</th><th style={{ padding: 4, textAlign: "right" }}>Принято</th>
        </tr></thead>
        <tbody>
          {sl.map((x) => {
            const l = lineBy.get(Number(x.line_id));
            const a = c?.lines.find((y) => y.line_id === Number(x.line_id));
            return (
              <tr key={x.id}>
                <td style={{ padding: 4 }}>{l?.label}{l?.variant ? ` · ${l.variant}` : ""}</td>
                <td style={{ padding: 4, textAlign: "right" }}>
                  {locked || !canEdit ? x.qty_shipped : <input key={`q:${x.qty_shipped}`} type="number" min={0} defaultValue={x.qty_shipped} disabled={busy}
                    style={{ ...inp, width: 70, textAlign: "right" }} onBlur={(e) => { if (Number(e.target.value) !== x.qty_shipped) setQty(Number(x.line_id), e.target.value); }} />}
                </td>
                <td style={{ padding: 4, textAlign: "right" }}>{nf0.format(a?.alloc || 0)}</td>
                <td style={{ padding: 4, textAlign: "right" }}>{x.qty_accepted == null ? "—" : x.qty_accepted}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {canEdit && s.status === "transit" && rest.length > 0 && (
        <div style={{ fontSize: 12, marginTop: 6 }}>
          <select value="" disabled={busy} style={inp} onChange={(e) => {
            const id = Number(e.target.value); const r = rest.find((x) => Number(x.l.id) === id);
            if (!r) return;
            const lines = sl.map((x) => ({ line_id: Number(x.line_id), qty_shipped: x.qty_shipped }));
            const have = lines.find((x) => x.line_id === id);
            if (have) have.qty_shipped += r.rest; else lines.push({ line_id: id, qty_shipped: r.rest });
            post("ship_update", { id: s.id, lines });
          }}>
            <option value="">+ добавить позицию в эту отправку…</option>
            {rest.map(({ l, rest: r }) => <option key={l.id} value={l.id}>{l.label}{l.variant ? ` · ${l.variant}` : ""} — {r} шт</option>)}
          </select>
          <span style={{ color: C.muted, marginLeft: 6 }}>чтобы убрать позицию — поставьте 0 шт</span>
        </div>
      )}
      <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>Логистика делится {c?.basis === "weight" ? "по весу" : "по штукам (вес указан не у всех позиций)"}.</div>
      {canEdit && (
        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
          {s.status === "transit" && <button style={{ ...btn, borderColor: C.pos, color: C.pos }} disabled={busy} onClick={() => post("ship_arrived", { id: s.id })}>✓ Прибыла</button>}
          {s.status === "arrived" && <button style={btn} disabled={busy} onClick={() => post("ship_unarrived", { id: s.id })}>↩ В пути</button>}
          {s.status === "arrived" && <span style={{ fontSize: 12, color: C.muted, alignSelf: "center" }}>ждёт приёмки на «Доставлено на склад»</span>}
          {!locked && <button style={{ ...btn, marginLeft: "auto" }} disabled={busy} onClick={() => confirm("Удалить отправку?") && post("ship_delete", { id: s.id })}>Удалить</button>}
        </div>
      )}
    </div>
  );
}
