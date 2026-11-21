#!/usr/bin/env node
// scripts/smoke-purchase-orders.mjs — смоук закупок заказами (спека 2026-10-27). Только кабинет #1.
// Создаёт заказ по примеру спеки §2 → сверяет calc (курс, логистика, инвариант суммы) → строки ДДС →
// «✓ Прибыла» → отправка на /deliveries → приёмка с недостачей → удаляет за собой (заказ мягко, ДДС → archived).
// Плюс защиты: оплаченная строка ДДС (отметка ставится админом) — сумма/удаление 400, дата 200;
// пустое «Принято» → 400; состав прибывшей отправки → 400.
// Запуск: node scripts/smoke-purchase-orders.mjs [cabinetId=1] [baseUrl]
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
import { supplierMark, supplierSweep } from './lib/smokeSuppliers.mjs';
for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');
const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук пишет в БД — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
let failed = 0;
const SMOKE_ACC = '__smoke касса';
let balToday = null, balSnapExisted = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 400)}`); if (!cond) failed++; };
const close = (a, b, eps = 0.01) => Math.abs(a - b) < eps;

async function cookieFor(userId) {
  const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [userId]);
  const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version, active_cabinet_id: null, touched_at: Date.now() },
    { password: process.env.SAAS_SESSION_SECRET, ttl: 7 * 86400 });
  return `saas_session=${encodeURIComponent(seal)}`;
}
const api = async (cookie, path, method = 'GET', body) => {
  const r = await fetch(`${BASE}/api/cabinets/${CAB}/${path}`, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);
// Админ-соединение — отметка «оплачено» в ДДС и уборка; пароль — PGPASSFILE=/root/.pgpass-admin.
const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' });
await admin.connect();
let orderId = null;
let paidRef = null;
let supMark = null;
try {
  supMark = await supplierMark(admin, CAB);
  const c = await api(own, 'purchase-orders', 'POST', { action: 'create', supplier: '__smoke purchase-orders', rate_cny: 11.9, order_dt: '2026-10-01' });
  check('create → id', c.status === 200 && c.data.id > 0, c);
  orderId = c.data.id;
  const P = (action, b) => api(own, 'purchase-orders', 'POST', { action, order_id: orderId, ...b });
  const cam = (await P('line_add', { label: 'камера', qty: 70, price_cny: 150, weight_kg: 0.3 })).data.id;
  const lin = (await P('line_add', { label: 'бельё', qty: 200, price_cny: 12.5, weight_kg: 0.1 })).data.id;
  const pre = (await P('pay_add', { kind: 'prepay', amount: 4000, rate: 11.46, plan_date: '2026-10-02' })).data.id;
  await P('pay_add', { kind: 'other', amount: 300, rate: 11.5 });
  const s1 = (await P('ship_add', { cargo_rub: 12000, ff_rub: 4000, lines: [{ line_id: cam, qty_shipped: 40 }, { line_id: lin, qty_shipped: 200 }] })).data.id;
  const over = await P('ship_add', { lines: [{ line_id: cam, qty_shipped: 31 }] });
  check('отправить больше заказанного → 400', over.status === 400, over);
  const s2 = (await P('ship_add', { cargo_rub: 5000 })).data.id; // по умолчанию — остаток 30 камер

  const v = (await api(own, `purchase-orders?id=${orderId}`)).data;
  const cl = v.calc.lines.find((l) => l.id === cam);
  check('эфф. курс', close(v.calc.rateEff, (4000 * 11.46 + 9000 * 11.9) / 13000, 1e-6), v.calc.rateEff);
  check('логистика камеры 157,14', close(cl.logisticsUnit, 11000 / 70), cl);
  const sum = v.calc.lines.reduce((s, l) => s + l.unitCost * l.qty, 0);
  check('инвариант суммы', close(sum, v.calc.goodsRub + v.calc.otherRub + v.calc.logisticsRub), { sum, calc: v.calc });
  check('ДДС: 2 оплаты + 3 строки логистики', v.dds.length === 5, v.dds);

  // (a) Оплаченная предоплата: сумму/курс и удаление — 400, дату — можно.
  paidRef = `order:${orderId}:pay:${pre}`;
  // Отметка «оплачено» прямо из заказа (21.11.2026) — action dds_paid, те же markPaid/unmarkPaid, что в календаре.
  const foreign = await P('dds_paid', { ref: `order:${orderId + 999999}:pay:${pre}`, paid: true });
  check('dds_paid: чужой заказ → 400', foreign.status === 400, foreign);
  const junk = await P('dds_paid', { ref: `order:${orderId}:pay:999999999`, paid: true });
  check('dds_paid: нет такой оплаты → 404', junk.status === 404, junk);
  const mk1 = await P('dds_paid', { ref: paidRef, paid: true });
  const st = async (ref) => (await admin.query(`SELECT status FROM tenant.dds_movements WHERE cabinet_id=$1 AND source_ref=$2 AND status<>'archived'`, [CAB, ref])).rows[0]?.status;
  check('dds_paid: отметить → paid', mk1.status === 200 && await st(paidRef) === 'paid', mk1);
  const un = await P('dds_paid', { ref: paidRef, paid: false });
  check('dds_paid: снять → planned', un.status === 200 && await st(paidRef) === 'planned', un);
  // Списание со счёта «Баланса» (21.11.2026): временный счёт __smoke, настоящие счета не трогаем.
  balToday = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
  balSnapExisted = (await admin.query(`SELECT 1 FROM tenant.balance_snapshot WHERE cabinet_id=$1 AND as_of_date=$2`, [CAB, balToday])).rowCount > 0;
  await admin.query(`INSERT INTO tenant.balance_account_catalog (cabinet_id, subject, account_name, sort_order) VALUES ($1,'person',$2,999)
                     ON CONFLICT (cabinet_id, subject, account_name) DO UPDATE SET archived = 0`, [CAB, SMOKE_ACC]);
  const realBefore = (await admin.query(`SELECT COALESCE(SUM(amount),0)::float8 s FROM tenant.balance_accounts WHERE cabinet_id=$1 AND as_of_date=$2 AND account_name<>$3`, [CAB, balToday, SMOKE_ACC])).rows[0].s;
  const accAmt = async () => Number((await admin.query(`SELECT amount FROM tenant.balance_accounts WHERE cabinet_id=$1 AND as_of_date=$2 AND account_name=$3`, [CAB, balToday, SMOKE_ACC])).rows[0]?.amount || 0);
  const badAcc = await P('dds_paid', { ref: paidRef, paid: true, account: { subject: 'person', account_name: '__нет такого' } });
  check('dds_paid: несуществующий счёт → 400 и отметки нет', badAcc.status === 400 && await st(paidRef) === 'planned', badAcc);
  const mk = await P('dds_paid', { ref: paidRef, paid: true, account: { subject: 'person', account_name: SMOKE_ACC } });
  const payRub = Number((await admin.query(`SELECT amount FROM tenant.dds_movements WHERE cabinet_id=$1 AND source_ref=$2 AND status='paid'`, [CAB, paidRef])).rows[0]?.amount);
  check('ДДС: предоплата отмечена оплаченной (из заказа)', mk.status === 200 && await st(paidRef) === 'paid', mk);
  check('счёт баланса уменьшен на сумму платежа', Math.abs(await accAmt() + payRub) < 0.01, { acc: await accAmt(), payRub });
  const ov = (await api(own, `purchase-orders?id=${orderId}`)).data;
  check('GET заказа (владелец): счета баланса и списание', ov.balanceAccounts?.some((a) => a.account_name === SMOKE_ACC)
    && ov.cashMoves?.some((x) => x.source_ref === paidRef && x.account_name === SMOKE_ACC), { acc: ov.balanceAccounts?.length, moves: ov.cashMoves });
  const unb = await P('dds_paid', { ref: paidRef, paid: false });
  check('снятие отметки вернуло деньги на счёт', unb.status === 200 && Math.abs(await accAmt()) < 0.01, { acc: await accAmt() });
  const mk2 = await P('dds_paid', { ref: paidRef, paid: true, account: { subject: 'person', account_name: SMOKE_ACC } });
  check('повторная отметка списала снова один раз', mk2.status === 200 && Math.abs(await accAmt() + payRub) < 0.01, { acc: await accAmt() });
  const realAfter = (await admin.query(`SELECT COALESCE(SUM(amount),0)::float8 s FROM tenant.balance_accounts WHERE cabinet_id=$1 AND as_of_date=$2 AND account_name<>$3`, [CAB, balToday, SMOKE_ACC])).rows[0].s;
  check('настоящие счета не тронуты', !balSnapExisted || Math.abs(realAfter - realBefore) < 0.01, { realBefore, realAfter });
  const view = (await api(own, `purchase-orders?id=${orderId}`)).data;
  check('GET заказа: dds несёт статус и сумму', view.dds.some((x) => x.source_ref === paidRef && x.status === 'paid' && x.amount > 0), view.dds);
  const cargoRef = view.dds.find((x) => /:ship:\d+:cargo$/.test(x.source_ref))?.source_ref;
  if (cargoRef) {
    const c1 = await P('dds_paid', { ref: cargoRef, paid: true });
    check('dds_paid: логистика отправки → paid', c1.status === 200 && await st(cargoRef) === 'paid', c1);
    const c2 = await P('dds_paid', { ref: cargoRef, paid: false });
    check('dds_paid: логистика снята → planned', c2.status === 200 && await st(cargoRef) === 'planned', c2);
  } else check('есть строка логистики отправки для проверки', false, view.dds);
  const payAmt = await P('pay_update', { id: pre, amount: 4100 });
  check('оплачено: pay_update сумма → 400', payAmt.status === 400, payAmt);
  const payRate = await P('pay_update', { id: pre, rate: 12 });
  check('оплачено: pay_update курс → 400', payRate.status === 400, payRate);
  const payDate = await P('pay_update', { id: pre, plan_date: '2026-10-03' });
  check('оплачено: pay_update дата → 200', payDate.status === 200, payDate);
  const payDel = await P('pay_delete', { id: pre });
  check('оплачено: pay_delete → 400', payDel.status === 400, payDel);
  const ordDel = await P('delete', {});
  check('оплачено: удалить заказ → 400', ordDel.status === 400, ordDel);

  await P('ship_arrived', { id: s1 });
  const del = (await api(own, 'deliveries?status=waiting')).data;
  const it = del.items.find((x) => x.key === `s${s1}`);
  check('отправка на /deliveries', !!it && it.ordered === 240, del.items?.map((x) => x.key));
  const camLine = it.lines.find((l) => Number(l.line_id) === cam);
  // (b) Пустое «Принято» — не ноль.
  const emptyAcc = await api(own, 'deliveries', 'POST', { action: 'ship_accept_line', shipment_id: s1, id: camLine.id, qty_accepted: '' });
  check('ship_accept_line пусто → 400', emptyAcc.status === 400, emptyAcc);
  const badSid = await api(own, 'deliveries', 'POST', { action: 'ship_accept_line', shipment_id: 'abc', id: camLine.id, qty_accepted: 1 });
  check('ship_* без shipment_id → 400', badSid.status === 400, badSid);
  // (c) Состав прибывшей отправки не меняется.
  const arrLines = await P('ship_update', { id: s1, lines: [{ line_id: cam, qty_shipped: 39 }, { line_id: lin, qty_shipped: 200 }] });
  check('ship_update состав прибывшей → 400', arrLines.status === 400, arrLines);
  await api(own, 'deliveries', 'POST', { action: 'ship_accept_line', shipment_id: s1, id: camLine.id, qty_accepted: 38 });
  const done = await api(own, 'deliveries', 'POST', { action: 'ship_done', shipment_id: s1 });
  check('ship_done', done.status === 200, done);
  const v2 = (await api(own, `purchase-orders?id=${orderId}`)).data;
  const cl2 = v2.calc.lines.find((l) => l.id === cam);
  check('недостача 2 шт, логистика не изменилась', cl2.shortage === 2 && close(cl2.logisticsUnit, 11000 / 70), cl2);
  const delAcc = await P('delete', {});
  check('нельзя удалить заказ с принятой отправкой', delAcc.status === 400, delAcc);
  const old = await api(own, 'purchases', 'POST', { supplier_name: 'x', qty: 1 });
  check('старые партии — 410', old.status === 410, old);
  void s2;
} finally {
  if (balToday) {
    // Уборка баланса: журнал списаний заказа, временный счёт, снапшот на сегодня — если его создал тест.
    if (orderId) await admin.query(`DELETE FROM tenant.balance_cash_moves WHERE cabinet_id=$1 AND source_ref LIKE $2`, [CAB, `order:${orderId}:%`]);
    await admin.query(`DELETE FROM tenant.balance_accounts WHERE cabinet_id=$1 AND account_name=$2`, [CAB, SMOKE_ACC]);
    await admin.query(`DELETE FROM tenant.balance_account_catalog WHERE cabinet_id=$1 AND account_name=$2`, [CAB, SMOKE_ACC]);
    if (!balSnapExisted) {
      await admin.query(`DELETE FROM tenant.balance_accounts WHERE cabinet_id=$1 AND as_of_date=$2`, [CAB, balToday]);
      await admin.query(`DELETE FROM tenant.balance_snapshot WHERE cabinet_id=$1 AND as_of_date=$2`, [CAB, balToday]);
    } else {
      await admin.query(`UPDATE tenant.balance_snapshot SET cash_on_hand = (SELECT COALESCE(SUM(amount),0) FROM tenant.balance_accounts
                         WHERE cabinet_id=$1 AND as_of_date=$2) WHERE cabinet_id=$1 AND as_of_date=$2`, [CAB, balToday]);
    }
  }
  if (orderId) {
    // Уборка — от админа: снять приёмку и удалить тестовый заказ целиком (строки ДДС → archived).
    await admin.query(`UPDATE tenant.dds_movements SET status='archived' WHERE cabinet_id=$1 AND source_ref LIKE $2 AND status='paid'`, [CAB, `order:${orderId}:%`]);
    await admin.query(`UPDATE tenant.dds_movements SET status='archived' WHERE cabinet_id=$1 AND source_ref LIKE $2 AND status='planned'`, [CAB, `order:${orderId}:%`]);
    for (const t of ['purchase_shipment_lines']) await admin.query(`DELETE FROM tenant.${t} WHERE cabinet_id=$1 AND shipment_id IN (SELECT id FROM tenant.purchase_shipments WHERE cabinet_id=$1 AND order_id=$2)`, [CAB, orderId]);
    for (const t of ['purchase_shipments', 'purchase_order_payments', 'purchase_order_lines']) await admin.query(`DELETE FROM tenant.${t} WHERE cabinet_id=$1 AND order_id=$2`, [CAB, orderId]);
    await admin.query(`DELETE FROM tenant.purchase_orders WHERE cabinet_id=$1 AND id=$2`, [CAB, orderId]);
    console.log(`уборка: заказ ${orderId} удалён`);
  }
  await supplierSweep(admin, CAB, supMark);
  await admin.end();
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
