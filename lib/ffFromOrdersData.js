// lib/ffFromOrdersData.js — БД-слой «На ФФ из закупок ≈» (/inventory, 02.12.2026). Внутри withTenant, запросы строго
// последовательно. Тот же вход, что loadMarkingNeed (lib/markingData.js): buildItems → aggregateSupply, поставки МП с даты
// первой приёмки модели — loadToMpBySizeSplit (двухэтапное списание с 21.12.2026). Названия несопоставленного — через
// маску ctx.entry. Ручная отметка «Отгружено» — setSupplyShipped (единственная запись этого блока).
import { tenantQuery } from "./db.js";
import { loadAllBundles } from "./purchaseOrdersData.js";
import { loadPlanItems } from "./productionPlanData.js";
import { buildItems, todayMsk, addDays } from "./purchaseItems.js";
import { planEntries } from "./productionPlan.js";
import { aggregateSupply } from "./orderPlan.js";
import { loadToMpBySizeSplit, loadMpSupplyItems } from "./orderPlanData.js";
import { buildFfFromOrders } from "./ffFromOrders.js";

export const SUPPLY_LIST_DAYS = 90;

// directory — loadDirectory(); ctx — loadPrivacy(role, { directory }).
export async function loadFfFromOrders({ directory, ctx, today = todayMsk() }) {
  const { rows } = buildItems(await loadAllBundles(), { today, directory });
  const { per, unmatchedAccepted } = aggregateSupply(rows, planEntries(await loadPlanItems(), directory),
    { entryLabel: (e) => ctx.entry(e).groupLabel });
  const toMp = new Map();
  const allWb = new Set(), allOz = new Set();
  for (const a of directory) {
    const wbIds = [...new Set(a.links.filter((l) => l.nm_id != null).map((l) => l.nm_id))];
    const ozIds = [...new Set(a.links.filter((l) => l.product_id != null).map((l) => l.product_id))];
    for (const x of wbIds) allWb.add(x);
    for (const x of ozIds) allOz.add(x);
    const p = per.get(a.id);
    if (!p?.ffStart) continue;
    if (wbIds.length + ozIds.length) toMp.set(a.id, await loadToMpBySizeSplit(wbIds, ozIds, p.ffStart, today));
  }
  const supplyItems = await loadMpSupplyItems([...allWb], [...allOz], addDays(today, -SUPPLY_LIST_DAYS));
  return buildFfFromOrders({ directory, per, toMp, unmatchedAccepted, supplyItems, today });
}

// Ручная отметка «Отгружено» (предварительное списание). shipped=false — снять. Поставка должна быть у нас в базе.
export async function setSupplyShipped({ platform, supplyId, shipped, userId }) {
  const id = Number(supplyId);
  if (!["wb", "ozon"].includes(platform) || !Number.isSafeInteger(id) || id <= 0) return { error: "неверная поставка" };
  const exists = platform === "wb"
    ? await tenantQuery(`SELECT 1 FROM tenant.wb_incomes WHERE income_id = $1 LIMIT 1`, [id])
    : await tenantQuery(`SELECT 1 FROM tenant.ozon_supply_orders WHERE order_id = $1 LIMIT 1`, [id]);
  if (!exists.length) return { error: "поставка не найдена" };
  if (shipped) {
    await tenantQuery(
      `INSERT INTO tenant.mp_supply_shipped (cabinet_id, platform, supply_id, user_id)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3) ON CONFLICT (cabinet_id, platform, supply_id) DO NOTHING`,
      [platform, id, userId ?? null]);
  } else {
    await tenantQuery(`DELETE FROM tenant.mp_supply_shipped WHERE platform = $1 AND supply_id = $2`, [platform, id]);
  }
  return { ok: true };
}
