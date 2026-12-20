// lib/wbDeliveryData.js — данные карты доставки WB (вызывается внутри withCabinet: tenantQuery, RLS).
// Снимок — tenant.wb_delivery_probe (миграция 094), точки — shared.wb_geo_points, факт «заказ → выкуп» —
// канон lib/geoMetrics.js wbSpeedByOkrug (FBO, 30 полных дней по вчера МСК) с тем же фильтром товара/размера.
// Расчёт — lib/wbDelivery.js. Спека docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md.
import { tenantQuery, query, DatabaseSync } from "./db.js";
import { wbSpeedByOkrug } from "./geoMetrics.js";
import { pointsView, isStale, defaultCompareDates, compareSnapshots, isStalledSupply } from "./wbDelivery.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const FACT_DAYS = 30;
export const HISTORY_DAYS = 30;
export const SUPPLY_DAYS = 60;

function mskDate(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 864e5).toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" });
}
const shift = (iso, d) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 864e5).toISOString().slice(0, 10);

function normFilter({ nmId, size } = {}) {
  const n = Number(nmId);
  return {
    nmId: Number.isFinite(n) && n > 0 ? n : null,
    size: size != null && String(size).trim() !== "" ? String(size).trim() : null,
  };
}

async function loadRows(cabinetId, date) {
  const rows = await tenantQuery(
    `SELECT point_code, nm_id, size_name, wh_id, dist_km, hours, time1, time2, qty_at_wh, in_stock, collected_at
       FROM tenant.wb_delivery_probe WHERE cabinet_id = $1 AND probe_date = $2
      ORDER BY point_code, nm_id, size_name`, [cabinetId, date]);
  for (const r of rows) {
    r.nm_id = Number(r.nm_id);
    r.wh_id = r.wh_id == null ? null : Number(r.wh_id);
  }
  return rows;
}

export async function loadWbDelivery(cabinetId, { date, nmId, size, cmpFrom, cmpTo } = {}) {
  const filter = normFilter({ nmId, size });
  const dates = (await tenantQuery(
    `SELECT DISTINCT probe_date::text AS d FROM tenant.wb_delivery_probe WHERE cabinet_id = $1 ORDER BY 1 DESC LIMIT 400`,
    [cabinetId])).map((r) => r.d);
  const snapDate = date && ISO.test(date) && dates.includes(date) ? date : (dates[0] || null);

  const points = await query(
    `SELECT code, city, subject, fo, cluster, dest, lat, lon FROM shared.wb_geo_points WHERE is_active ORDER BY sort, code`);

  let rows = [];
  let collectedAt = null;
  if (snapDate) {
    rows = await loadRows(cabinetId, snapDate);
    for (const r of rows) {
      const t = new Date(r.collected_at).toISOString();
      if (!collectedAt || t > collectedAt) collectedAt = t;
      delete r.collected_at;
    }
  }
  const byPoint = {};
  for (const r of rows) (byPoint[r.point_code] ||= []).push(r);

  // Товары снимка (+ артикул продавца из последнего заказа) и активные товары, которых в снимке нет.
  const snapNms = [...new Set(rows.map((r) => r.nm_id))];
  const active = await tenantQuery(
    `SELECT a.nm_id, a.name FROM tenant.wb_articles a
      WHERE a.cabinet_id = $1
        AND COALESCE((SELECT i.status FROM tenant.item_status i
                       WHERE i.cabinet_id = a.cabinet_id AND i.platform = 'wb' AND i.nm_id = a.nm_id
                       ORDER BY i.updated_at DESC LIMIT 1), 'active') = 'active'
      ORDER BY a.name`, [cabinetId]);
  const names = new Map((await tenantQuery(
    `SELECT nm_id, name FROM tenant.wb_articles WHERE cabinet_id = $1 AND nm_id = ANY($2::bigint[])`,
    [cabinetId, snapNms])).map((r) => [Number(r.nm_id), r.name]));
  const arts = new Map((await tenantQuery(
    `SELECT DISTINCT ON (nm_id) nm_id, supplier_article FROM tenant.wb_orders
      WHERE cabinet_id = $1 AND nm_id = ANY($2::bigint[]) ORDER BY nm_id, order_dt DESC`,
    [cabinetId, snapNms])).map((r) => [Number(r.nm_id), r.supplier_article]));
  const sizesOf = new Map();
  for (const r of rows) {
    if (!sizesOf.has(r.nm_id)) sizesOf.set(r.nm_id, new Set());
    sizesOf.get(r.nm_id).add(r.size_name);
  }
  const items = snapNms
    .map((nm) => ({ nmId: nm, name: names.get(nm) || `Артикул ${nm}`, article: arts.get(nm) || null, sizes: [...sizesOf.get(nm)] }))
    .sort((a, b) => String(a.article || a.name).localeCompare(String(b.article || b.name), "ru"));
  const inSnap = new Set(snapNms);
  const notOnWb = active.filter((a) => !inSnap.has(Number(a.nm_id))).map((a) => ({ nmId: Number(a.nm_id), name: a.name }));

  // Факт: FBO «заказ → выкуп» по ФО, 30 полных дней по вчера (МСК), тот же фильтр товара/размера.
  const to = mskDate(-1);
  const from = shift(to, -(FACT_DAYS - 1));
  const speed = await wbSpeedByOkrug(new DatabaseSync("wb", { readOnly: true }), { from, to, ...filter });
  const fact = speed.filter((r) => r.scheme === "fbo")
    .map((r) => ({ fo: r.okrug, medianDays: r.medianDays == null ? null : Number(r.medianDays), n: Number(r.n) }));

  // История: срок точки за HISTORY_DAYS дней — как pointSummary: медиана по размерам товара, затем по
  // товарам (тот же фильтр, только в наличии).
  const histFrom = shift(snapDate || mskDate(0), -(HISTORY_DAYS - 1));
  const hist = await tenantQuery(
    `SELECT point_code, date, percentile_cont(0.5) WITHIN GROUP (ORDER BY h) AS hours
       FROM (SELECT point_code, probe_date::text AS date, nm_id,
                    percentile_cont(0.5) WITHIN GROUP (ORDER BY hours) AS h
               FROM tenant.wb_delivery_probe
              WHERE cabinet_id = $1 AND probe_date BETWEEN $2 AND COALESCE($3::date, current_date)
                AND in_stock AND hours IS NOT NULL
                AND ($4::bigint IS NULL OR nm_id = $4) AND ($5::text IS NULL OR size_name = $5)
              GROUP BY 1, 2, 3) per_item
      GROUP BY 1, 2 ORDER BY 1, 2`, [cabinetId, histFrom, snapDate, filter.nmId, filter.size]);
  const history = {};
  for (const h of hist) (history[h.point_code] ||= []).push({ date: h.date, hours: Number(h.hours) });

  // «Было → стало»: только даты, за которые есть снимок; иначе по умолчанию; from > to — переставить.
  const def = defaultCompareDates(dates);
  let cFrom = cmpFrom && dates.includes(cmpFrom) ? cmpFrom : def.from;
  let cTo = cmpTo && dates.includes(cmpTo) ? cmpTo : def.to;
  if (cFrom && cTo && cFrom > cTo) [cFrom, cTo] = [cTo, cFrom];
  if (cFrom === cTo) cFrom = null;
  const rowsAt = async (d) => (d === snapDate ? rows : d ? loadRows(cabinetId, d) : null);
  const compare = { from: cFrom, to: cTo, ...compareSnapshots(points, await rowsAt(cFrom), await rowsAt(cTo), filter) };

  // Поставки WB за SUPPLY_DAYS дней (tenant.wb_incomes): принято — только когда заполнено у всех строк поставки.
  const supplies = (await tenantQuery(
    `SELECT income_id, min(date)::text AS date, max(date_close)::text AS date_close, max(warehouse_name) AS warehouse,
            CASE WHEN bool_and(quantity IS NOT NULL) THEN sum(quantity) END AS accepted,
            sum(quantity_declared) AS declared, array_agg(DISTINCT nm_id) AS nms
       FROM tenant.wb_incomes WHERE cabinet_id = $1 AND date >= current_date - $2::int
      GROUP BY income_id ORDER BY 2 DESC, 1 DESC`, [cabinetId, SUPPLY_DAYS])).map((r) => ({
    incomeId: Number(r.income_id), date: r.date, dateClose: r.date_close, warehouse: r.warehouse,
    accepted: r.accepted == null ? null : Number(r.accepted), declared: r.declared == null ? null : Number(r.declared),
    nmIds: (r.nms || []).map(Number),
  })).map((x) => ({ ...x, stalled: isStalledSupply(x, mskDate(0)) }));

  return {
    snapshot: { date: snapDate, collectedAt, stale: isStale(collectedAt, new Date().toISOString()), dates: dates.slice(0, 60) },
    filter,
    factPeriod: { from, to },
    points: pointsView(points, byPoint, filter),
    rows,
    items,
    notOnWb,
    fact,
    history,
    historyPeriod: { from: histFrom, to: snapDate || mskDate(0) },
    compare,
    supplies,
  };
}
