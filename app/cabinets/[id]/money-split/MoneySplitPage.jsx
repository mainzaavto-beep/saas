"use client";
// «Распределение денег» (28.12.2026, Финансы): с каждой выплаты WB/Ozon — сколько отложить на товар, налоги и развитие
// и сколько остаётся владельцу; конверты копятся. Расчёт — lib/moneySplit.js, данные — роут money-split.
import { Fragment, useCallback, useEffect, useState } from "react";
import { C, soft } from "@/lib/palette.js";
import { splitPayout } from "@/lib/moneySplit.js";

const nf = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const rub = (x) => `${nf.format(Math.round(x) || 0)} ₽`;
const ddmm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const ddmmyy = (d) => `${ddmm(d)}.${d.slice(0, 4)}`;
const PL = { wb: "WB", ozon: "Ozon" };
const COLOR = { goods: "accent", tax: "warn", dev: "pos" };
const box = { background: C.surface, border: `1px solid ${C.line}`, borderRadius: 12, padding: 16 };
const inp = { padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surfaceAlt, color: C.ink, fontSize: 13 };
const btn = { padding: "6px 12px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surfaceAlt, color: C.ink, cursor: "pointer", fontSize: 13, whiteSpace: "nowrap" };
const main = { ...btn, background: C.accent, borderColor: C.accent, color: "var(--accentInk)", fontWeight: 600 };
const link = { background: "none", border: "none", color: C.muted, cursor: "pointer", fontSize: 12, textDecoration: "underline", padding: 0 };
const th = { padding: "8px 10px", textAlign: "right", fontSize: 12, color: C.muted, fontWeight: 600, whiteSpace: "nowrap" };
const td = { padding: "10px", textAlign: "right", whiteSpace: "nowrap", borderTop: `1px solid ${C.line}` };
const left = { textAlign: "left" };

function SpendForm({ env, today, busy, onSave, onClose }) {
  const [v, setV] = useState({ amount: "", date: today, note: "" });
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave({ action: "spend", envelope: env.key, ...v }); }}
      style={{ display: "grid", gap: 8, marginTop: 12 }}>
      <input autoFocus required type="number" step="0.01" min="0.01" placeholder="Сколько потратили, ₽" aria-label="Сумма" value={v.amount}
        onChange={(e) => setV({ ...v, amount: e.target.value })} style={inp} />
      <input required type="date" max={today} aria-label="Дата" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} style={inp} />
      <input placeholder="На что (необязательно)" aria-label="Комментарий" maxLength={300} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} style={inp} />
      <div style={{ display: "flex", gap: 8 }}>
        <button disabled={busy} style={main}>Сохранить</button>
        <button type="button" onClick={onClose} style={btn}>Отмена</button>
      </div>
    </form>
  );
}

// Подтверждение «Получено, разложил»: фактическая сумма и дата, раскладка пересчитывается на лету.
function ReceiveForm({ p, today, devPct, busy, onSave, onClose }) {
  const [amount, setAmount] = useState(String(p.amount));
  const [date, setDate] = useState(p.date < today ? p.date : today);
  const valid = amount.trim() !== "" && Number.isFinite(Number(amount));
  const s = splitPayout({ amount: valid ? Number(amount) : 0, cogs: p.cogs, tax: p.tax, devPct });
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave({ action: "distribute", ref: p.ref, amount, date }); }}
      style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "end", textAlign: "left", fontSize: 13 }}>
      <label style={{ display: "grid", gap: 4 }}>Сколько пришло, ₽
        <input autoFocus required type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ ...inp, width: 140 }} /></label>
      <label style={{ display: "grid", gap: 4 }}>Когда
        <input required type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} style={inp} /></label>
      <div style={{ lineHeight: 1.6 }}>
        Товар <b>{rub(s.toGoods)}</b> · Налоги <b>{rub(s.toTax)}</b> · Развитие <b>{rub(s.toDev)}</b> · Вам <b>{rub(s.toOwner)}</b>
        {s.shortage > 0 && <div style={{ color: C.neg }}>Не хватает {rub(s.shortage)} — на товар ложится меньше, чем нужно</div>}
      </div>
      <button disabled={busy || !valid} style={main}>Разложить</button>
      <button type="button" onClick={onClose} style={btn}>Отмена</button>
    </form>
  );
}

export default function MoneySplitPage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [spendFor, setSpendFor] = useState(null);
  const [openRef, setOpenRef] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/money-split`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `Ошибка ${r.status}`);
      setData(d); setErr(null);
    } catch (e) { console.error("[money-split] загрузка", e); setErr(e.message); }
  }, [cabinetId]);
  useEffect(() => { load(); }, [load]);

  const post = async (body) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/money-split`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `Ошибка ${r.status}`);
      setSpendFor(null); setOpenRef(null);
      await load();
    } catch (e) { console.error("[money-split] запись", e); alert(e.message); }
    finally { setBusy(false); }
  };

  if (!data) return <div style={{ padding: 32, color: err ? C.neg : C.muted }}>{err || "Загрузка…"}</div>;
  const labelOf = Object.fromEntries(data.envelopes.map((e) => [e.key, e.label]));

  return (
    <div style={{ padding: "20px 28px", color: C.ink }}>
      <h1 style={{ fontSize: 22, margin: "0 0 6px" }}>Распределение денег</h1>
      <p style={{ margin: "0 0 18px", color: C.muted, fontSize: 13, maxWidth: 820, lineHeight: 1.5 }}>
        Выплата − товар − налоги = прибыль. Из прибыли {data.devPct} % — на развитие, остальное — вам. Комиссию, логистику и рекламу
        маркетплейс удержал до выплаты. Зарплаты и прочие расходы сюда не входят — их платите из «Вам».
      </p>
      {err && <div style={{ color: C.neg, marginBottom: 12 }}>{err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 14, marginBottom: 22 }}>
        {data.envelopes.map((e) => (
          <div key={e.key} style={{ ...box, borderTop: `3px solid ${C[COLOR[e.key]]}` }}>
            <div style={{ color: C.muted, fontSize: 13 }}>{e.label}: должно лежать</div>
            <div style={{ fontSize: 26, fontWeight: 700, margin: "4px 0", color: e.left < 0 ? C.neg : C.ink }}>{rub(e.left)}</div>
            <div style={{ color: C.muted, fontSize: 12, marginBottom: 10 }}>отложено {rub(e.put)} · потрачено {rub(e.spent)}</div>
            {spendFor === e.key
              ? <SpendForm env={e} today={data.today} busy={busy} onSave={post} onClose={() => setSpendFor(null)} />
              : <button style={btn} onClick={() => setSpendFor(e.key)}>Потратил</button>}
          </div>
        ))}
      </div>

      <h2 style={{ fontSize: 16, margin: "0 0 10px" }}>Выплаты</h2>
      <div style={{ ...box, padding: 0, overflowX: "auto", marginBottom: 22 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
          <thead><tr>
            <th style={{ ...th, ...left }}>Дата</th><th style={{ ...th, ...left }}>Откуда</th><th style={th}>Выплата</th><th style={th}>На товар</th>
            <th style={th}>Налоги</th><th style={th}>Прибыль</th><th style={th}>Развитие</th><th style={th}>Вам</th><th style={th} />
          </tr></thead>
          <tbody>
            {data.payouts.map((p) => {
              const done = p.status === "done", soon = p.status === "accruing";
              return (
                <Fragment key={p.ref}>
                  <tr style={{ background: done ? soft("pos", 7) : "transparent", color: soon ? C.muted : C.ink }}>
                    <td style={{ ...td, ...left, fontWeight: 600 }}>{ddmmyy(p.date)}</td>
                    <td style={{ ...td, ...left }}>{PL[p.platform]}<div style={{ fontSize: 11, color: C.muted }}>продажи {ddmm(p.winFrom)}–{ddmm(p.winTo)}</div></td>
                    <td style={{ ...td, fontWeight: 600 }}>{rub(p.amount)}</td>
                    <td style={td}>{rub(p.toGoods)}
                      {p.toGoods < p.cogs && <div style={{ fontSize: 11, color: C.neg }}>нужно {rub(p.cogs)}</div>}
                      {p.noCost > 0 && <div style={{ fontSize: 11, color: C.warn }} title="Заполните на странице «Себестоимость»: иначе на товар отложится меньше">без себестоимости: {p.noCost} шт</div>}</td>
                    <td style={td}>{rub(p.toTax)}{p.toTax < p.tax && <div style={{ fontSize: 11, color: C.neg }}>нужно {rub(p.tax)}</div>}</td>
                    <td style={{ ...td, color: p.profit < 0 ? C.neg : "inherit" }}>{rub(p.profit)}</td>
                    <td style={td}>{rub(p.toDev)}</td>
                    <td style={{ ...td, fontWeight: 600 }}>{rub(p.toOwner)}</td>
                    <td style={td}>
                      {done && <><span style={{ color: C.pos }}>✓ разложено</span>{" "}
                        <button style={link} disabled={busy} onClick={() => confirm("Отменить раскладку? Отметка «получено» в ДДС и «Плане поступлений» тоже снимется.") && post({ action: "undo", ref: p.ref })}>отменить</button></>}
                      {soon && <span style={{ fontSize: 12 }}>предварительно, период не закрыт</span>}
                      {!done && !soon && <>
                        {p.status === "waiting" && <span style={{ fontSize: 12, color: C.muted, marginRight: 8 }}>ожидается</span>}
                        <button style={p.status === "waiting" ? btn : main} disabled={busy}
                          onClick={() => (p.status === "received" ? post({ action: "distribute", ref: p.ref }) : setOpenRef(openRef === p.ref ? null : p.ref))}>
                          {p.status === "received" ? "Уже получено — разложить" : "Получено, разложил"}</button></>}
                    </td>
                  </tr>
                  {openRef === p.ref && <tr><td colSpan={9} style={{ padding: 14, background: C.surfaceAlt }}>
                    <ReceiveForm p={p} today={data.today} devPct={data.devPct} busy={busy} onSave={post} onClose={() => setOpenRef(null)} /></td></tr>}
                </Fragment>
              );
            })}
            {!data.payouts.length && <tr><td colSpan={9} style={{ padding: 20, color: C.muted }}>Выплат пока нет.</td></tr>}
          </tbody>
        </table>
      </div>

      {data.spends.length > 0 && <>
        <h2 style={{ fontSize: 16, margin: "0 0 10px" }}>Потрачено из конвертов</h2>
        <div style={{ ...box, padding: 0, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}><tbody>
            {data.spends.map((s) => (
              <tr key={s.id}>
                <td style={{ ...td, ...left }}>{ddmmyy(s.date)}</td><td style={{ ...td, ...left }}>{labelOf[s.envelope]}</td>
                <td style={{ ...td, ...left, whiteSpace: "normal", width: "60%" }}>{s.note || "—"}</td><td style={{ ...td, fontWeight: 600 }}>{rub(s.amount)}</td>
                <td style={td}><button style={link} disabled={busy} onClick={() => confirm("Удалить эту трату?") && post({ action: "spend_delete", id: s.id })}>удалить</button></td>
              </tr>
            ))}
          </tbody></table>
        </div>
      </>}
    </div>
  );
}
