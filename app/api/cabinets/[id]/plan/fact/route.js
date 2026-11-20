// /api/cabinets/[id]/plan/fact — план-факт по SKU за месяц (заявка №29).
//
// Главная страница «План продаж»: для каждой строки плана (sales_plan) тянет
// факт продаж/прибыли из боевых таблиц и считает % выполнения.
//
// КОНТРАКТ фронт↔API сверен с PlanPage.jsx (MonthPlan + QuarterYear.agg):
//   items[] — строки плана с полями плана И факт-полями (null для новых SKU).
//
// Модель прибыли ФАКТА = КАНОН (lib/wbMetrics.js::wbProfitProduct,
// lib/ozonMetrics.js::ozProfitProduct — задача 5 плана унификации прибыли),
// та же формула, что products-summary/rnp-summary/pnl/detail. margin_fact_rub
// = canon.profit — себестоимость факта берётся из order_costs.cost (реальная,
// НЕ плановая cost_plan) — «факт-COGS», цель задачи 5. Плановые колонки
// (qty_plan/cost_plan/revenue_plan/drr_plan/margin_plan_*) НЕ трогаются.
//
// Источники факта (сверено с lib/wbMetrics.js, lib/ozonMetrics.js):
//   WB:    order_costs (канон), sales (шт факт), daily_metrics.ad_spend
//          (реклама — с 2026-08-21/22 canon.ads на товаре РЕАЛЬНЫЙ расход,
//          не 0, план «реклама Ozon по товарам», задача 6), wb_articles
//          (имя/фото).
//   OZON:  order_costs (канон, включая шт факт), daily_metrics.ad_spend
//          (с 2026-08-22 реально заполнен по SKU из tenant.ozon_daily_
//          sku_ad, миграция 043; canon.ads на товаре тоже реальный расход),
//          ozon_products (имя/фото).
//
// Перенос эталона fin/plan.py:plan_fact() под tenantQuery (PG+RLS).
import { NextResponse } from "next/server";
import { DatabaseSync, tenantQuery } from "@/lib/db.js";
import { withCabinet } from "@/lib/withCabinet.js";
import { planInDirectorySql, loadPlanDirectory, planRowSkus } from "@/lib/salesPlanDirectory.js";
import { wbSold, wbAdTotal, wbProfitProduct } from "@/lib/wbMetrics.js";
import { ozAdSpend, ozProfitProduct } from "@/lib/ozonMetrics.js";
import { normalizeTaxMode } from "@/lib/tax.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const round2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const round4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10000) / 10000);
const safeDiv = (num, den) => (!den ? null : round4(num / den));

// period 'YYYY-MM' → ['YYYY-MM-01', 'YYYY-MM-DD' (последний день месяца)].
function monthBounds(period) {
  const [y, m] = period.split("-").map(Number);
  const last = new Date(y, m, 0).getDate(); // m уже 1-базируется: Date(y, m, 0) = последний день m-1... нет
  // new Date(y, m, 0).getDate() даёт последний день месяца m (т.к. день 0 = последний предыдущего).
  return [`${period}-01`, `${period}-${String(last).padStart(2, "0")}`];
}

export const GET = withCabinet(async (req, { cabinet }) => {
  const url = new URL(req.url);
  const period = url.searchParams.get("period");
  // ВРЕМЕННО: ?legacy=1 — только чтение для страницы сравнения /fin-plan-old (строки вне справочника видны).
  const legacy = url.searchParams.get("legacy") === "1";
  const platform = url.searchParams.get("platform");
  if (!period || !/^\d{4}-\d{2}$/.test(period)) {
    return NextResponse.json({ error: "period must be YYYY-MM" }, { status: 400 });
  }
  if (!platform || !["WB", "OZON", "YA"].includes(platform)) {
    return NextResponse.json({ error: "platform must be WB|OZON|YA" }, { status: 400 });
  }

  // 1. Строки плана (status='active', не archived).
  const planRows = await tenantQuery(
    `SELECT id, period, platform, nm_id, product_id, article_id, sku_label, category,
            qty_plan, buyout_rate_plan, revenue_plan, drr_plan, margin_plan_pct,
            price_no_spp, cost_plan, launch_date, is_new_sku, status, approved
     FROM tenant.sales_plan
     WHERE period = $1 AND platform = $2 AND status = 'active'
       AND ${legacy ? "TRUE" : planInDirectorySql()}
     ORDER BY COALESCE(nm_id, 0), COALESCE(product_id, 0), sku_label`,
    [period, platform]
  );

  const [from, to] = monthBounds(period);
  const toEnd = to + "T23:59:59";

  // 2. Предзагрузка факта за период (один проход по источнику, не построчно).
  //    YA — нет источника (как в эталоне). Деньги факта — КАНОН, по строке
  //    плана (мало строк живых данных — см. докстроку файла), вызывается
  //    НИЖЕ прямо в цикле сборки items; здесь только штуки/реклама/имена
  //    (не часть канона, батчем — дёшево).
  let wbDb = null, wbSoldMap = {}, wbAd = {}, wbNames = {};
  let ozDb = null, ozSold = {}, ozAd = {}, ozNames = {};
  const wbTax = normalizeTaxMode(cabinet.shopTax?.wb);
  const ozonTax = normalizeTaxMode(cabinet.shopTax?.ozon);
  const taxMode = platform === "OZON" ? ozonTax : wbTax;

  if (platform === "WB") {
    try {
      wbDb = new DatabaseSync("wb", { readOnly: true });
      wbSoldMap = await wbSold(wbDb, { from, to: toEnd.slice(0, 10) });
      wbAd = await wbAdTotal(wbDb, { from, to: toEnd.slice(0, 10), groupByNm: true });
    } catch (e) { /* БД WB может быть пуста/нет данных — факт = null, не падаем. */ }
    // Имена/фото/категория из wb_articles (вне DatabaseSync-мапа, raw tenant).
    try {
      const rows = await tenantQuery(
        `SELECT nm_id, name, subject, im_url FROM tenant.wb_articles`
      );
      for (const r of rows) wbNames[r.nm_id] = { name: r.name, cat: r.subject, im: r.im_url };
    } catch {}
  } else if (platform === "OZON") {
    try {
      ozDb = new DatabaseSync("ozon", { readOnly: true });
      // Штуки факта (is_return=0), симметрично старому ozOrderCostsByProduct.sold —
      // деньги теперь идут через ozProfitProduct (канон), не отсюда.
      for (const r of await ozDb.prepare(
        `SELECT product_id, SUM(CASE WHEN is_return=0 THEN 1 ELSE 0 END) AS n
         FROM order_costs
         WHERE product_id IS NOT NULL
           AND substr(COALESCE(sale_dt, return_dt),1,10) >= ?
           AND substr(COALESCE(sale_dt, return_dt),1,10) <= ?
         GROUP BY product_id`
      ).all(from, to)) {
        ozSold[r.product_id] = r.n || 0;
      }
      ozAd = await ozAdSpend(ozDb, { from, to, groupByProduct: true });
    } catch (e) {}
    try {
      const rows = await tenantQuery(
        `SELECT product_id, name, category, im_url FROM tenant.ozon_products`
      );
      for (const r of rows) ozNames[r.product_id] = { name: r.name, cat: r.category, im: r.im_url };
    } catch {}
  }

  // Модели справочника (внутренние артикулы) с привязками к площадке: строка плана по модели
  // (article_id, миграция 083) берёт факт по ВСЕМ привязанным артикулам площадки на момент чтения.
  const directory = legacy ? [] : await loadPlanDirectory(platform);
  const articles = new Map(directory.map((d) => [d.article_id, d]));
  const articleSkus = new Map(directory.map((d) => [d.article_id, d.skus]));

  // 3. Сборка строк план-факт.
  const today = new Date().toISOString().slice(0, 10);
  const items = [];
  for (const row of planRows) {
    const nm = row.nm_id;
    const pid = row.product_id;
    const art = row.article_id != null ? articles.get(Number(row.article_id)) || null : null;
    const skus = planRowSkus(row, platform, articleSkus);
    // Модель без карточки на площадке — плана хватает, факта нет (карточку привяжут позже).
    const noCard = skus.length === 0;
    const is_new = Boolean(row.is_new_sku) || noCard;
    // Новый SKU, старт ещё не наступил → факт не считаем (ждём launch_date).
    let is_waiting = is_new;
    if (row.launch_date) {
      const ld = String(row.launch_date).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(ld) && today < ld) is_waiting = true;
    }

    // Производные поля ПЛАНА (согласованы с сохранением в plan/route.js).
    const qtyPlan = Number(row.qty_plan) || 0;
    const priceNoSpp = row.price_no_spp != null && row.price_no_spp !== "" ? Number(row.price_no_spp) : null;
    const revenuePlan = (priceNoSpp != null && Number.isFinite(priceNoSpp))
      ? round2(qtyPlan * priceNoSpp)
      : round2(Number(row.revenue_plan) || 0);
    const drrPlan = Number(row.drr_plan) || 0;
    const marginPlanPct = Number(row.margin_plan_pct) || 0;
    const drrPlanRub = round2((revenuePlan || 0) * drrPlan);
    const marginPlanRub = round2((revenuePlan || 0) * marginPlanPct);
    const buyoutRatePlan = row.buyout_rate_plan != null ? Number(row.buyout_rate_plan) : null;
    const qtyOrdersPlan = (buyoutRatePlan != null && buyoutRatePlan > 0)
      ? Math.round(qtyPlan / buyoutRatePlan) : qtyPlan;
    const costPlan = row.cost_plan != null && row.cost_plan !== "" ? Number(row.cost_plan) : null;
    const costTotalPlan = (costPlan != null && costPlan > 0 && qtyPlan > 0) ? round2(costPlan * qtyPlan) : null;
    const roiPlan = (costTotalPlan != null && costTotalPlan > 0 && marginPlanRub != null)
      ? round4(marginPlanRub / costTotalPlan) : null;

    // Имя/фото/категория из справочника МП (с fallback на sku_label).
    // Строка по модели: имя/фото модели, иначе — первой привязанной карточки.
    let name = null, imUrl = null, category = row.category || null;
    const card = skus.length ? (platform === "WB" ? wbNames[skus[0]] : platform === "OZON" ? ozNames[skus[0]] : null) : null;
    if (card) {
      name = card.name;
      if (!category) category = card.cat;
      imUrl = card.im;
    }
    if (art) {
      name = art.name;
      if (art.photo) imUrl = art.photo;
    }

    const item = {
      id: row.id,
      // period нужен правке ячейки: страница шлёт строку как есть, POST /plan требует period
      // (без него правка падала «Missing field: period»).
      period: row.period,
      platform: row.platform,
      nm_id: nm,
      product_id: pid,
      article_id: row.article_id != null ? Number(row.article_id) : null,
      article_code: art ? art.code : null,
      skus,
      no_card: noCard,
      sku_label: row.sku_label,
      category,
      name,
      im_url: imUrl,
      is_new,
      is_waiting,
      approved: Boolean(row.approved),
      launch_date: row.launch_date,
      // ПЛАН
      qty_plan: qtyPlan,
      qty_orders_plan: qtyOrdersPlan,
      buyout_rate_plan: buyoutRatePlan,
      price_no_spp: priceNoSpp,
      cost_plan: costPlan,
      cost_total_plan: costTotalPlan,
      revenue_plan: revenuePlan,
      drr_plan: drrPlan,
      drr_plan_rub: drrPlanRub,
      margin_plan_pct: marginPlanPct,
      margin_plan_rub: marginPlanRub,
      roi_plan: roiPlan,
      // ФАКТ (заполним ниже; для new/waiting — null)
      qty_fact: null,
      revenue_fact: null,
      ad_spend: null,
      drr_fact: null,
      drr_fact_rub: null,
      margin_fact_pct: null,
      margin_fact_rub: null,
      cost_fact_rub: null, // факт-себестоимость ₽ (для ROI в строке ИТОГО)
      roi_fact: null,
      // % выполнения
      qty_fulfill: null,
      revenue_fulfill: null,
      margin_fulfill: null,
    };

    // 4. ФАКТ — только для обрабатываемых SKU (не new/waiting) с источником.
    // Деньги — КАНОН (wbProfitProduct/ozProfitProduct, задача 5 плана
    // унификации прибыли): margin_fact_rub = f.profit, себестоимость факта —
    // ФАКТ из order_costs.cost (f.cogs), НЕ плановая cost_plan (была
    // аппроксимацией costPlan×qtyFact) — цель задачи 5 «факт-COGS». ads
    // канона на товаре — РЕАЛЬНЫЙ per-SKU расход с 2026-08-21/22 (план
    // «реклама Ozon по товарам», задача 6) — f.profit (marginFactRub) его
    // уже вычитает; ad_spend остаётся тем же источником для drr_fact/roi_fact.
    if (is_waiting) { items.push(item); continue; }
    if (platform !== "WB" && platform !== "OZON") { items.push(item); continue; }

    // Факт строки = Σ по её артикулам площадки (у строки по модели их может быть несколько).
    let qtyFact = 0, adSum = 0;
    const f = { revenue: 0, profit: 0, cogs: 0 };
    for (const sku of skus) {
      qtyFact += platform === "WB" ? (wbSoldMap[sku] || 0) : (ozSold[sku] || 0);
      adSum += platform === "WB" ? (wbAd[sku] || 0) : (ozAd[sku] || 0);
      const fs = platform === "WB"
        ? await wbProfitProduct(wbDb, taxMode, { from, to: toEnd.slice(0, 10) }, sku)
        : await ozProfitProduct(ozDb, taxMode, { from, to }, sku);
      f.revenue += Number(fs.revenue) || 0;
      f.profit += Number(fs.profit) || 0;
      f.cogs += Number(fs.cogs) || 0;
    }
    f.profit = round2(f.profit);
    const adSp = round2(adSum);
    const revenueFact = round2(f.revenue) || 0;
    if (!qtyFact && !revenueFact) { items.push(item); continue; } // нулевой факт — % выполнения бессмысленен.

    const costRub = f.cogs; // ФАКТ-себестоимость (канон), не cost_plan
    const marginFactRub = f.profit;

    item.qty_fact = qtyFact;
    item.revenue_fact = revenueFact;
    item.ad_spend = adSp;
    item.drr_fact_rub = adSp;
    item.drr_fact = revenueFact > 0 ? round4(adSp / revenueFact) : null;
    item.margin_fact_rub = marginFactRub;
    item.cost_fact_rub = round2(costRub);
    item.margin_fact_pct = revenueFact > 0 ? round4(marginFactRub / revenueFact) : null;
    // ROI факт — Пр факт ₽ / Себест факт ₽ (была аппроксимация cost_plan×qty).
    item.roi_fact = (costRub > 0 && marginFactRub != null) ? round4(marginFactRub / costRub) : null;
    // % выполнения: ДРР инвертируется (ниже плана = лучше, >100% = перевыполнили).
    item.qty_fulfill = safeDiv(qtyFact, qtyPlan);
    item.revenue_fulfill = safeDiv(revenueFact, revenuePlan);
    item.margin_fulfill = safeDiv(marginFactRub, marginPlanRub);
    items.push(item);
  }

  // directory (модели справочника) — единственный источник для формы «+ Добавить SKU» (загружен выше).
  // Месяц заведён кнопкой «Создать план на месяц» или в нём уже есть строки (любой площадки).
  // monthRows — строк плана месяца на всех площадках (для подтверждения «Удалить план месяца»).
  const [mc] = await tenantQuery(
    `SELECT EXISTS (SELECT 1 FROM tenant.sales_plan_months WHERE period = $1) AS created,
            (SELECT count(*)::int FROM tenant.sales_plan sp WHERE sp.period = $1 AND sp.status = 'active' AND ${planInDirectorySql("sp")}) AS rows`,
    [period]);
  return NextResponse.json({ count: items.length, items, directory,
    monthCreated: !!mc?.created || (mc?.rows || 0) > 0, monthRows: mc?.rows || 0 });
});
