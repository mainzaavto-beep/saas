// /api/cabinets/[id]/production-plan — «Производственный план» (15.11.2026, миграция 079): сетка на 6 месяцев
// «товар × даты». GET отдаёт плоские записи — части позиций живых заказов (тот же расчёт, что «Товары в закупке»)
// и партии плана, вписанные руками; сетку строит страница после фильтров (lib/productionPlan.js buildPlanGrid).
// POST пишет ТОЛЬКО свои таблицы (партии плана и фото товаров): заказы, справочник, ДДС, потребность не трогает.
// Контакт поставщика и документы заказа сюда не попадают (owner-only, см. purchase-orders).
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { tenantQuery } from "@/lib/db.js";
import { loadAllBundles } from "@/lib/purchaseOrdersData.js";
import { loadDirectory } from "@/lib/purchaseItemsData.js";
import { buildItems, todayMsk } from "@/lib/purchaseItems.js";
import { orderEntries, planEntries, validatePlanInput, validatePhotoInput, PLAN_ROWS_MAX } from "@/lib/productionPlan.js";
import {
  loadPlanItems, loadPlanPhotos, lockPlanItem, insertPlanItem, updatePlanItem, deletePlanItem, setPlanPhoto, clearPlanPhoto,
} from "@/lib/productionPlanData.js";
import { loadPrivacy, ensureSupplierId } from "@/lib/suppliersData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });
const ok = (extra = {}) => NextResponse.json({ ok: true, ...extra });
const posId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

// Ключ a:<id> живой модели → фото пишется в справочник (supplier_articles.photo). true — записали.
async function setModelPhoto(key, photo) {
  const m = /^a:(\d+)$/.exec(key);
  if (!m) return false;
  const r = await tenantQuery(
    `UPDATE tenant.supplier_articles SET photo = $2, updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
    [Number(m[1]), photo]);
  return r.length > 0;
}

export const GET = withCabinet(async (req, { cabinet }) => {
  const today = todayMsk();
  const bundles = await loadAllBundles();
  const directory = await loadDirectory();
  const items = await loadPlanItems();
  const photos = await loadPlanPhotos();
  const { rows } = buildItems(bundles, { today, directory });
  // Поставщик, текст позиций/партий и ключи l:<текст> — тайна владельца: остальным маска (lib/supplierPrivacy.js).
  const ctx = await loadPrivacy(cabinet.role, { directory });
  const entries = [...orderEntries(rows), ...planEntries(items, directory)].map(ctx.entry);
  // Фото из привязок справочника — запасное, когда своего фото у товара нет.
  const catalogPhotos = {};
  for (const a of directory) {
    const p = (a.links || []).find((l) => l.photo)?.photo;
    if (p) catalogPhotos[`a:${a.id}`] = p;
    if (a.photo) photos[`a:${a.id}`] = a.photo; // фото модели из справочника — первым (16.11.2026)
  }
  const suppliers = [...new Set(entries.map((e) => e.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  const articles = directory.map((a) => ({ code: a.code }));
  return NextResponse.json({ ok: true, entries, photos: ctx.keys(photos), catalogPhotos, today, suppliers, articles, role: cabinet.role });
});

// Известные ключи товаров l:<текст> кабинета — перевести замаскированный h:-ключ сотрудника обратно.
async function knownLabelKeys() {
  const today = todayMsk();
  const directory = await loadDirectory();
  const { rows } = buildItems(await loadAllBundles(), { today, directory });
  return [...orderEntries(rows), ...planEntries(await loadPlanItems(), directory)].map((e) => e.groupKey);
}

export const POST = withCabinet(async (req, { session, cabinet }) => {
  const b = await req.json().catch(() => ({}));
  const action = b?.action;
  // Будущие партии плана (товар и поставщик) ведут только владельцы — решение владельца 16.11.2026.
  if (cabinet.role !== "owner" && ["create", "update", "delete"].includes(action)) return bad("партии плана ведут владельцы", 403);
  if (cabinet.role !== "owner" && (action === "photo_set" || action === "photo_clear")) {
    const key = (await loadPrivacy(cabinet.role)).unkey(b.key, await knownLabelKeys());
    if (!key) return bad("товар не найден");
    b.key = key;
  }

  // Действия без id партии — до проверки id.
  if (action === "create") {
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) return bad("укажите количество хотя бы по одному размеру");
    if (rows.length > PLAN_ROWS_MAX) return bad(`не больше ${PLAN_ROWS_MAX} размеров за раз`);
    const values = [];
    for (const r of rows) {
      const v = validatePlanInput({ label: b.label, supplier: b.supplier, note: b.note, prod_dt: b.prod_dt,
        delivery_dt: b.delivery_dt, variant: r?.variant, qty: r?.qty });
      if (!v.ok) return bad(v.error);
      values.push(v.value);
    }
    const ids = [];
    const supplierId = await ensureSupplierId(values[0]?.supplier);
    for (const v of values) ids.push(await insertPlanItem({ ...v, supplier_id: supplierId }, session?.user_id));
    return ok({ ids });
  }

  if (action === "photo_set") {
    if (b.photo === undefined) return bad("нет фото");
    const v = validatePhotoInput({ key: b.key, photo: b.photo });
    if (!v.ok) return bad(v.error);
    // Товар — модель справочника: одно фото на модель, пишем в справочник, а не второй копией в план.
    if (await setModelPhoto(v.value.key, v.value.photo)) return ok();
    await setPlanPhoto(v.value.key, v.value.photo);
    return ok();
  }

  if (action === "photo_clear") {
    const v = validatePhotoInput({ key: b.key });
    if (!v.ok) return bad(v.error);
    await setModelPhoto(v.value.key, null);
    await clearPlanPhoto(v.value.key);
    return ok();
  }

  const id = posId(b?.id);
  if (!id) return bad("id required");
  const cur = await lockPlanItem(id);
  if (!cur) return bad("партия не найдена", 404);

  if (action === "update") {
    const pick = (k) => (b[k] === undefined ? cur[k] : b[k]);
    const v = validatePlanInput({ label: pick("label"), variant: pick("variant"), qty: pick("qty"), supplier: pick("supplier"),
      note: pick("note"), prod_dt: pick("prod_dt"), delivery_dt: pick("delivery_dt") });
    if (!v.ok) return bad(v.error);
    await updatePlanItem(id, { ...v.value, supplier_id: await ensureSupplierId(v.value.supplier) });
    return ok();
  }

  if (action === "delete") {
    await deletePlanItem(id);
    return ok();
  }

  return bad("unknown action");
}, { requireRole: "manager" });
