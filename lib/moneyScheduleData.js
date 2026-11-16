// lib/moneyScheduleData.js — БД «Графика» денег по товарам (миграция 080). Всё внутри withTenant (одна транзакция
// роута), запросы последовательно. Правила — lib/moneySchedule.js. dds_movements здесь только ЧИТАЕТСЯ (запись —
// только lib/paymentCalendarData.js, гард ddsGuard).
import { tenantQuery } from "./db.js";

// Строки платёжного календаря по заказам закупки: оплаты (order:<id>:pay:<pid>) и логистика отправок
// (order:<id>:ship:<sid>:cargo|ff), план и факт. Архивные (заказ/оплата удалены) — нет.
export async function loadOrderMovements() {
  return tenantQuery(
    `SELECT id, source_ref, date, amount::float8 AS amount, status
       FROM tenant.dds_movements
      WHERE source_ref LIKE 'order:%' AND status IN ('planned', 'paid') AND type = 'expense'
      ORDER BY date, id`);
}

// Параметры прогноза поступлений по товару: { [key]: { unit_payout, sell_days } }.
export async function loadProductSettings() {
  const rows = await tenantQuery(
    `SELECT key, unit_payout::float8 AS unit_payout, sell_days FROM tenant.money_schedule_products ORDER BY key`);
  return Object.fromEntries(rows.map((r) => [r.key, {
    unit_payout: r.unit_payout == null ? null : Number(r.unit_payout), sell_days: r.sell_days == null ? null : Number(r.sell_days) }]));
}

// Оба поля пустые — строка удаляется (товар без прогноза).
export async function setProductSettings({ key, unit_payout, sell_days }, userId) {
  if (unit_payout == null && sell_days == null) {
    await tenantQuery(`DELETE FROM tenant.money_schedule_products WHERE key = $1`, [key]);
    return;
  }
  await tenantQuery(
    `INSERT INTO tenant.money_schedule_products (cabinet_id, key, unit_payout, sell_days, updated_by)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4)
     ON CONFLICT (cabinet_id, key) DO UPDATE
       SET unit_payout = EXCLUDED.unit_payout, sell_days = EXCLUDED.sell_days, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, unit_payout, sell_days, userId || null]);
}
