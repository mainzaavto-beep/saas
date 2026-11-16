"use client";
import { C } from "@/lib/palette.js";
import { useState } from "react";
import { normLabel } from "@/lib/purchaseItems.js";

// Выбор модели справочника (внутренний артикул) для позиции заказа. models — items из GET supplier-articles.
// Поиск по внутреннему артикулу, названию модели и названиям у поставщиков.
export default function ModelPicker({ models, onPick, onCancel }) {
  const [q, setQ] = useState("");
  const t = normLabel(q);
  const found = (models || []).filter((m) => !t
    || [m.code, m.name, ...(m.aliases || []).map((a) => a.code)].some((s) => normLabel(s).includes(t))).slice(0, 50);
  return (
    <div style={{ padding: 8, border: `1px solid ${C.line}`, borderRadius: 8, background: C.surface, minWidth: 340 }}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Внутренний артикул, название, название у поставщика"
        style={{ padding: "5px 8px", borderRadius: 6, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, width: "100%" }} />
      <div style={{ maxHeight: 260, overflowY: "auto" }}>
        {!models?.length && <div style={{ color: C.muted, fontSize: 12, padding: 4 }}>Справочник пуст — заведите модели в «Справочнике артикулов».</div>}
        {models?.length > 0 && !found.length && <div style={{ color: C.muted, fontSize: 12, padding: 4 }}>Ничего не найдено</div>}
        {found.map((m) => (
          <div key={m.id} onClick={() => onPick(m)} style={{ padding: "4px 2px", cursor: "pointer", fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>
            {m.photo ? <img src={m.photo} alt="" style={{ width: 24, height: 24, objectFit: "cover", borderRadius: 4 }} />
              : <span style={{ width: 24, height: 24, borderRadius: 4, background: C.line, display: "inline-block" }} />}
            <b>{m.code}</b>
            {m.name && <span>{m.name}</span>}
            {m.aliases?.length > 0 && <span style={{ color: C.muted, fontSize: 12 }}>· {m.aliases.map((a) => a.code).join(", ")}</span>}
          </div>
        ))}
      </div>
      {onCancel && <button onClick={onCancel} style={{ marginTop: 6, fontSize: 12, background: "none", border: "none", color: C.muted, cursor: "pointer" }}>отмена</button>}
    </div>
  );
}
