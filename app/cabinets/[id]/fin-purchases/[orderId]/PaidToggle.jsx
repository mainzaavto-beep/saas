"use client";
import { C, soft } from "@/lib/palette.js";
import { btn } from "./styles";

// Статус строки платёжного календаря + переключатель «оплачено» прямо в заказе (21.11.2026).
// m — строка ДДС заказа ({source_ref, status, paid_at, amount}) или undefined (сумма не заполнена).
export default function PaidToggle({ m, refKey, post, busy, canEdit }) {
  if (!m) return <span style={{ color: C.faint, fontSize: 12 }}>—</span>;
  const paid = m.status === "paid";
  const label = paid ? `✓ Оплачено${m.paid_at ? ` ${m.paid_at.slice(8, 10)}.${m.paid_at.slice(5, 7)}` : ""}` : "Не оплачено";
  const style = {
    ...btn, fontSize: 12, padding: "3px 10px", whiteSpace: "nowrap",
    background: paid ? soft("pos", 16) : soft("warn", 14),
    borderColor: paid ? C.pos : C.warn, color: paid ? C.pos : C.ink,
  };
  if (!canEdit) return <span style={{ ...style, cursor: "default" }}>{label}</span>;
  return (
    <button style={style} disabled={busy}
      title={paid ? "Снять отметку «оплачено»" : "Отметить оплаченным (то же, что в платёжном календаре)"}
      onClick={() => {
        if (paid && !confirm("Снять отметку «оплачено»? Платёж вернётся в план календаря.")) return;
        post("dds_paid", { ref: refKey, paid: !paid });
      }}>{label}</button>
  );
}
