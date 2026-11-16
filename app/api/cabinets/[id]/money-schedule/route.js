// /api/cabinets/[id]/money-schedule — «График» денег по товарам (16.11.2026, Финансы → Деньги): сетка на 6 месяцев
// «когда платим за товар и когда за него вернутся деньги». GET отдаёт плоские записи: платежи (строки платёжного
// календаря по заказам, разложенные по позициям; не внесённая доплата и партии плана — оценка) и записи
// производственного плана (шт и дата приезда) + параметры прогноза по товарам; поступления и сетку строит страница
// (lib/moneySchedule.js inflowEntries / buildMoneyGrid) — правка ₽/шт пересчитывается сразу.
// POST пишет ТОЛЬКО tenant.money_schedule_products: календарь, заказы, план не трогает.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { loadAllBundles } from "@/lib/purchaseOrdersData.js";
import { loadDirectory } from "@/lib/purchaseItemsData.js";
import { buildItems, todayMsk } from "@/lib/purchaseItems.js";
import { orderEntries, planEntries } from "@/lib/productionPlan.js";
import { loadPlanItems, loadPlanPhotos } from "@/lib/productionPlanData.js";
import { orderOutflows, unitCostByGroup, planOutflows, validateProductInput, PAYOUT_LAG_DAYS } from "@/lib/moneySchedule.js";
import { loadOrderMovements, loadProductSettings, setProductSettings } from "@/lib/moneyScheduleData.js";
import { loadPrivacy } from "@/lib/suppliersData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });

export const GET = withCabinet(async (req, { cabinet }) => {
  const today = todayMsk();
  const bundles = await loadAllBundles();
  const directory = await loadDirectory();
  const items = await loadPlanItems();
  const photos = await loadPlanPhotos();
  const movements = await loadOrderMovements();
  const settings = await loadProductSettings();
  const { rows } = buildItems(bundles, { today, directory });
  const plans = planEntries(items, directory);
  const plan = planOutflows(plans, unitCostByGroup(bundles, rows));
  const outflows = [...orderOutflows({ bundles, rows, movements }), ...plan.entries];
  const qtyEntries = [...orderEntries(rows), ...plans];
  const catalogPhotos = {};
  for (const a of directory) {
    const p = (a.links || []).find((l) => l.photo)?.photo;
    if (p) catalogPhotos[`a:${a.id}`] = p;
    if (a.photo) photos[`a:${a.id}`] = a.photo; // фото модели из справочника — первым (16.11.2026)
  }
  // Поставщик, текст позиций и ключи l:<текст> — тайна владельца: остальным маска (lib/supplierPrivacy.js).
  const ctx = await loadPrivacy(cabinet.role, { directory });
  if (!ctx.owner) {
    for (const xs of [outflows, qtyEntries, plan.missing]) xs.splice(0, xs.length, ...xs.map(ctx.entry));
  }
  const suppliers = [...new Set([...outflows, ...qtyEntries].map((e) => e.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  return NextResponse.json({ ok: true, outflows, qtyEntries, settings: ctx.keys(settings), planNoCost: plan.missing, photos: ctx.keys(photos), catalogPhotos, today,
    suppliers, lag: PAYOUT_LAG_DAYS, role: cabinet.role });
});

export const POST = withCabinet(async (req, { session, cabinet }) => {
  const b = await req.json().catch(() => ({}));
  if (b?.action !== "product_set") return bad("unknown action");
  if (cabinet.role !== "owner") {
    // Сотрудник видит товар под ключом h:<HMAC> — переводим обратно в l:<текст> по известным товарам кабинета.
    const directory = await loadDirectory();
    const { rows } = buildItems(await loadAllBundles(), { today: todayMsk(), directory });
    const known = [...orderEntries(rows), ...planEntries(await loadPlanItems(), directory)].map((e) => e.groupKey);
    const key = (await loadPrivacy(cabinet.role, { directory })).unkey(b.key, known);
    if (!key) return bad("товар не найден");
    b.key = key;
  }
  const v = validateProductInput(b);
  if (!v.ok) return bad(v.error);
  await setProductSettings(v.value, session?.user_id);
  return NextResponse.json({ ok: true });
}, { requireRole: "manager" });
