"use client";
import { useState } from "react";
import { C, soft } from "@/lib/palette.js";
import { btn, inp } from "./styles";

const LS_KEY = "saas.balancePayAccount";
const keyOf = (a) => `${a.subject}|${a.account_name}`;
function lastAccount(accounts) {
  let saved = null;
  try { saved = localStorage.getItem(LS_KEY); } catch {}
  if (saved === "") return "";
  if (saved && accounts.some((a) => keyOf(a) === saved)) return saved;
  const cargo = accounts.find((a) => /карго/i.test(a.account_name));
  return cargo ? keyOf(cargo) : "";
}

// Статус строки платёжного календаря + переключатель «оплачено» прямо в заказе (21.11.2026).
// m — строка ДДС заказа ({source_ref, status, paid_at, amount}) или undefined (сумма не заполнена).
// accounts — счета «Баланса» (только владельцу): при отметке спрашиваем, с какого счёта ушли деньги, и
// сервер уменьшает его в снапшоте на сегодня; move — действующее списание по этому платежу.
export default function PaidToggle({ m, refKey, post, busy, canEdit, accounts, move }) {
  const [pick, setPick] = useState(null); // null — закрыто; иначе ключ выбранного счёта ("" — не списывать)
  if (!m) return <span style={{ color: C.faint, fontSize: 12 }}>—</span>;
  const paid = m.status === "paid";
  const date = m.paid_at ? ` ${m.paid_at.slice(8, 10)}.${m.paid_at.slice(5, 7)}` : "";
  const label = paid ? `✓ Оплачено${date}${move ? ` · с «${move.account_name}»` : ""}` : "Не оплачено";
  const style = {
    ...btn, fontSize: 12, padding: "3px 10px", whiteSpace: "nowrap",
    background: paid ? soft("pos", 16) : soft("warn", 14),
    borderColor: paid ? C.pos : C.warn, color: paid ? C.pos : C.ink,
  };
  if (!canEdit) return <span style={{ ...style, cursor: "default" }}>{label}</span>;

  if (pick !== null) {
    const confirmPay = async () => {
      try { localStorage.setItem(LS_KEY, pick); } catch {}
      const a = accounts.find((x) => keyOf(x) === pick);
      const okd = await post("dds_paid", { ref: refKey, paid: true, ...(a ? { account: { subject: a.subject, account_name: a.account_name } } : {}) });
      if (okd) setPick(null);
    };
    return (
      <span style={{ display: "inline-flex", gap: 4, alignItems: "center", whiteSpace: "nowrap" }}>
        <select value={pick} onChange={(e) => setPick(e.target.value)} style={{ ...inp, fontSize: 12, padding: "3px 6px" }}
          title="С какого счёта «Баланса» ушли деньги — он уменьшится на сумму платежа">
          <option value="">не списывать со счёта</option>
          {accounts.map((a) => <option key={keyOf(a)} value={keyOf(a)}>с «{a.account_name}» ({a.subject === "ip" ? "ИП" : "физлицо"})</option>)}
        </select>
        <button style={{ ...btn, fontSize: 12, padding: "3px 8px", borderColor: C.pos }} disabled={busy} onClick={confirmPay}>✓ Оплачено</button>
        <button style={{ ...btn, fontSize: 12, padding: "3px 8px" }} disabled={busy} onClick={() => setPick(null)}>✕</button>
      </span>
    );
  }
  return (
    <button style={style} disabled={busy}
      title={paid
        ? `Снять отметку «оплачено»${move ? ` — ${Math.round(move.amount).toLocaleString("ru-RU")} ₽ вернутся на «${move.account_name}»` : ""}`
        : "Отметить оплаченным (то же, что в платёжном календаре)"}
      onClick={() => {
        if (paid) {
          if (!confirm(`Снять отметку «оплачено»? Платёж вернётся в план календаря${move ? `, деньги — на счёт «${move.account_name}»` : ""}.`)) return;
          post("dds_paid", { ref: refKey, paid: false });
        } else if (accounts?.length) setPick(lastAccount(accounts));
        else post("dds_paid", { ref: refKey, paid: true });
      }}>{label}</button>
  );
}
