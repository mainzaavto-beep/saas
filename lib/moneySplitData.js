// lib/moneySplitData.js — данные «Распределения денег» (28.12.2026). Внутри withTenant, запросы последовательно.
// Своих формул денег нет: выплата — loadPayoutForecasts (контракт §21), товар и налог — канон прибыли площадки.
import { tenantQuery, DatabaseSync } from "./db.js";
import { addDays } from "./paymentCalendar.js";
import { loadPayoutForecasts, receivePayout, unmarkPaid } from "./paymentCalendarData.js";
import { wbProfitCabinet } from "./wbMetrics.js";
import { ozProfitCabinet } from "./ozonMetrics.js";
import { httpError } from "./ddsData.js";
import { splitPayout, envelopeBalances, validateSpend, isDate, parseAmount, DEV_PCT, ENVELOPES } from "./moneySplit.js";

export const BACK_DAYS = 60, AHEAD_DAYS = 21;

const SPLIT_COLS = `id::int AS id, payout_ref, platform, pay_date::text AS pay_date, win_from::text AS win_from, win_to::text AS win_to,
  amount::float8 AS amount, cogs::float8 AS cogs, tax::float8 AS tax, dev_pct::float8 AS dev_pct, to_goods::float8 AS to_goods,
  to_tax::float8 AS to_tax, to_dev::float8 AS to_dev, to_owner::float8 AS to_owner, shortage::float8 AS shortage`;

// Сколько нужно на товар и налоги за окно выплаты + сколько проданных строк без себестоимости.
async function windowNeeds(f, shopTax) {
  const db = new DatabaseSync(f.platform);
  const canon = f.platform === "wb" ? wbProfitCabinet : ozProfitCabinet;
  const p = await canon(db, shopTax?.[f.platform], { from: f.winFrom, to: f.winTo });
  const r = await db.prepare(
    `SELECT COUNT(*) AS n FROM order_costs
      WHERE is_return = 0 AND COALESCE(cost, 0) = 0 AND cost_value_retail > 0
        AND substr(sale_dt,1,10) >= ? AND substr(sale_dt,1,10) <= ?`).get(f.winFrom, f.winTo);
  return { cogs: p.cogs, tax: p.tax, noCost: Number(r?.n || 0) };
}

const receivedRows = () => tenantQuery(
  `SELECT id::int AS id, source_ref, date, amount::float8 AS amount FROM tenant.dds_movements
    WHERE source_kind = 'mp_payout' AND status = 'paid' AND source_ref IS NOT NULL`);

export async function loadMoneySplit({ cabinetId, shopTax, today }) {
  const splits = await tenantQuery(`SELECT ${SPLIT_COLS} FROM tenant.payout_splits WHERE reverted_at IS NULL ORDER BY pay_date DESC, id DESC`);
  const done = new Set(splits.map((s) => s.payout_ref));
  const received = new Map((await receivedRows()).map((r) => [r.source_ref, r]));
  const forecasts = await loadPayoutForecasts({ cabinetId, from: addDays(today, -BACK_DAYS), to: addDays(today, AHEAD_DAYS), today });
  const payouts = splits.map((s) => ({ ref: s.payout_ref, platform: s.platform, date: s.pay_date, winFrom: s.win_from, winTo: s.win_to,
    status: "done", noCost: 0, amount: s.amount, cogs: s.cogs, tax: s.tax, profit: Math.round((s.amount - s.cogs - s.tax) * 100) / 100,
    devPct: s.dev_pct, toGoods: s.to_goods, toTax: s.to_tax, toDev: s.to_dev, toOwner: s.to_owner, shortage: s.shortage }));
  for (const f of forecasts) {
    if (done.has(f.ref)) continue;
    const got = received.get(f.ref);
    const need = await windowNeeds(f, shopTax);
    payouts.push({ ref: f.ref, platform: f.platform, date: got?.date || f.date, winFrom: f.winFrom, winTo: f.winTo,
      status: got ? "received" : f.accruing ? "accruing" : f.date > today ? "waiting" : "due",
      noCost: need.noCost, ...splitPayout({ amount: got ? got.amount : f.amount, ...need }) });
  }
  payouts.sort((a, b) => b.date.localeCompare(a.date) || a.ref.localeCompare(b.ref));
  const spends = await tenantQuery(
    `SELECT id::int AS id, envelope, spent_on::text AS date, amount::float8 AS amount, note
       FROM tenant.envelope_spends WHERE deleted_at IS NULL ORDER BY spent_on DESC, id DESC`);
  return { today, devPct: DEV_PCT, envelopes: ENVELOPES.map(({ key, label }) => ({ key, label, ...envelopeBalances(splits, spends)[key] })), payouts, spends };
}

// «Получено, разложил». Все проверки — до первой записи (withCabinet коммитит и ответ с ошибкой).
export async function distributePayout({ ref, date, amount }, { cabinetId, shopTax, today, userId }) {
  const m = /^(wb):(\d{4}-\d{2}-\d{2})$|^(ozon):(\d{4}-\d{2})-[12]$/.exec(String(ref || ""));
  if (!m) throw httpError("ref выплаты");
  if ((await tenantQuery(`SELECT 1 FROM tenant.payout_splits WHERE payout_ref = $1 AND reverted_at IS NULL`, [ref])).length) throw httpError("выплата уже разложена", 409);
  const f = (await loadPayoutForecasts({ cabinetId, from: addDays(today, -BACK_DAYS), to: addDays(today, AHEAD_DAYS), today })).find((x) => x.ref === ref);
  if (!f) throw httpError("выплата не найдена", 404);
  if (f.accruing) throw httpError("период выплаты ещё не закрыт — суммы изменятся");
  const got = (await receivedRows()).find((r) => r.source_ref === ref);
  const sum = got ? got.amount : parseAmount(amount), day = got ? got.date : date;
  if (sum === null) throw httpError("укажите сумму, которая пришла");
  if (!isDate(day)) throw httpError("дата обязательна");
  if (!got && day > today) throw httpError("дата получения — не позже сегодня");
  const s = splitPayout({ amount: sum, ...(await windowNeeds(f, shopTax)) });
  if (!got) await receivePayout({ ref, platform: f.platform, date: day, amount: sum, amount_planned: f.amount });
  await tenantQuery(
    `INSERT INTO tenant.payout_splits (cabinet_id, payout_ref, platform, pay_date, win_from, win_to, amount, cogs, tax, dev_pct,
       to_goods, to_tax, to_dev, to_owner, shortage, created_by)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3::date, $4::date, $5::date, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [ref, f.platform, day, f.winFrom, f.winTo, s.amount, s.cogs, s.tax, s.devPct, s.toGoods, s.toTax, s.toDev, s.toOwner, s.shortage, userId]);
}

// Отмена: снимает «получено» в ДДС, unmarkPaid сам возвращает раскладку.
export async function undoPayout(ref) {
  const got = (await receivedRows()).find((r) => r.source_ref === ref);
  if (!got) throw httpError("выплата не отмечена полученной", 404);
  await unmarkPaid(got.id);
}

export async function addSpend(b, { today, userId }) {
  const e = validateSpend(b, today);
  if (e) throw httpError(e);
  return (await tenantQuery(
    `INSERT INTO tenant.envelope_spends (cabinet_id, envelope, spent_on, amount, note, created_by)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2::date, $3, $4, $5) RETURNING id::int AS id`,
    [b.envelope, b.date, parseAmount(b.amount), String(b.note || "").trim().slice(0, 300) || null, userId]))[0].id;
}

export async function deleteSpend(id) {
  const r = await tenantQuery(`UPDATE tenant.envelope_spends SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [Number(id) || 0]);
  if (!r.length) throw httpError("трата не найдена", 404);
}
