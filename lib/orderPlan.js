// «План заказов»: чистое ядро (без БД). Спека docs/superpowers/specs/2026-11-20-order-plan-design.md, раздел «Расчёт».
// Ограничение (design limit): поступление внутри окна слота засчитывается целиком, даже если приезжает в конце окна.
// Данные по моделям готовит lib/orderPlanData.js; здесь — слоты заказов, дневная симуляция остатка и предложения.
import { addDays, todayMsk, mondayOf, compareSizes, PROD_DAYS_DEFAULT, DELIVERY_DAYS_DEFAULT } from "./purchaseItems.js";
import { splitByWeight } from "./purchaseNeed.js";

export const ORDER_PLAN_DEFAULTS = {
  cadence: 14, prodDays: PROD_DAYS_DEFAULT, deliveryDays: DELIVERY_DAYS_DEFAULT, safetyDays: 14,
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const clampInt = (v, lo, hi, def) => {
  const n = Math.round(Number(v));
  return v == null || v === "" || !Number.isFinite(n) ? def : Math.min(hi, Math.max(lo, n));
};
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

export function parseOrderPlanParams(searchParams, today = todayMsk()) {
  const get = (k) => (searchParams && typeof searchParams.get === "function" ? searchParams.get(k) : searchParams?.[k]);
  const D = ORDER_PLAN_DEFAULTS;
  const fo = get("firstOrder");
  // ближайший понедельник ≥ сегодня (сегодня — если сегодня понедельник)
  const monday = mondayOf(today) === today ? today : addDays(mondayOf(today), 7);
  return {
    cadence: clampInt(get("cadence"), 7, 60, D.cadence),
    prodDays: clampInt(get("prodDays"), 1, 180, D.prodDays),
    deliveryDays: clampInt(get("deliveryDays"), 1, 180, D.deliveryDays),
    safetyDays: clampInt(get("safetyDays"), 0, 90, D.safetyDays),
    firstOrder: typeof fo === "string" && ISO.test(fo) && fo >= today ? fo : monday,
  };
}

/** planRows [{period:'YYYY-MM', qty}] → Map<isoDay, qty>: месяц делится на дни поровну (дробно). */
export function dailyDemand(planRows) {
  const m = new Map();
  for (const r of planRows || []) {
    const p = String(r.period || "");
    if (!/^\d{4}-\d{2}$/.test(p)) continue;
    const y = +p.slice(0, 4), mo = +p.slice(5);
    const n = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const per = (Number(r.qty) || 0) / n;
    for (let d = 1; d <= n; d++) {
      const iso = `${p}-${String(d).padStart(2, "0")}`;
      m.set(iso, (m.get(iso) || 0) + per);
    }
  }
  return m;
}

export function splitBySizes(qty, sizeWeights) {
  if (!sizeWeights || sizeWeights.length === 0) return [{ variant: "", qty }];
  const ws = [...sizeWeights].sort((a, b) => compareSizes(a.variant, b.variant));
  const parts = splitByWeight(qty, ws.map((x) => x.weight));
  return ws.map((x, i) => ({ variant: x.variant, qty: parts[i] }));
}

const DUP_DAYS = 14;
function hasDup(incoming) {
  const pl = incoming.filter((x) => x.source === "plan"), or = incoming.filter((x) => x.source === "order");
  return pl.some((a) => or.some((b) => Math.abs(daysBetween(a.date, b.date)) <= DUP_DAYS));
}

export function buildOrderPlan({ models, params, today = todayMsk(), unmatched = [] }) {
  const { cadence, prodDays, deliveryDays, safetyDays, firstOrder } = params;
  const demands = models.map((m) => dailyDemand(m.demand));
  let lastDay = null;
  for (const d of demands) for (const k of d.keys()) if (!lastDay || k > lastDay) lastDay = k;

  const slots = [];
  if (lastDay) {
    for (let k = 0; ; k++) {
      const orderDt = addDays(firstOrder, k * cadence);
      const arrivalDt = addDays(orderDt, prodDays + deliveryDays);
      if (arrivalDt > lastDay) break;
      slots.push({ orderDt, arrivalDt, windowEnd: addDays(arrivalDt, cadence) });
    }
  }

  const rows = models.map((m, mi) => {
    const dem = demands[mi];
    const incoming = (m.incoming || []).map((x) => ({ ...x, date: x.date < today ? today : x.date }));
    const arr = new Map();
    for (const x of incoming) arr.set(x.date, (arr.get(x.date) || 0) + (Number(x.qty) || 0));
    const sumDem = (from, to) => { let s = 0; for (let d = from; d < to; d = addDays(d, 1)) s += dem.get(d) || 0; return s; };
    const sumInc = (from, to) => incoming.reduce((s, x) => (x.date >= from && x.date < to ? s + (Number(x.qty) || 0) : s), 0);

    const cells = [];
    let stock = Number(m.stockNow) || 0, loss = 0;
    const endDay = slots.length ? slots[slots.length - 1].arrivalDt : (lastDay && lastDay > today ? lastDay : today);
    const firstArrival = slots.length ? slots[0].arrivalDt : null;
    let k = 0;
    for (let d = today; d <= endDay; d = addDays(d, 1)) {
      if (k < slots.length && d === slots[k].arrivalDt) {
        const s = slots[k];
        const demandW = sumDem(s.arrivalDt, s.windowEnd);
        const safety = safetyDays * (demandW / cadence);
        const incW = sumInc(s.arrivalDt, s.windowEnd);
        const qty = Math.max(0, Math.ceil(demandW + safety - stock - incW - 1e-9));
        arr.set(d, (arr.get(d) || 0) + qty);
        cells.push({
          orderDt: s.orderDt, qty, sizes: splitBySizes(qty, m.sizeWeights),
          explain: { demand: demandW, safety, stockAtArrival: stock, incomingInWindow: incW },
        });
        k++;
      }
      const need = dem.get(d) || 0, have = stock + (arr.get(d) || 0);
      if ((!firstArrival || d < firstArrival) && have < need) loss += need - have;
      stock = Math.max(0, have - need);
    }

    const lossQty = Math.round(loss * 1e6) / 1e6;
    return {
      articleId: m.articleId, code: m.code, name: m.name, photo: m.photo, hasCards: m.hasCards,
      stockNow: m.stockNow, ffNew: m.ffNew,
      ...(m.lastSupplier !== undefined ? { lastSupplier: m.lastSupplier } : {}),
      incomingTotal: incoming.reduce((s, x) => s + (Number(x.qty) || 0), 0),
      deficit: lossQty > 0 ? { qty: Math.ceil(lossQty - 1e-9), until: firstArrival } : null,
      dupWarning: hasDup(m.incoming || []),
      cells,
    };
  });

  const bySlot = slots.map((_, i) => rows.reduce((s, r) => s + (r.cells[i]?.qty || 0), 0));
  return { slots, rows, totals: { bySlot }, unmatched };
}
