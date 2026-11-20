// lib/orderPlanData.js — БД-слой «Плана заказов» (20.11.2026): собирает вход для buildOrderPlan (lib/orderPlan.js).
// Всё внутри withTenant (одна транзакция роута), запросы строго последовательно. Только чтение.
// Спека docs/superpowers/specs/2026-11-20-order-plan-design.md. Поставщика в ответе не маскируем (это делает роут):
// lastSupplier — сырое имя; unmatched.label проходит через ctx.entry (маска сотрудников).
import { tenantQuery } from "./db.js";
import { loadDirectory } from "./purchaseItemsData.js";
import { loadAllBundles } from "./purchaseOrdersData.js";
import { loadPlanItems } from "./productionPlanData.js";
import { buildItems, normLabel, addDays, todayMsk } from "./purchaseItems.js";
import { orderEntries, planEntries } from "./productionPlan.js";
import { loadArticleSkus, planInDirectorySql } from "./salesPlanDirectory.js";
import { loadPrivacy } from "./suppliersData.js";
import { loadStockSources } from "./purchaseNeedData.js";

const num = (v) => Number(v) || 0;
const SIZE_DAYS = 60;

// Отправлено на МП из приёмки на ФФ после ffStart: поставки WB/Ozon без документа отгрузки панели.
export async function loadToMp(wbIds, ozIds, ffStart) {
  let toMp = 0;
  if (wbIds.length) {
    const r = await tenantQuery(
      `SELECT COALESCE(SUM(COALESCE(i.quantity, i.quantity_declared)), 0)::int AS q FROM tenant.wb_incomes i
        WHERE i.nm_id = ANY($1::bigint[]) AND i.date >= $2::date
          AND NOT EXISTS (SELECT 1 FROM tenant.ff_shipment_docs d WHERE d.mp_supply_id IS NOT NULL
                          AND d.mp_supply_id::text = i.income_id::text AND d.mp_supply_kind = 'wb_income')`, [wbIds, ffStart]);
    toMp += num(r[0]?.q);
  }
  if (ozIds.length) {
    const r = await tenantQuery(
      `SELECT COALESCE(SUM(COALESCE(it.qty_accepted, it.qty_declared)), 0)::int AS q
         FROM tenant.ozon_supply_order_items it
         JOIN tenant.ozon_supply_orders o ON o.cabinet_id = it.cabinet_id AND o.order_id = it.order_id
        WHERE it.product_id = ANY($1::bigint[]) AND o.created_at >= $2::date
          AND NOT EXISTS (SELECT 1 FROM tenant.ff_shipment_docs d WHERE d.mp_supply_id IS NOT NULL
                          AND d.mp_supply_id::text = o.order_id::text AND d.mp_supply_kind = 'ozon_supply_order')`, [ozIds, ffStart]);
    toMp += num(r[0]?.q);
  }
  return toMp;
}

// Доли размеров по заказам последних 60 дней: Map(normLabel → {variant, weight}). wb_orders.order_dt — текст ISO.
export async function loadSizeWeights(wbIds, ozLinks, today) {
  const w = new Map();
  const add = (variant, q) => {
    const k = normLabel(variant);
    if (!k || !(q > 0)) return;
    const cur = w.get(k) || { variant, weight: 0 };
    cur.weight += q;
    w.set(k, cur);
  };
  const from = addDays(today, -SIZE_DAYS);
  if (wbIds.length) {
    const r = await tenantQuery(
      `SELECT tech_size, COUNT(*)::int AS q FROM tenant.wb_orders WHERE nm_id = ANY($1::bigint[]) AND order_dt >= $2 GROUP BY tech_size`, [wbIds, from]);
    for (const x of r) add(x.tech_size, num(x.q));
  }
  for (const l of ozLinks) {
    if (!l.variant) continue;
    const r = await tenantQuery(
      `SELECT COALESCE(SUM(orders), 0)::int AS q FROM tenant.ozon_daily_metrics WHERE product_id = $1 AND date >= $2::date`, [l.product_id, from]);
    add(l.variant, num(r[0]?.q));
  }
  return w;
}

export async function loadOrderPlanInput({ today = todayMsk(), role = "owner" } = {}) {
  const directory = [...(await loadDirectory())].sort((a, b) => String(a.code).localeCompare(String(b.code), "ru", { numeric: true }));
  const byCode = new Map(directory.map((a, i) => [a.id, i]));
  const monthStart = `${today.slice(0, 7)}-01`;

  // ── спрос: план продаж по месяцам ────────────────────────────────────────────
  const wbSkus = await loadArticleSkus("WB"), ozSkus = await loadArticleSkus("OZON");
  const wbOwner = new Map(), ozOwner = new Map(); // sku → articleId
  for (const [aid, l] of wbSkus) for (const x of l) if (!wbOwner.has(x.sku)) wbOwner.set(x.sku, aid);
  for (const [aid, l] of ozSkus) for (const x of l) if (!ozOwner.has(x.sku)) ozOwner.set(x.sku, aid);
  const planRows = await tenantQuery(
    `SELECT sp.period, UPPER(sp.platform) AS platform, sp.article_id, sp.nm_id, sp.product_id, COALESCE(sp.qty_plan, 0) AS qty
       FROM tenant.sales_plan sp
      WHERE ${planInDirectorySql("sp")} AND sp.status <> 'archived' AND sp.period >= $1`, [monthStart.slice(0, 7)]);
  const demandBy = new Map(); // articleId → Map(period → qty)
  for (const r of planRows) {
    let aid = r.article_id == null ? null : Number(r.article_id);
    if (aid == null) aid = r.platform === "WB" ? wbOwner.get(Number(r.nm_id)) : r.platform === "OZON" ? ozOwner.get(Number(r.product_id)) : null;
    if (aid == null || !byCode.has(aid)) continue;
    const m = demandBy.get(aid) || new Map();
    m.set(r.period, (m.get(r.period) || 0) + num(r.qty));
    demandBy.set(aid, m);
  }

  // ── заказы и партии плана: поступления, приёмка на ФФ, не сопоставленное ───────
  const { rows } = buildItems(await loadAllBundles(), { today, directory });
  const entries = [...orderEntries(rows), ...planEntries(await loadPlanItems(), directory)];
  const per = new Map(); // articleId → { incoming, arrived, ffStart, variants, last }
  const perOf = (id) => {
    if (!per.has(id)) per.set(id, { incoming: [], arrived: 0, ffStart: null, variants: new Map(), last: null });
    return per.get(id);
  };
  const ctx = await loadPrivacy(role, { directory });
  const unBy = new Map();
  for (const e of entries) {
    const am = /^a:(\d+)$/.exec(e.groupKey || "");
    if (!am) {
      if (e.deliveryDone) continue;
      const label = ctx.entry(e).groupLabel;
      const k = `${e.source}|${label}`;
      const u = unBy.get(k) || { label, qty: 0, source: e.source };
      u.qty += num(e.qty);
      unBy.set(k, u);
      continue;
    }
    const p = perOf(Number(am[1]));
    if (e.variant) p.variants.set(normLabel(e.variant), { variant: e.variant, qty: (p.variants.get(normLabel(e.variant))?.qty || 0) + num(e.qty) });
    if (e.source === "order") {
      if (!p.last || String(e.orderDt || "") > String(p.last.orderDt || "") || (e.orderDt === p.last.orderDt && num(e.orderId) > num(p.last.orderId))) p.last = e;
    }
    if (e.deliveryDone) {
      if (e.source === "order") {
        p.arrived += num(e.qty);
        if (e.deliveryDt && (!p.ffStart || e.deliveryDt < p.ffStart)) p.ffStart = e.deliveryDt;
      }
      continue;
    }
    if (e.deliveryDt) p.incoming.push({ date: e.deliveryDt, qty: num(e.qty), source: e.source, variant: e.variant || "" });
  }
  const unmatched = [...unBy.values()].sort((a, b) => b.qty - a.qty);

  // ── остатки МП и свой склад ──────────────────────────────────────────────────
  const { wbStock, ozStock, posRows, skuRows, inTransit } = await loadStockSources();
  const wbAvail = new Map(wbStock.map((r) => [Number(r.sku_key), num(r.available) + num(r.in_way_from)]));
  const ozAvail = new Map(ozStock.map((r) => [Number(r.sku_key), num(r.available)]));
  const posQty = new Map(posRows.map((r) => [Number(r.id), num(r.qty)]));
  const transitBy = new Map();
  for (const t of inTransit) transitBy.set(t.ff_inventory_id, (transitBy.get(t.ff_inventory_id) || 0) + t.qty);
  const posSkus = new Map(); // ff_inventory_id → [{platform, id}]
  for (const s of skuRows) {
    const id = Number(s.ff_inventory_id);
    if (!posSkus.has(id)) posSkus.set(id, []);
    posSkus.get(id).push(s.platform === "wb" ? { platform: "wb", id: Number(s.nm_id) } : { platform: "ozon", id: Number(s.product_id) });
  }
  const usedPos = new Set();

  // Модели, у которых есть спрос в горизонте.
  const models = [];
  for (const a of directory) {
    const dm = demandBy.get(a.id);
    if (!dm) continue;
    const wbIds = [...new Set(a.links.filter((l) => l.nm_id != null).map((l) => l.nm_id))];
    const ozLinks = a.links.filter((l) => l.product_id != null);
    const ozIds = [...new Set(ozLinks.map((l) => l.product_id))];
    const hasCards = wbIds.length + ozIds.length > 0;
    let stockNow = 0;
    for (const id of wbIds) stockNow += wbAvail.get(id) || 0;
    for (const id of ozIds) stockNow += ozAvail.get(id) || 0;
    const mine = new Set([...wbIds.map((i) => `wb:${i}`), ...ozIds.map((i) => `ozon:${i}`)]);
    for (const [pid, list] of posSkus) {
      if (usedPos.has(pid) || !list.some((s) => mine.has(`${s.platform}:${s.id}`))) continue;
      usedPos.add(pid);
      stockNow += (posQty.get(pid) || 0) + (transitBy.get(pid) || 0);
    }

    const p = per.get(a.id) || { incoming: [], arrived: 0, ffStart: null, variants: new Map(), last: null };
    // toMp считается только когда у модели есть карточки (нет карточек — нечего сопоставлять с поставками МП).
    const toMp = p.ffStart && hasCards ? await loadToMp(wbIds, ozIds, p.ffStart) : 0;
    stockNow += Math.max(0, p.arrived - toMp);

    const w = await loadSizeWeights(wbIds, ozLinks, today);
    const add = (variant, q) => {
      const k = normLabel(variant);
      if (!k || !(q > 0)) return;
      const cur = w.get(k) || { variant, weight: 0 };
      cur.weight += q;
      w.set(k, cur);
    };
    if (!w.size) for (const v of p.variants.values()) add(v.variant, v.qty);

    models.push({
      articleId: a.id, code: a.code, name: a.name || a.code, photo: a.photo || a.links.find((l) => l.photo)?.photo || null,
      hasCards,
      demand: [...dm].map(([period, qty]) => ({ period, qty })).sort((x, y) => x.period.localeCompare(y.period)),
      stockNow, ffNew: { arrived: p.arrived, toMp },
      incoming: p.incoming, sizeWeights: [...w.values()], lastSupplier: p.last?.supplier || null,
    });
  }
  return { models, unmatched, privacy: ctx };
}
