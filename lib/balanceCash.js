// lib/balanceCash.js — списание со счёта «Баланса» при отметке оплаты в заказе закупки (21.11.2026, владелец:
// «пусть деньги на счетах уменьшаются при отметке оплаты со счёта карго»).
//
// Счета баланса — ручные суммы в снапшоте на дату (tenant.balance_accounts), «Деньги на счетах» = их сумма
// (balance_snapshot.cash_on_hand). Списание идёт в снапшот на СЕГОДНЯ: если его нет — он заводится копией
// последнего (как делает сама страница при первой правке), затем у выбранного счёта сумма уменьшается.
// Снятие отметки возвращает ту же сумму на тот же счёт — в снапшот на сегодня. Журнал tenant.balance_cash_moves
// (миграция 091): одно действующее списание на платёж (source_ref). Вызывать внутри транзакции withTenant.
import { tenantQuery } from "./db.js";

const SNAP_COLS = ["cash_on_hand", "mp_balance", "stock_value", "stock_in_transit", "receivables", "other_assets",
  "payables", "loans", "owner_equity", "retained_earnings", "other_liabilities", "ff_stock", "in_production",
  "supplier_debt", "supplier_paid", "note", "receivables_list"];

export async function balanceAccountsCatalog() {
  return tenantQuery(
    `SELECT subject, account_name FROM tenant.balance_account_catalog WHERE archived = 0 ORDER BY sort_order, account_name`);
}

// Снапшот на дату: есть — как есть; нет — копия последнего раньше (поля, дебиторка, счета).
async function ensureSnapshot(date) {
  const cur = await tenantQuery(`SELECT id FROM tenant.balance_snapshot WHERE as_of_date = $1 FOR UPDATE`, [date]);
  if (cur.length) return;
  const prev = (await tenantQuery(
    `SELECT as_of_date FROM tenant.balance_snapshot WHERE as_of_date < $1 ORDER BY as_of_date DESC LIMIT 1`, [date]))[0];
  if (prev) {
    await tenantQuery(
      `INSERT INTO tenant.balance_snapshot (cabinet_id, as_of_date, ${SNAP_COLS.join(", ")})
       SELECT cabinet_id, $1, ${SNAP_COLS.join(", ")} FROM tenant.balance_snapshot WHERE as_of_date = $2`, [date, prev.as_of_date]);
    await tenantQuery(
      `INSERT INTO tenant.balance_accounts (cabinet_id, as_of_date, subject, account_name, amount)
       SELECT cabinet_id, $1, subject, account_name, amount FROM tenant.balance_accounts WHERE as_of_date = $2`,
      [date, prev.as_of_date]);
  } else {
    await tenantQuery(
      `INSERT INTO tenant.balance_snapshot (cabinet_id, as_of_date) VALUES (current_setting('app.cabinet_id')::bigint, $1)`, [date]);
  }
}

async function addToAccount(date, subject, accountName, delta) {
  await ensureSnapshot(date);
  await tenantQuery(
    `INSERT INTO tenant.balance_accounts (cabinet_id, as_of_date, subject, account_name, amount)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4)
     ON CONFLICT (cabinet_id, as_of_date, subject, account_name) DO UPDATE SET amount = tenant.balance_accounts.amount + EXCLUDED.amount`,
    [date, subject, accountName, delta]);
  // «Деньги на счетах» снапшота = Σ счетов (как считает страница) — для истории и графика.
  await tenantQuery(
    `UPDATE tenant.balance_snapshot SET cash_on_hand =
       (SELECT COALESCE(SUM(amount), 0) FROM tenant.balance_accounts WHERE as_of_date = $1) WHERE as_of_date = $1`, [date]);
}

export async function activeMove(ref) {
  return (await tenantQuery(
    `SELECT id, subject, account_name, amount::float8 AS amount, applied_date FROM tenant.balance_cash_moves
      WHERE source_ref = $1 AND reverted_at IS NULL`, [ref]))[0] || null;
}

// Списать amount ₽ со счёта (subject, account_name) за платёж ref. Счёт — только из каталога баланса.
export async function debitForPayment({ ref, subject, accountName, amount, date, userId }) {
  const a = Math.round((Number(amount) || 0) * 100) / 100;
  if (!(a > 0)) return null;
  const ok = (await tenantQuery(
    `SELECT 1 FROM tenant.balance_account_catalog WHERE archived = 0 AND subject = $1 AND account_name = $2`, [subject, accountName])).length;
  if (!ok) throw Object.assign(new Error(`счёт «${accountName}» не найден в балансе`), { status: 400 });
  if (await activeMove(ref)) return null; // уже списано
  await addToAccount(date, subject, accountName, -a);
  await tenantQuery(
    `INSERT INTO tenant.balance_cash_moves (cabinet_id, source_ref, subject, account_name, amount, applied_date, created_by)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5, $6)`, [ref, subject, accountName, a, date, userId ?? null]);
  return { subject, accountName, amount: a };
}

// Вернуть списанное за платёж ref (если было) — на тот же счёт, в снапшот на date.
export async function revertForPayment({ ref, date }) {
  const m = await activeMove(ref);
  if (!m) return null;
  await addToAccount(date, m.subject, m.account_name, Number(m.amount));
  await tenantQuery(`UPDATE tenant.balance_cash_moves SET reverted_at = now(), reverted_date = $2 WHERE id = $1`, [m.id, date]);
  return { subject: m.subject, accountName: m.account_name, amount: Number(m.amount) };
}

// Действующие списания по заказу — для подписи «списано с …» у кнопки оплаты.
export async function movesForOrder(orderId) {
  return tenantQuery(
    `SELECT source_ref, account_name, amount::float8 AS amount, applied_date FROM tenant.balance_cash_moves
      WHERE source_ref LIKE $1 AND reverted_at IS NULL`, [`order:${Number(orderId)}:%`]);
}
