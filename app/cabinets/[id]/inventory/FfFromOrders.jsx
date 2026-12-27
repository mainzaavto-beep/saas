"use client";
// «На ФФ из закупок ≈» (02.12.2026, спека docs/superpowers/specs/2026-12-02-ff-stock-from-receipts-design.md).
// Принято по «✓ Учтено» на «Доставлено на склад» − ушло поставками WB/Ozon. Расчёт на сервере
// (GET /api/cabinets/[id]/inventory/ff-orders), та же цифра, что «На ФФ ≈» в «Честном знаке».
// 21.12.2026 — двухэтапное списание (спека docs/superpowers/specs/2026-12-21-ff-two-stage-writeoff-design.md): колонки
// «Едет на МП» / «Принято WB/Ozon» / «Недостача» и список «Поставки на МП» с ручной отметкой «Отгружено» (owner/manager).
import { useEffect, useState, Fragment } from "react";
import Link from "next/link";
import { C, soft } from "@/lib/palette.js";

const nf = new Intl.NumberFormat("ru-RU");
const n0 = (v) => (v == null ? "—" : nf.format(v));
const th = { textAlign: "right", padding: "6px 10px", fontSize: 12, color: C.muted, fontWeight: 500, borderBottom: `1px solid ${C.line}`, whiteSpace: "nowrap" };
const td = { textAlign: "right", padding: "6px 10px", fontSize: 13, borderBottom: `1px solid ${soft("line", 50)}`, whiteSpace: "nowrap" };

export function FfFromOrders({ cabinetId }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(() => new Set());
  const [showEmpty, setShowEmpty] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    fetch(`/api/cabinets/${cabinetId}/inventory/ff-orders`)
      .then(async (r) => {
        const j = await r.json().catch((e) => { console.error("ff-orders: ответ не JSON", e); return null; });
        if (!j) throw new Error(`HTTP ${r.status}: ответ не JSON`);
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        setData(j);
      })
      .catch((e) => { console.error("ff-orders:", e); setErr(e.message); });
  }, [cabinetId, reload]);

  const toggle = (id) => setOpen((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const models = (data?.models || []).filter((m) => showEmpty || m.ff > 0);
  const hidden = (data?.models || []).length - models.length;
  const t = data?.totals;

  return (
    <section style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px", marginBottom: 18 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap", marginBottom: 6 }}>
        <h2 style={{ fontSize: 16, margin: 0 }}>На ФФ из закупок ≈</h2>
        {t && <span style={{ fontSize: 13, color: C.muted }}>на ФФ ≈ <b style={{ color: C.ink }}>{n0(t.ff)}</b> шт из принятых {n0(t.accepted)}
          {t.transit > 0 && <> · едет на МП <b style={{ color: C.warn }}>{n0(t.transit)}</b></>}</span>}
        <label style={{ marginLeft: "auto", fontSize: 12, color: C.muted, display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={showEmpty} onChange={(e) => setShowEmpty(e.target.checked)} />
          показать закончившиеся{hidden > 0 && !showEmpty ? ` (${hidden})` : ""}
        </label>
      </div>
      <div style={{ fontSize: 12, color: C.muted, marginBottom: 10, lineHeight: 1.45 }}>
        Принято по «✓ Учтено» на «Доставлено на склад» минус ушедшее поставками на WB/Ozon после первой приёмки модели.
        Списание в два этапа: <b>предварительно</b> («Едет на МП») — по отметке «Отгружено» в списке поставок ниже или как
        только маркетплейс начал приёмку; <b>окончательно</b> — WB: поступило в продажу, Ozon: приёмка завершена.
        Отменённая или удалённая поставка возвращает товар на ФФ; принятое меньше отправленного — «Недостача», на ФФ не
        возвращается. Приблизительно: поставка с товаром не с этого ФФ тоже уменьшает остаток. Списание работает, только если
        к модели привязаны карточки на «<Link href={`/cabinets/${cabinetId}/supplier-articles`} style={{ color: C.accent }}>Справочнике артикулов</Link>».
      </div>

      {err && <div style={{ color: C.neg, fontSize: 13 }}>Не удалось загрузить: {err}</div>}
      {!data && !err && <div style={{ color: C.muted, fontSize: 13 }}>Загрузка…</div>}
      {data && !data.models?.length && <div style={{ color: C.muted, fontSize: 13 }}>Принятых отправок из «Закупок» пока нет.</div>}

      {models.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead>
              <tr>
                <th style={{ ...th, textAlign: "left" }}>Модель</th>
                <th style={th}>Принято на ФФ</th>
                <th style={th} title="Списано предварительно: отмечено «Отгружено» или маркетплейс ещё принимает">Едет на МП</th>
                <th style={th} title="WB: поступило в продажу">Принято WB</th>
                <th style={th} title="Ozon: приёмка завершена">Принято Ozon</th>
                <th style={th} title="Маркетплейс принял меньше, чем отправили">Недостача</th>
                <th style={th}>На ФФ ≈</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => {
                const isOpen = open.has(m.articleId);
                return (
                  <Fragment key={m.articleId}>
                    <tr onClick={() => toggle(m.articleId)} style={{ cursor: "pointer" }}>
                      <td style={{ ...td, textAlign: "left" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                          <span style={{ color: C.muted, width: 10 }}>{isOpen ? "▾" : "▸"}</span>
                          {m.photo
                            ? <img src={m.photo} alt="" style={{ width: 28, height: 28, objectFit: "cover", borderRadius: 4 }} />
                            : <span style={{ width: 28, height: 28, borderRadius: 4, background: soft("line", 40), display: "inline-block" }} />}
                          <b>{m.code}</b>
                          {m.name && m.name !== m.code && <span style={{ color: C.muted }}>{m.name}</span>}
                          {!m.hasCards && (
                            <span title="Без карточек WB/Ozon поставки на маркетплейс не видны — остаток не уменьшается"
                              style={{ fontSize: 11, padding: "1px 6px", borderRadius: 8, background: soft("warn", 18), color: C.warn }}>
                              нет карточек
                            </span>
                          )}
                        </span>
                      </td>
                      <td style={td}>{n0(m.accepted)}</td>
                      <td style={{ ...td, color: m.hasCards ? (m.transit ? C.warn : C.ink) : C.muted }}>{m.hasCards ? n0(m.transit) : "нет карточек"}</td>
                      <td style={{ ...td, color: m.hasCards ? C.ink : C.muted }}>{m.hasCards ? n0(m.toWb) : "—"}</td>
                      <td style={{ ...td, color: m.hasCards ? C.ink : C.muted }}>{m.hasCards ? n0(m.toOzon) : "—"}</td>
                      <td style={{ ...td, color: m.shortage ? C.neg : C.muted }}>{m.hasCards ? n0(m.shortage) : "—"}</td>
                      <td style={{ ...td, fontWeight: 600 }}>{n0(m.ff)}</td>
                    </tr>
                    {isOpen && m.sizes.map((s) => (
                      <tr key={`${m.articleId}:${s.size}`} style={{ background: soft("line", 12) }}>
                        <td style={{ ...td, textAlign: "left", paddingLeft: 56, color: C.muted }}>{s.size || "без размера"}</td>
                        <td style={td}>{n0(s.accepted)}</td>
                        <td style={td}>{n0(s.transit)}</td>
                        <td style={td}>{n0(s.toWb)}</td>
                        <td style={td}>{n0(s.toOzon)}</td>
                        <td style={td}>{n0(s.shortage)}</td>
                        <td style={td}>{n0(s.ff)}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td style={{ ...td, textAlign: "left", fontWeight: 600 }}>Итого</td>
                <td style={{ ...td, fontWeight: 600 }}>{n0(t.accepted)}</td>
                <td style={{ ...td, fontWeight: 600 }}>{n0(t.transit)}</td>
                <td style={{ ...td, fontWeight: 600 }}>{n0(t.toWb)}</td>
                <td style={{ ...td, fontWeight: 600 }}>{n0(t.toOzon)}</td>
                <td style={{ ...td, fontWeight: 600 }}>{n0(t.shortage)}</td>
                <td style={{ ...td, fontWeight: 600 }}>{n0(t.ff)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {data?.supplies && (
        <SupplyList cabinetId={cabinetId} supplies={data.supplies} canMark={data.role === "owner" || data.role === "manager"}
          onChanged={() => setReload((x) => x + 1)} />
      )}

      {data?.unmatched?.length > 0 && (
        <div style={{ marginTop: 12, fontSize: 13 }}>
          <div style={{ color: C.warn, marginBottom: 4 }}>
            Принято, но не сопоставлено с моделью справочника (в таблицу не вошло) — выберите модель в позиции заказа или
            заведите её на «Справочнике артикулов»:
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, color: C.muted }}>
            {data.unmatched.map((u, i) => (
              <li key={i}>{u.label}{u.variant ? ` · ${u.variant}` : ""} — {n0(u.qty)} шт</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ── Поставки на МП ────────────────────────────────────────────────────────────────────────────────────────────────
const WB_STATUS = { "1": "Не запланировано", "2": "Запланировано", "3": "Отгрузка разрешена", "4": "Идёт приёмка",
  "5": "Принято", "6": "Отгружено на воротах", deleted: "Удалена у WB" };
const OZ_STATUS = { DATA_FILLING: "Заполнение данных", READY_TO_SUPPLY: "Готова к отгрузке",
  ACCEPTED_AT_SUPPLY_WAREHOUSE: "Принята на точке отгрузки", IN_TRANSIT: "В пути", ACCEPTANCE_AT_STORAGE_WAREHOUSE: "Приёмка на складе",
  REPORTS_CONFIRMATION_AWAITING: "Согласование актов", REPORT_REJECTED: "Спор по актам", COMPLETED: "Завершена",
  REJECTED_AT_SUPPLY_WAREHOUSE: "Отказано в приёмке", CANCELLED: "Отменена", OVERDUE: "Просрочена" };
const STATE = { planned: ["Не списано", "muted"], shipped: ["Едет", "warn"], accepting: ["Принимается", "warn"],
  accepted: ["Принято", "pos"], cancelled: ["Отменена", "neg"] };
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "—");

function SupplyList({ cabinetId, supplies, canMark, onChanged }) {
  const [busy, setBusy] = useState(null);
  const [showDone, setShowDone] = useState(false);
  const [err, setErr] = useState(null);
  const all = supplies.list || [];
  const rows = all.filter((x) => showDone || x.state !== "accepted");
  const doneCount = all.length - all.filter((x) => x.state !== "accepted").length;

  const mark = async (s, ship) => {
    const key = `${s.platform}:${s.supplyId}`;
    setBusy(key); setErr(null);
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/inventory/ff-orders`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: ship ? "ship" : "unship", platform: s.platform, supplyId: s.supplyId }),
      });
      const j = await r.json().catch((e) => { console.error("ff-orders POST: ответ не JSON", e); return null; });
      if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      onChanged();
    } catch (e) {
      console.error("ff-orders POST:", e);
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ marginTop: 16 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap", marginBottom: 6 }}>
        <h3 style={{ fontSize: 14, margin: 0 }}>Поставки на МП (90 дн)</h3>
        <span style={{ fontSize: 12, color: C.muted }}>
          «Отгружено» — списать с ФФ предварительно, пока маркетплейс не начал приёмку
          {supplies.cancelledHidden > 0 ? ` · отменённых скрыто: ${supplies.cancelledHidden}` : ""}
        </span>
        <label style={{ marginLeft: "auto", fontSize: 12, color: C.muted, display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
          показать принятые{doneCount > 0 && !showDone ? ` (${doneCount})` : ""}
        </label>
      </div>
      {err && <div style={{ color: C.neg, fontSize: 13, marginBottom: 6 }}>Не удалось: {err}</div>}
      {!rows.length ? <div style={{ color: C.muted, fontSize: 13 }}>Незавершённых поставок с моделями справочника нет.</div> : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead>
              <tr>
                <th style={{ ...th, textAlign: "left" }}>Поставка</th>
                <th style={{ ...th, textAlign: "left" }}>Склад</th>
                <th style={th}>Слот</th>
                <th style={{ ...th, textAlign: "left" }}>Статус МП</th>
                <th style={{ ...th, textAlign: "left" }}>Модели</th>
                <th style={th}>Шт</th>
                <th style={{ ...th, textAlign: "left" }}>Списание с ФФ</th>
                <th style={th}></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const key = `${s.platform}:${s.supplyId}`;
                const [label, tone] = STATE[s.state] || [s.state, "muted"];
                const statusText = s.platform === "wb" ? (WB_STATUS[s.status] || `статус ${s.status}`) : (OZ_STATUS[s.status] || s.status);
                const locked = s.state === "accepting" || s.state === "accepted";
                return (
                  <tr key={key} style={{ background: s.stuck || s.markedButCancelled ? soft("neg", 8) : undefined }}>
                    <td style={{ ...td, textAlign: "left" }}><b>{s.platform === "wb" ? "WB" : "Ozon"}</b> {s.number}</td>
                    <td style={{ ...td, textAlign: "left", color: C.muted }}>{s.warehouse || "—"}</td>
                    <td style={td}>{dmy(s.supplyDate)}</td>
                    <td style={{ ...td, textAlign: "left" }}>{statusText}</td>
                    <td style={{ ...td, textAlign: "left", whiteSpace: "normal", color: C.muted }}>
                      {s.models.map((m) => `${m.code} · ${nf.format(m.qty)}`).join(", ")}
                    </td>
                    <td style={td}>{n0(s.declared)}</td>
                    <td style={{ ...td, textAlign: "left" }}>
                      <span style={{ fontSize: 12, padding: "1px 8px", borderRadius: 8, background: soft(tone, 18), color: C[tone] }}>{label}</span>
                      {s.shortage > 0 && <span style={{ marginLeft: 6, fontSize: 12, color: C.neg }}>недостача {n0(s.shortage)}</span>}
                      {s.stuck && <span style={{ marginLeft: 6, fontSize: 12, color: C.neg }} title="Списано предварительно больше 14 дней назад, приёмки нет — проверьте поставку">зависла</span>}
                      {s.markedButCancelled && <span style={{ marginLeft: 6, fontSize: 12, color: C.neg }} title="Отмечена «Отгружено», но маркетплейс её отменил/удалил — товар считается на ФФ">отмечена, но отменена</span>}
                      {s.shippedAt && <span style={{ marginLeft: 6, fontSize: 11, color: C.muted }}>отгружено {dmy(s.shippedAt.slice(0, 10))}</span>}
                    </td>
                    <td style={td}>
                      {canMark && !locked && (s.shippedAt
                        ? <button disabled={busy === key} onClick={() => mark(s, false)} style={btn(false)}>Снять отметку</button>
                        : s.state !== "cancelled" && <button disabled={busy === key} onClick={() => mark(s, true)} style={btn(true)}>Отгружено</button>)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
const btn = (primary) => ({ fontSize: 12, padding: "3px 10px", borderRadius: 6, cursor: "pointer",
  border: `1px solid ${primary ? C.accent : C.line}`, background: primary ? soft("accent", 15) : "transparent", color: primary ? C.accent : C.muted });
