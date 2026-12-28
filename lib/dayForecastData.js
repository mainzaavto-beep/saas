// lib/dayForecastData.js — данные «Прогноза прибыли сегодня» (25.12.2026). Расчёт — lib/dayForecast.js.
// Все запросы строго последовательно: один PG-клиент на транзакцию withTenant (lib/db.js).
// Дни заказов — как во всей панели: substr(order_dt,1,10) (WB — местное время, Ozon — как отдаёт API),
// «сегодня» — по Москве.
import { DatabaseSync, tenantQuery } from "./db.js";
import { WB_COST_JOIN, OZON_COST_JOIN } from "./finItems.js";
import { wbAdTotal } from "./wbMetrics.js";
import { ozAdSpend } from "./ozonMetrics.js";
import { buildParams, forecastPlatform, calibration, marginPct, addDays, forecastDay, BUYOUT_DAYS, MATURE_DAYS } from "./dayForecast.js";

export const mskToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" });

const n = (x) => (x == null ? null : Number(x));

async function wbCohort(from, to) {
  const orders = await tenantQuery(
    `SELECT o.srid, o.nm_id, COALESCE(o.tech_size,'') AS size, o.order_dt, o.price_with_disc AS price,
            a.imt_id AS model, a.subject AS cat
     FROM tenant.wb_orders o
     LEFT JOIN tenant.wb_articles a ON a.cabinet_id = o.cabinet_id AND a.nm_id = o.nm_id
     WHERE substr(o.order_dt,1,10) BETWEEN $1 AND $2`, [from, to]);
  const rows = await tenantQuery(
    `SELECT c.srid, c.is_return, c.self_buyout, c.profit, c.cost, c.logistics, c.cost_value_retail,
            c.cost_value_withdisc AS revenue
     FROM tenant.wb_order_costs c
     JOIN tenant.wb_orders o ON o.cabinet_id = c.cabinet_id AND o.srid = c.srid
     WHERE substr(o.order_dt,1,10) BETWEEN $1 AND $2`, [from, to]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.srid)) by.set(r.srid, []);
    by.get(r.srid).push({ isReturn: r.is_return, selfBuyout: r.self_buyout, profit: r.profit, cost: r.cost,
      logistics: r.logistics, retail: r.cost_value_retail, revenue: r.revenue });
  }
  return orders.map((o) => ({
    sku: String(o.nm_id), size: o.size, model: o.model ? String(o.model) : null, cat: o.cat || null,
    date: String(o.order_dt).slice(0, 10), dt: String(o.order_dt), price: Number(o.price) || 0, qty: 1,
    rows: by.get(o.srid) || [],
  }));
}

const base2 = (pn) => pn.split("-").slice(0, 2).join("-");

async function ozCohort(from, to) {
  const orders = await tenantQuery(
    `SELECT o.posting_number, o.product_id, COALESCE(o.size,'') AS size, o.order_dt,
            COALESCE(o.price,0) * COALESCE(o.qty,1) AS price, COALESCE(o.qty,1) AS qty,
            p.model_id AS model, p.category AS cat
     FROM tenant.ozon_orders o
     LEFT JOIN tenant.ozon_products p ON p.cabinet_id = o.cabinet_id AND p.product_id = o.product_id
     WHERE substr(o.order_dt,1,10) BETWEEN $1 AND $2 AND o.product_id IS NOT NULL`, [from, to]);
  // Строки прибыли: 3-частный номер отправления либо его 2-частная база (склейка, контракт §1.5).
  const rows = await tenantQuery(
    `SELECT c.posting_number, c.product_id, c.is_return, c.self_buyout, c.profit, c.cost, c.logistics, c.cost_value_retail,
            c.cost_value_retail AS revenue
     FROM tenant.ozon_order_costs c
     WHERE c.posting_number IN (
       SELECT o.posting_number FROM tenant.ozon_orders o WHERE substr(o.order_dt,1,10) BETWEEN $1 AND $2
       UNION
       SELECT split_part(o.posting_number,'-',1) || '-' || split_part(o.posting_number,'-',2)
       FROM tenant.ozon_orders o WHERE substr(o.order_dt,1,10) BETWEEN $1 AND $2)`, [from, to]);
  const by = new Map();
  for (const r of rows) {
    const k = `${r.posting_number}|${r.product_id}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push({ isReturn: r.is_return, selfBuyout: r.self_buyout, profit: r.profit, cost: r.cost,
      logistics: r.logistics, retail: r.cost_value_retail, revenue: r.revenue });
  }
  const usedBase = new Set(); // 2-частная база — одному отправлению, не каждому сиблингу
  return orders.map((o) => {
    const own = by.get(`${o.posting_number}|${o.product_id}`) || [];
    const bk = `${base2(o.posting_number)}|${o.product_id}`;
    let extra = [];
    if (bk !== `${o.posting_number}|${o.product_id}` && by.has(bk) && !usedBase.has(bk)) { usedBase.add(bk); extra = by.get(bk); }
    return {
      sku: String(o.product_id), size: o.size, model: o.model ? String(o.model) : null, cat: o.cat || null,
      date: String(o.order_dt).slice(0, 10), dt: String(o.order_dt), price: Number(o.price) || 0, qty: Number(o.qty) || 1,
      rows: [...own, ...extra],
    };
  });
}

async function wbDayOrders(day) {
  return (await tenantQuery(
    `SELECT o.srid AS key, o.nm_id, COALESCE(o.tech_size,'') AS size, o.order_dt, o.price_with_disc AS price,
            o.is_cancel, a.imt_id AS model, a.subject AS cat, a.name, o.supplier_article AS article, co.cost
     FROM tenant.wb_orders o
     LEFT JOIN tenant.wb_articles a ON a.cabinet_id = o.cabinet_id AND a.nm_id = o.nm_id
     ${WB_COST_JOIN("co", "o.nm_id", "o.order_dt")}
     WHERE substr(o.order_dt,1,10) = $1
     ORDER BY o.order_dt`, [day])).map((o) => ({
    key: o.key, sku: String(o.nm_id), size: o.size, model: o.model ? String(o.model) : null, cat: o.cat || null,
    dt: String(o.order_dt), price: Number(o.price) || 0, qty: 1, cancelled: Number(o.is_cancel) === 1,
    cost: n(o.cost), name: o.name || o.article || String(o.nm_id), article: o.article || null,
  }));
}

async function ozDayOrders(day) {
  return (await tenantQuery(
    `SELECT o.posting_number AS key, o.product_id, COALESCE(o.size,'') AS size, o.order_dt,
            COALESCE(o.price,0) * COALESCE(o.qty,1) AS price, COALESCE(o.qty,1) AS qty, o.is_cancel,
            p.model_id AS model, p.category AS cat, p.name, p.offer_id AS article, co.cost
     FROM tenant.ozon_orders o
     LEFT JOIN tenant.ozon_products p ON p.cabinet_id = o.cabinet_id AND p.product_id = o.product_id
     ${OZON_COST_JOIN("co", "o.product_id", "o.order_dt")}
     WHERE substr(o.order_dt,1,10) = $1 AND o.product_id IS NOT NULL
     ORDER BY o.order_dt`, [day])).map((o) => ({
    key: o.key, sku: String(o.product_id), size: o.size, model: o.model ? String(o.model) : null, cat: o.cat || null,
    dt: String(o.order_dt), price: Number(o.price) || 0, qty: Number(o.qty) || 1, cancelled: Number(o.is_cancel) === 1,
    cost: n(o.cost), name: o.name || o.article || String(o.product_id), article: o.article || null,
  }));
}

// Факт снимков: Σ итог заказов того дня, сделанных не позже последнего учтённого заказа снимка.
function factsFor(snaps, cohort) {
  const out = {};
  for (const s of snaps) {
    let sum = 0, any = false;
    for (const o of cohort) {
      if (o.date !== s.date || (s.lastDt && o.dt > s.lastDt)) continue;
      if (o.rows.some((x) => Number(x.selfBuyout) === 1)) continue;
      sum += o.rows.reduce((a, x) => a + (Number(x.profit) || 0), 0); any = true;
    }
    if (any) out[s.date] = sum;
  }
  return out;
}

async function saveSnapshot(today, platform, f, lastDt) {
  await tenantQuery(
    `INSERT INTO tenant.day_profit_forecast
       (cabinet_id, forecast_date, platform, computed_at, last_order_dt, orders, raw, tax, ads, profit, sd)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, now(), $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (cabinet_id, forecast_date, platform) DO UPDATE SET
       computed_at = now(), last_order_dt = EXCLUDED.last_order_dt, orders = EXCLUDED.orders, raw = EXCLUDED.raw,
       tax = EXCLUDED.tax, ads = EXCLUDED.ads, profit = EXCLUDED.profit, sd = EXCLUDED.sd`,
    [today, platform, lastDt, f.orders, f.raw, f.tax, f.ads, f.profit, f.sd]);
}

/** Прогноз дня по площадкам кабинета. day — 'today' | 'yesterday' (26.12.2026): вчера — тот же метод и окна
 *  истории, отсчитанные от вчера, все заказы дня с уже пришедшими отменами. shopTax — cabinet.shopTax из
 *  withCabinet; save — писать снимок (только за сегодня: задним числом снимки не пересчитываем). */
export async function loadDayForecast({ shopTax = {}, marketplaces = ["wb", "ozon"], save = true, day: dayParam = "today" } = {}) {
  const today = mskToday();
  const day = forecastDay(dayParam, today);
  const isToday = day === today;
  const from = addDays(day, -BUYOUT_DAYS);
  const to = addDays(day, -MATURE_DAYS);
  const out = { today, day, generatedAt: new Date().toISOString(), platforms: {} };
  for (const pl of ["wb", "ozon"]) {
    if (!marketplaces.includes(pl)) continue;
    const cohort = pl === "wb" ? await wbCohort(from, to) : await ozCohort(from, to);
    if (!cohort.length) continue;
    const P = buildParams(cohort, day);
    const orders = pl === "wb" ? await wbDayOrders(day) : await ozDayOrders(day);
    const db = new DatabaseSync(pl, { readOnly: true });
    const ads = pl === "wb" ? await wbAdTotal(db, { from: day, to: day }) : await ozAdSpend(db, { from: day, to: day });
    const f = forecastPlatform({ orders, P, ads, taxMode: shopTax[pl] || null });
    const lastDt = orders.length ? orders[orders.length - 1].dt : null;
    if (save && isToday && orders.length) await saveSnapshot(today, pl, f, lastDt);
    if (isToday) {
      const snaps = (await tenantQuery(
        `SELECT forecast_date::text AS date, raw, last_order_dt FROM tenant.day_profit_forecast
         WHERE platform = $1 AND forecast_date BETWEEN $2 AND $3`, [pl, from, to]))
        .map((r) => ({ date: r.date, raw: Number(r.raw), lastDt: r.last_order_dt }));
      f.calibration = calibration(snaps, factsFor(snaps, cohort), today);
    }
    f.lastOrderAt = lastDt;
    out.platforms[pl] = f;
  }
  const P = Object.values(out.platforms);
  out.total = {
    orders: P.reduce((s, x) => s + x.orders, 0),
    cancelled: P.reduce((s, x) => s + x.cancelled, 0),
    cancelledRub: Math.round(P.reduce((s, x) => s + x.cancelledRub, 0) * 100) / 100,
    ordersRub: Math.round(P.reduce((s, x) => s + x.ordersRub, 0) * 100) / 100,
    profit: Math.round(P.reduce((s, x) => s + x.profit, 0) * 100) / 100,
    revenue: Math.round(P.reduce((s, x) => s + x.revenue, 0) * 100) / 100,
    sd: Math.round(Math.sqrt(P.reduce((s, x) => s + x.sd ** 2, 0)) * 100) / 100,
  };
  out.total.margin = marginPct(out.total.profit, out.total.revenue);
  return out;
}
