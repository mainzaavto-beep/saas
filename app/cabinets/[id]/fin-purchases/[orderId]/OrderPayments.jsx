"use client";
import { C, soft } from "@/lib/palette.js";
import { useState } from "react";
import { PAY_KIND_LABELS, PAID_LOCK_MSG } from "@/lib/purchaseOrders.js";
import { inp, btn } from "./styles";
import PaidToggle from "./PaidToggle";

const nf2 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const EMPTY = { kind: "prepay", currency: "cny", amount: "", rate: "", plan_date: "" };

// Оплаты заказа: каждая — строка календаря. Статус «оплачено» — из ДДС; с 21.11.2026 отмечается и здесь
// (кнопка PaidToggle → action dds_paid → markPaid/unmarkPaid, те же, что в календаре).
export default function OrderPayments({ d, post, busy, canEdit }) {
  const [add, setAdd] = useState(EMPTY);
  const ddsBy = new Map(d.dds.map((x) => [x.source_ref, x]));
  const set = (k) => (e) => setAdd({ ...add, [k]: e.target.value, ...(k === "kind" && e.target.value !== "other" ? { currency: "cny" } : {}) });
  // locked — строка уже оплачена в ДДС: сумму/курс не правим (сервер всё равно ответит 400).
  const field = (p, k, w, type = "text", locked = false) => (
    <input key={`${k}:${p[k] ?? ""}`} type={type} defaultValue={p[k] ?? ""} disabled={!canEdit || busy || locked} style={{ ...inp, width: w }}
      title={locked ? PAID_LOCK_MSG : undefined}
      onBlur={(e) => { if (e.target.value !== String(p[k] ?? "")) post("pay_update", { id: p.id, [k]: e.target.value }); }} />
  );
  // Статус по оплатам: товар (¥) — оплачено / запланировано / ещё не внесено; ₽ — по строкам календаря.
  const ref = (p) => `order:${d.order.id}:pay:${p.id}`;
  let paidCny = 0, planCny = 0, paidRub = 0, planRub = 0;
  for (const p of d.payments) {
    const m = ddsBy.get(ref(p));
    const isPaid = m?.status === "paid";
    if (p.kind !== "other" && p.currency === "cny") { if (isPaid) paidCny += Number(p.amount) || 0; else planCny += Number(p.amount) || 0; }
    if (m) { if (isPaid) paidRub += Number(m.amount) || 0; else planRub += Number(m.amount) || 0; }
  }
  const totalCny = d.calc.totalCny || 0;
  const pct = totalCny > 0 ? Math.min(100, (paidCny / totalCny) * 100) : 0;
  const state = totalCny > 0 && paidCny >= totalCny - 0.005 ? ["Оплачен полностью", "pos"]
    : paidCny > 0 ? ["Оплачен частично", "warn"] : ["Не оплачен", "neg"];
  return (
    <section style={{ marginBottom: 22 }}>
      <h2 style={{ fontSize: 16, margin: "0 0 8px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        Оплаты
        <span style={{ fontSize: 12, fontWeight: 600, padding: "2px 10px", borderRadius: 10, background: soft(state[1], 18), color: C[state[1]] }}>{state[0]}</span>
      </h2>
      <div style={{ fontSize: 13, color: C.muted, marginBottom: 8, maxWidth: 640 }}>
        <div style={{ height: 6, borderRadius: 3, background: soft("line", 60), overflow: "hidden", marginBottom: 6 }}>
          <div style={{ width: `${pct}%`, height: "100%", background: C.pos }} />
        </div>
        Товар: оплачено <b style={{ color: C.ink }}>{nf2.format(paidCny)} ¥</b> из {nf2.format(totalCny)} ¥
        {planCny > 0 && <> · запланировано {nf2.format(planCny)} ¥</>}
        {d.calc.remainingCny > 0 && <> · ещё не внесено в оплаты {nf2.format(d.calc.remainingCny)} ¥</>}
        <br />В рублях по календарю: оплачено {nf2.format(paidRub)} ₽ · к оплате {nf2.format(planRub)} ₽
      </div>
      <table style={{ borderCollapse: "collapse", fontSize: 13 }}>
        <thead><tr style={{ color: C.muted, textAlign: "left" }}>
          <th style={{ padding: 6 }}>Вид</th><th style={{ padding: 6 }}>Сумма</th><th style={{ padding: 6 }}>Валюта</th>
          <th style={{ padding: 6 }}>Курс</th><th style={{ padding: 6 }}>Дата</th><th style={{ padding: 6 }}>Статус</th><th />
        </tr></thead>
        <tbody>
          {d.payments.map((p) => {
            const m = ddsBy.get(`order:${d.order.id}:pay:${p.id}`);
            const locked = m?.status === "paid";
            return (
              <tr key={p.id} style={{ borderTop: `1px solid ${soft("line", 50)}` }}>
                <td style={{ padding: 6 }}>{PAY_KIND_LABELS[p.kind]}</td>
                <td style={{ padding: 6 }} title={locked ? PAID_LOCK_MSG : undefined}>{field(p, "amount", 90, "text", locked)}</td>
                <td style={{ padding: 6 }}>{p.currency === "rub" ? "₽" : "¥"}</td>
                <td style={{ padding: 6 }} title={locked ? PAID_LOCK_MSG : undefined}>{p.currency === "cny" ? field(p, "rate", 70, "text", locked) : "—"}</td>
                <td style={{ padding: 6 }}>{field(p, "plan_date", 140, "date")}</td>
                <td style={{ padding: 6 }}><PaidToggle m={m} refKey={ref(p)} post={post} busy={busy} canEdit={canEdit}
                  accounts={d.balanceAccounts} move={(d.cashMoves || []).find((x) => x.source_ref === ref(p))} /></td>
                <td style={{ padding: 6 }} title={locked ? PAID_LOCK_MSG : undefined}>{canEdit && <button style={btn} disabled={busy || locked} title={locked ? PAID_LOCK_MSG : undefined} onClick={() => confirm("Удалить оплату?") && post("pay_delete", { id: p.id })}>✕</button>}</td>
              </tr>
            );
          })}
          {canEdit && (
            <tr style={{ borderTop: `1px solid ${soft("line", 50)}` }}>
              <td style={{ padding: 6 }}><select value={add.kind} onChange={set("kind")} style={inp}>{Object.entries(PAY_KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
              <td style={{ padding: 6 }}><input value={add.amount} onChange={set("amount")} style={{ ...inp, width: 90 }} /></td>
              <td style={{ padding: 6 }}>
                <select value={add.currency} onChange={set("currency")} disabled={add.kind !== "other"} style={inp}><option value="cny">¥</option><option value="rub">₽</option></select>
              </td>
              <td style={{ padding: 6 }}><input value={add.rate} onChange={set("rate")} disabled={add.currency === "rub"} style={{ ...inp, width: 70 }} /></td>
              <td style={{ padding: 6 }}><input type="date" value={add.plan_date} onChange={set("plan_date")} style={inp} /></td>
              <td colSpan={2} style={{ padding: 6 }}><button style={{ ...btn, borderColor: C.accent }} disabled={busy}
                onClick={async () => { if (await post("pay_add", add)) setAdd(EMPTY); }}>+ Оплата</button></td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
