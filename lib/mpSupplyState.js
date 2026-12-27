// lib/mpSupplyState.js — двухэтапное списание с ФФ по поставкам на МП (21.12.2026, спека
// docs/superpowers/specs/2026-12-21-ff-two-stage-writeoff-design.md). Чистое ядро, БД не трогает.
// Строка поставки (товар × размер) → состояние и штуки:
//   planned   — не списано (черновик/слот, нет ни сигнала МП, ни ручной отметки);
//   shipped   — едет: ручная отметка «Отгружено» или Ozon «принято на транзитном / в пути» — ПРЕДВАРИТЕЛЬНО;
//   accepting — МП работает с товаром (WB: разгружено/принято/фактический склад/статус 4 или 6, принятое ещё не
//               в продаже; Ozon: приёмка на складе хранения) — ПРЕДВАРИТЕЛЬНО;
//   accepted  — ОКОНЧАТЕЛЬНО: WB — поступило в продажу, Ozon — приёмка завершена (заявленное: принятого API нет);
//   cancelled — удалена/отменена/просрочена: 0, товар на ФФ (даже при ручной отметке).
// Недостача (принято меньше заявленного) на ФФ не возвращается — отдельной цифрой (решение владельца 21.12.2026).
import { addDays, normLabel } from "./purchaseItems.js";

export const READY_DAYS = 14; // WB: принятое, но не «в продаже» через столько дней после приёмки — считаем окончательным
export const STUCK_DAYS = 14; // предварительно списано дольше — «зависла»
const WB_SIGNAL_STATUSES = new Set(["4", "6"]); // идёт приёмка, отгружено на воротах
export const OZ_FINAL_STATES = new Set(["COMPLETED", "REPORTS_CONFIRMATION_AWAITING", "REPORT_REJECTED"]);
const OZ_MOVING_STATES = new Set(["ACCEPTED_AT_SUPPLY_WAREHOUSE", "IN_TRANSIT"]);
const OZ_ACCEPTING_STATES = new Set(["ACCEPTANCE_AT_STORAGE_WAREHOUSE"]);
export const OZ_CANCELLED_STATES = new Set(["CANCELLED", "REJECTED_AT_SUPPLY_WAREHOUSE", "OVERDUE"]);

const n = (v) => Math.max(0, Number(v) || 0);
const day = (v) => (v ? String(v).slice(0, 10) : null);

// it: { platform:'wb', status, declared, accepted (quantity — после factDate), acceptedLive, unloading, readyForSale,
//       factDate, actualWarehouseId, deleted, shippedAt }
export function classifyWbItem(it, { today }) {
  const declared = n(it.declared);
  if (it.deleted) return { state: "cancelled", provisional: 0, final: 0, shortage: 0 };
  if (String(it.status) === "5" && it.factDate) {
    const acc = it.accepted != null ? n(it.accepted) : it.acceptedLive != null ? n(it.acceptedLive) : declared;
    const old = addDays(day(it.factDate), READY_DAYS) < today;
    const final = it.readyForSale == null || old ? acc : Math.min(n(it.readyForSale), acc);
    const provisional = acc - final;
    return { state: provisional > 0 ? "accepting" : "accepted", provisional, final, shortage: Math.max(0, declared - acc) };
  }
  const signal = WB_SIGNAL_STATUSES.has(String(it.status)) || n(it.unloading) > 0 || n(it.acceptedLive) > 0
    || it.actualWarehouseId != null;
  if (signal) return { state: "accepting", provisional: declared, final: 0, shortage: 0 };
  if (it.shippedAt) return { state: "shipped", provisional: declared, final: 0, shortage: 0 };
  return { state: "planned", provisional: 0, final: 0, shortage: 0 };
}

// it: { platform:'ozon', status (state заказа), declared, accepted (qty_accepted, обычно null), shippedAt }
export function classifyOzonItem(it) {
  const declared = n(it.declared);
  const st = String(it.status || "");
  if (OZ_CANCELLED_STATES.has(st)) return { state: "cancelled", provisional: 0, final: 0, shortage: 0 };
  if (OZ_FINAL_STATES.has(st)) {
    const acc = it.accepted != null ? n(it.accepted) : declared;
    return { state: "accepted", provisional: 0, final: acc, shortage: Math.max(0, declared - acc) };
  }
  if (OZ_ACCEPTING_STATES.has(st)) return { state: "accepting", provisional: declared, final: 0, shortage: 0 };
  if (OZ_MOVING_STATES.has(st) || it.shippedAt) return { state: "shipped", provisional: declared, final: 0, shortage: 0 };
  return { state: "planned", provisional: 0, final: 0, shortage: 0 };
}

export function classifyItem(it, opts) {
  return it.platform === "wb" ? classifyWbItem(it, opts) : classifyOzonItem(it);
}

// Σ по размерам и площадкам: { wb: {provisional, final, shortage}, ozon: {…} } — Map(normLabel(размер) → шт).
export function sumSupplyBySize(items, { today }) {
  const out = {};
  for (const p of ["wb", "ozon"]) out[p] = { provisional: new Map(), final: new Map(), shortage: new Map() };
  for (const it of items) {
    const c = classifyItem(it, { today });
    const k = normLabel(it.size);
    const o = out[it.platform];
    if (!o) continue;
    for (const f of ["provisional", "final", "shortage"]) if (c[f]) o[f].set(k, (o[f].get(k) || 0) + c[f]);
  }
  return out;
}

// Ушло с ФФ по размеру (предварительно + окончательно + недостача) — для «На ФФ ≈».
export function outBySize(sum) {
  const m = new Map();
  for (const p of ["wb", "ozon"]) for (const f of ["provisional", "final", "shortage"])
    for (const [k, q] of sum[p][f]) m.set(k, (m.get(k) || 0) + q);
  return m;
}

// Поставка целиком (строки одной поставки): состояние = самое отстающее из живых строк, «зависла», «отмечена, но отменена».
const ORDER = ["planned", "shipped", "accepting", "accepted"];
export function supplySummary(rows, { today }) {
  const first = rows[0] || {};
  const cls = rows.map((r) => ({ ...classifyItem(r, { today }), declared: n(r.declared) }));
  const live = cls.filter((c) => c.state !== "cancelled");
  const state = live.length ? ORDER[Math.min(...live.map((c) => ORDER.indexOf(c.state)))] : "cancelled";
  const sum = (f) => cls.reduce((s, c) => s + (c[f] || 0), 0);
  const provisional = sum("provisional");
  const start = day(first.shippedAt) || day(first.supplyDate) || day(first.createdAt);
  const stuck = provisional > 0 && !!start && addDays(start, STUCK_DAYS) < today;
  return {
    state, declared: sum("declared"), provisional, final: sum("final"), shortage: sum("shortage"), stuck,
    markedButCancelled: state === "cancelled" && !!first.shippedAt,
  };
}
