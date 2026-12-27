// «План заказов»: чистое ядро (без БД). Спека docs/superpowers/specs/2026-11-20-order-plan-design.md, раздел «Расчёт».
// Ограничение (design limit): поступление внутри окна слота засчитывается целиком, даже если приезжает в конце окна.
// Данные по моделям готовит lib/orderPlanData.js; здесь — слоты заказов, дневная симуляция остатка и предложения.
import { addDays, todayMsk, mondayOf, compareSizes, normLabel, PROD_DAYS_DEFAULT, DELIVERY_DAYS_DEFAULT } from "./purchaseItems.js";
import { splitByWeight } from "./purchaseNeed.js";
import { orderEntries } from "./productionPlan.js";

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

// «Возможно задвоено»: партия плана и заказ приезжают ближе половины шага заказов (строго). При шаге 14 партия
// k+1 приезжает ровно через 14 дней после заказа k — это обычный ритм, не задвоение.
export function hasDup(incoming, cadence = ORDER_PLAN_DEFAULTS.cadence) {
  const pl = incoming.filter((x) => x.source === "plan"), or = incoming.filter((x) => x.source === "order");
  return pl.some((a) => or.some((b) => Math.abs(daysBetween(a.date, b.date)) < cadence / 2));
}

/**
 * Строки «Товаров в закупке» (buildItems.rows) + записи партий плана → по моделям справочника:
 * per: Map(articleId → { incoming[{date,qty,source,variant}], arrived, ffStart, variants, last,
 *   arrivedBy/orderedBy/plannedBy: Map(normLabel(размер) → шт) — для «Честного знака» }) и unmatched[].
 * Черновики заказов не входят никуда (спека: «позиции живых не-черновых заказов»). Приёмка на ФФ — только части
 * в отправках со статусом 'accepted', количество — принятое (qty_accepted), иначе отправленное. «Прибыло, но не
 * принято» — ещё поступление (просроченная дата станет «сегодня» в ядре). entryLabel — маска подписи (сотрудники).
 */
// Остаток размера на ФФ ≈ = принято − ушло на МП, не меньше 0. Одна формула для «Честного знака» (loadMarkingNeed)
// и «На ФФ из закупок» (lib/ffFromOrders.js) — цифры не должны разойтись.
export const ffLeft = (accepted, shipped) => Math.max(0, (Number(accepted) || 0) - (Number(shipped) || 0));

export function aggregateSupply(rows = [], planEnts = [], { entryLabel = (e) => e.groupLabel } = {}) {
  const live = (rows || []).filter((r) => r.orderStatus !== "draft");
  const partById = new Map();
  for (const r of live) for (const pt of r.parts || []) partById.set(`o:${r.lineId}:${pt.rest ? "rest" : pt.shipmentId}`, pt);
  const entries = [...orderEntries(live), ...(planEnts || [])];
  const per = new Map();
  const perOf = (id) => {
    if (!per.has(id)) per.set(id, { incoming: [], arrived: 0, ffStart: null, variants: new Map(), last: null,
      arrivedBy: new Map(), orderedBy: new Map(), plannedBy: new Map() });
    return per.get(id);
  };
  const unBy = new Map();
  const unAccBy = new Map(); // принятое на ФФ без модели справочника (02.12.2026, блок «На ФФ из закупок» на /inventory)
  for (const e of entries) {
    const accepted = e.source === "order" && e.status === "accepted";
    const am = /^a:(\d+)$/.exec(e.groupKey || "");
    if (!am) {
      if (accepted) {
        const pt = partById.get(e.id);
        const acc = pt && pt.accepted != null ? Number(pt.accepted) || 0 : Number(e.qty) || 0;
        const label = entryLabel(e);
        const k = `${label}|${normLabel(e.variant)}`;
        const u = unAccBy.get(k) || { label, variant: e.variant || "", qty: 0 };
        u.qty += acc;
        unAccBy.set(k, u);
        continue;
      }
      const label = entryLabel(e);
      const k = `${e.source}|${label}`;
      const u = unBy.get(k) || { label, qty: 0, source: e.source };
      u.qty += Number(e.qty) || 0;
      unBy.set(k, u);
      continue;
    }
    const p = perOf(Number(am[1]));
    const sk = normLabel(e.variant);
    const bump = (m, q) => m.set(sk, (m.get(sk) || 0) + q);
    if (e.variant) {
      const vk = normLabel(e.variant);
      p.variants.set(vk, { variant: e.variant, qty: (p.variants.get(vk)?.qty || 0) + (Number(e.qty) || 0) });
    }
    if (e.source === "order") {
      if (!p.last || String(e.orderDt || "") > String(p.last.orderDt || "")
        || (e.orderDt === p.last.orderDt && Number(e.orderId) > Number(p.last.orderId))) p.last = e;
    }
    if (accepted) {
      const pt = partById.get(e.id);
      const acc = pt && pt.accepted != null ? Number(pt.accepted) || 0 : Number(e.qty) || 0;
      p.arrived += acc;
      bump(p.arrivedBy, acc);
      if (e.deliveryDt && (!p.ffStart || e.deliveryDt < p.ffStart)) p.ffStart = e.deliveryDt;
      continue;
    }
    bump(e.source === "plan" ? p.plannedBy : p.orderedBy, Number(e.qty) || 0);
    if (e.deliveryDt) p.incoming.push({ date: e.deliveryDt, qty: Number(e.qty) || 0, source: e.source, variant: e.variant || "" });
  }
  return {
    per,
    unmatched: [...unBy.values()].sort((a, b) => b.qty - a.qty),
    unmatchedAccepted: [...unAccBy.values()].sort((a, b) => b.qty - a.qty),
  };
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
    let stock = Number(m.stockNow) || 0, loss = 0, lossFrom = null, lossTo = null;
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
      if ((!firstArrival || d < firstArrival) && need - have > 1e-9) {
        loss += need - have;
        if (!lossFrom) lossFrom = d;
        lossTo = d;
      }
      stock = Math.max(0, have - need);
    }

    const lossQty = Math.round(loss * 1e6) / 1e6;
    return {
      articleId: m.articleId, code: m.code, name: m.name, photo: m.photo, hasCards: m.hasCards,
      stockNow: m.stockNow, ffNew: m.ffNew,
      ...(m.stockMp !== undefined ? { stockMp: m.stockMp, stockFf: m.stockFf } : {}),
      ...(m.lastSupplier !== undefined ? { lastSupplier: m.lastSupplier } : {}),
      incomingTotal: incoming.reduce((s, x) => s + (Number(x.qty) || 0), 0),
      // дефицит — первый и последний день с потерями (до первого достижимого приезда)
      deficit: lossQty > 0 ? { qty: Math.ceil(lossQty - 1e-9), from: lossFrom, to: lossTo } : null,
      dupWarning: hasDup(m.incoming || [], cadence),
      cells,
    };
  });

  const bySlot = slots.map((_, i) => rows.reduce((s, r) => s + (r.cells[i]?.qty || 0), 0));
  return { slots, rows, totals: { bySlot }, unmatched };
}

// ── Сценарий «год как 1-й квартал» (27.11.2026, решение владельца: вариант 1) ─────────────────────────────────────
// Вторая страница «Плана заказов» (/order-plan-year): спрос модели на год YEAR = план продаж января–марта как есть,
// апрель–декабрь = мартовское число модели (темп конца квартала; новинки февраля — полным числом). Реальный план
// после марта в сценарии не участвует. Месяцы до января YEAR (декабрь прошлого года) — как в плане: от них зависит
// остаток к январю. Март 0 / нет — модель после марта не продаётся.
export const YEAR_SCENARIO = 2027;

export function yearScenarioDemand(demand = [], year = YEAR_SCENARIO) {
  const y = String(year), mar = `${y}-03`;
  const out = [];
  let base = 0;
  for (const r of demand || []) {
    const p = String(r.period || "");
    if (p <= mar) out.push({ period: p, qty: Number(r.qty) || 0 });
    if (p === mar) base += Number(r.qty) || 0;
  }
  if (base > 0) for (let m = 4; m <= 12; m++) out.push({ period: `${y}-${String(m).padStart(2, "0")}`, qty: base });
  return out.sort((a, b) => a.period.localeCompare(b.period));
}
