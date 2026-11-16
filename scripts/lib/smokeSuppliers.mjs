// scripts/lib/smokeSuppliers.mjs — смоуки, создающие заказы/партии/алиасы, заводят поставщиков (ensureSupplierId,
// миграция 084). Метка до прогона и уборка после: удаляются только поставщики, созданные во время смоука и ни на что
// не ссылающиеся (живые и удалённые строки заказов/алиасов/плана/архива проверяются все).
export async function supplierMark(admin, cab) {
  const r = await admin.query(`SELECT COALESCE(max(id), 0)::bigint AS m FROM tenant.suppliers WHERE cabinet_id = $1`, [cab]);
  return Number(r.rows[0].m);
}

export async function supplierSweep(admin, cab, mark) {
  if (mark == null) return 0;
  const r = await admin.query(
    `DELETE FROM tenant.suppliers s WHERE s.cabinet_id = $1 AND s.id > $2
       AND NOT EXISTS (SELECT 1 FROM tenant.purchase_orders t WHERE t.cabinet_id = s.cabinet_id AND t.supplier_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM tenant.supplier_article_aliases t WHERE t.cabinet_id = s.cabinet_id AND t.supplier_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM tenant.production_plan_items t WHERE t.cabinet_id = s.cabinet_id AND t.supplier_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM tenant.purchases t WHERE t.cabinet_id = s.cabinet_id AND t.supplier_id = s.id)`,
    [cab, mark]);
  return r.rowCount;
}
