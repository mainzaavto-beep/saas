// lib/productionPlanData.js — БД «Производственного плана» (миграция 079): будущие партии, вписанные руками, и
// фото товаров для сетки. Всё внутри withTenant (одна транзакция роута), запросы последовательно.
// Правила — lib/productionPlan.js. Позиции заказов сюда не пишутся — они читаются из «Закупок» как есть.
import { tenantQuery } from "./db.js";

const COLS = `id, supplier, label, variant, qty, prod_dt::text AS prod_dt, delivery_dt::text AS delivery_dt, note`;
const rowOf = (r) => ({ id: Number(r.id), supplier: r.supplier || null, label: r.label, variant: r.variant || null,
  qty: Number(r.qty), prod_dt: r.prod_dt || null, delivery_dt: r.delivery_dt || null, note: r.note || null });

// Живые партии плана.
export async function loadPlanItems() {
  const rows = await tenantQuery(
    `SELECT ${COLS} FROM tenant.production_plan_items WHERE deleted_at IS NULL ORDER BY id`);
  return rows.map(rowOf);
}

// Одна живая партия под блокировкой (правка / удаление).
export async function lockPlanItem(id) {
  const rows = await tenantQuery(
    `SELECT ${COLS} FROM tenant.production_plan_items WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
  return rows.length ? rowOf(rows[0]) : null;
}

export async function insertPlanItem(v, userId) {
  const rows = await tenantQuery(
    `INSERT INTO tenant.production_plan_items (cabinet_id, supplier, label, variant, qty, prod_dt, delivery_dt, note, created_by, supplier_id)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5::date, $6::date, $7, $8, $9) RETURNING id`,
    [v.supplier, v.label, v.variant, v.qty, v.prod_dt, v.delivery_dt, v.note, userId || null, v.supplier_id ?? null]);
  return Number(rows[0].id);
}

export async function updatePlanItem(id, v) {
  await tenantQuery(
    `UPDATE tenant.production_plan_items
        SET supplier = $2, label = $3, variant = $4, qty = $5, prod_dt = $6::date, delivery_dt = $7::date, note = $8,
            supplier_id = $9, updated_at = now()
      WHERE id = $1 AND deleted_at IS NULL`,
    [id, v.supplier, v.label, v.variant, v.qty, v.prod_dt, v.delivery_dt, v.note, v.supplier_id ?? null]);
}

// Удаление мягкое: строка остаётся в БД с deleted_at.
export async function deletePlanItem(id) {
  await tenantQuery(
    `UPDATE tenant.production_plan_items SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL`, [id]);
}

// Фото товаров: ключ товара в сетке → data-URL.
export async function loadPlanPhotos() {
  const rows = await tenantQuery(`SELECT key, photo FROM tenant.production_plan_photos ORDER BY key`);
  return Object.fromEntries(rows.map((r) => [r.key, r.photo]));
}

export async function setPlanPhoto(key, photo) {
  await tenantQuery(
    `INSERT INTO tenant.production_plan_photos (cabinet_id, key, photo)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2)
     ON CONFLICT (cabinet_id, key) DO UPDATE SET photo = EXCLUDED.photo, updated_at = now()`, [key, photo]);
}

export async function clearPlanPhoto(key) {
  await tenantQuery(`DELETE FROM tenant.production_plan_photos WHERE key = $1`, [key]);
}
