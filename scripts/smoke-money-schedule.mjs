// scripts/smoke-money-schedule.mjs — смоук «Графика» денег по товарам (миграция 080, Финансы → Деньги → «График»).
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-money-schedule.mjs 1 [base]
// Пишет ТОЛЬКО своё и только в кабинет #1: параметры товара по ключу `l:__smoke-money…` и временного наблюдателя
// (для проверки 403). Заказы, календарь (dds_movements), производственный план не трогает — сверяется до и после.
// Главная сверка — «одна цифра»: Σ платежей сетки по календарю = Σ строк платёжного календаря по заказам.
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
import { supplierMark, supplierSweep } from './lib/smokeSuppliers.mjs';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');
const { inflowEntries, buildMoneyGrid, PAYOUT_LAG_DAYS } = await import('../lib/moneySchedule.js');

const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук пишет в БД — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
let failed = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 400)}`);
  if (!cond) failed++;
};
const near = (a, b) => Math.abs(a - b) < 0.05;

async function cookieFor(userId) {
  const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [userId]);
  const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version, active_cabinet_id: null, touched_at: Date.now() },
    { password: process.env.SAAS_SESSION_SECRET, ttl: 7 * 86400 });
  return `saas_session=${encodeURIComponent(seal)}`;
}
const api = async (cookie, path, method = 'GET', body) => {
  const r = await fetch(`${BASE}/api/cabinets/${CAB}/${path}`, {
    method, headers: { cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const post = (cookie, body) => api(cookie, 'money-schedule', 'POST', body);

const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);

const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' }); // пароль — PGPASSFILE=/root/.pgpass-admin
await admin.connect();

const snapshot = async () => (await admin.query(
  `SELECT (SELECT md5(COALESCE(string_agg(id||':'||date||':'||amount||':'||status||':'||coalesce(source_ref,''), '|' ORDER BY id), '')) FROM tenant.dds_movements WHERE cabinet_id = $1) AS dds,
          (SELECT md5(COALESCE(string_agg(id||':'||qty||':'||coalesce(price_cny::text,''), '|' ORDER BY id), '')) FROM tenant.purchase_order_lines WHERE cabinet_id = $1) AS lines,
          (SELECT count(*)::int FROM tenant.production_plan_items WHERE cabinet_id = $1) AS plan,
          (SELECT count(*)::int FROM tenant.money_schedule_products WHERE cabinet_id = $1 AND key NOT LIKE 'l:\\_\\_smoke-money%') AS settings`, [CAB])).rows[0];

const KEY = `l:__smoke-money ${Date.now()}`;
const before = await snapshot();
let viewerId = null;
let supMark = null;
try {
  supMark = await supplierMark(admin, CAB);
  // ── Чтение ─────────────────────────────────────────────────────────────────
  const g0 = await api(own, 'money-schedule');
  check('GET → 200', g0.status === 200 && g0.data.ok === true, g0);
  const d = g0.data;
  check('ответ: outflows, qtyEntries, settings, planNoCost, today, lag, role',
    Array.isArray(d.outflows) && Array.isArray(d.qtyEntries) && typeof d.settings === 'object' && Array.isArray(d.planNoCost)
    && /^\d{4}-\d{2}-\d{2}$/.test(d.today || '') && d.lag === PAYOUT_LAG_DAYS && d.role === 'owner', Object.keys(d));
  check('контакт поставщика и документы в ответ не идут', !/supplier_contact|"files"/.test(JSON.stringify(d)));

  // Одна цифра: платежи сетки по календарю = строки календаря по заказам (план + факт).
  const [cal] = (await admin.query(
    `SELECT COALESCE(sum(amount), 0)::float8 AS s, count(*)::int AS n,
            COALESCE(sum(amount) FILTER (WHERE status = 'paid'), 0)::float8 AS paid
       FROM tenant.dds_movements WHERE cabinet_id = $1 AND source_ref LIKE 'order:%' AND status IN ('planned','paid') AND type = 'expense'`, [CAB])).rows;
  const firm = d.outflows.filter((e) => !e.estimate);
  const firmSum = firm.reduce((s, e) => s + e.amount, 0);
  check(`Σ платежей по календарю = календарь (${cal.n} строк, ${cal.s.toFixed(2)} ₽)`, near(firmSum, cal.s), { firmSum, cal });
  check('оплаченное = «оплачено» календаря', near(firm.filter((e) => e.done).reduce((s, e) => s + e.amount, 0), cal.paid));
  check('каждая запись платежа: товар, сумма > 0, дата', d.outflows.every((e) => e.groupKey && e.amount > 0 && (e.date || e.estimate)),
    d.outflows.find((e) => !(e.groupKey && e.amount > 0)));

  // Оценка доплаты = (Σ позиций ¥ − Σ оплат товара ¥) × плановый курс по незакрытым заказам — независимым SQL.
  const [rest] = (await admin.query(
    `SELECT COALESCE(sum(GREATEST(0, l.cny - COALESCE(p.cny, 0)) * o.rate_cny), 0)::float8 AS s
       FROM tenant.purchase_orders o
       JOIN (SELECT order_id, sum(qty * price_cny) AS cny FROM tenant.purchase_order_lines WHERE cabinet_id = $1 AND deleted_at IS NULL GROUP BY 1) l ON l.order_id = o.id
       LEFT JOIN (SELECT order_id, sum(amount) AS cny FROM tenant.purchase_order_payments
                   WHERE cabinet_id = $1 AND deleted_at IS NULL AND kind IN ('prepay','balance') GROUP BY 1) p ON p.order_id = o.id
      WHERE o.cabinet_id = $1 AND o.deleted_at IS NULL AND o.status <> 'closed' AND o.rate_cny > 0`, [CAB])).rows;
  const estRest = d.outflows.filter((e) => e.estimate && e.source === 'order').reduce((s, e) => s + e.amount, 0);
  check(`не внесённая доплата = независимый SQL (${rest.s.toFixed(2)} ₽)`, near(estRest, rest.s), { estRest, rest });

  // Те же штуки, что в производственном плане.
  const pp = await api(own, 'production-plan');
  const q = (xs) => xs.reduce((s, e) => s + Number(e.qty || 0), 0);
  check(`штуки = производственный план (${q(pp.data.entries || [])} шт)`, q(d.qtyEntries) === q(pp.data.entries || []), { a: q(d.qtyEntries), b: q(pp.data.entries || []) });

  // Сетка на реальных данных: Σ по товарам = итог, сальдо нарастающим в конце = поступления − платежи.
  const inf = inflowEntries(d.qtyEntries, d.settings, { today: d.today, lag: d.lag });
  const grid = buildMoneyGrid([...d.outflows, ...inf.entries], { mode: 'all', scale: 'week', today: d.today });
  const byGroups = grid.groups.reduce((s, g) => s + g.out, 0);
  check('Σ платежей по товарам = итог сетки', near(byGroups, grid.totals.out));
  const lastCol = grid.columns.at(-1)?.key;
  check('сальдо нарастающим в последней колонке = поступления − платежи в сетке', near(grid.running[lastCol] ?? 0, grid.totals.in - grid.totals.out));
  check('всё, что есть, — в сетке или учтено как оплачено раньше/без даты',
    near(grid.totals.out + grid.hidden.before + grid.hidden.noDate, d.outflows.reduce((s, e) => s + e.amount, 0)));

  // ── Запись параметров товара ───────────────────────────────────────────────
  check('параметры: сохранить → 200', (await post(own, { action: 'product_set', key: KEY, unit_payout: '1 234,5', sell_days: 30 })).status === 200);
  const s1 = (await api(own, 'money-schedule')).data.settings?.[KEY];
  check('параметры сохранены', s1?.unit_payout === 1234.5 && s1?.sell_days === 30, s1);
  check('плохие дни → 400', (await post(own, { action: 'product_set', key: KEY, sell_days: 0 })).status === 400);
  check('чужой ключ → 400', (await post(own, { action: 'product_set', key: 'x:order:1', unit_payout: 1 })).status === 400);
  check('неизвестное действие → 400', (await post(own, { action: 'nope' })).status === 400);
  check('сброс (оба пусто) → 200', (await post(own, { action: 'product_set', key: KEY, unit_payout: '', sell_days: '' })).status === 200);
  check('строка параметров удалена', (await api(own, 'money-schedule')).data.settings?.[KEY] === undefined);

  // ── Роли ──────────────────────────────────────────────────────────────────
  const [v] = (await admin.query(`INSERT INTO auth.users (email, password_hash, name, email_verified_at)
    VALUES ($1, 'x', '__smoke viewer', now()) RETURNING user_id`, [`__smoke_money_${Date.now()}@sysell`])).rows;
  viewerId = v.user_id;
  await admin.query(`INSERT INTO auth.memberships (user_id, cabinet_id, role) VALUES ($1, $2, 'viewer')`, [viewerId, CAB]);
  const viewer = await cookieFor(viewerId);
  const gv = await api(viewer, 'money-schedule');
  check('наблюдатель: чтение → 200, роль viewer', gv.status === 200 && gv.data.role === 'viewer', gv.status);
  check('наблюдатель: запись → 403', (await post(viewer, { action: 'product_set', key: KEY, unit_payout: 1 })).status === 403);
} finally {
  const dl = await admin.query(`DELETE FROM tenant.money_schedule_products WHERE cabinet_id=$1 AND key LIKE 'l:\\_\\_smoke-money%'`, [CAB]);
  if (dl.rowCount) console.log(`уборка: удалено ${dl.rowCount} строк параметров смоука`);
  if (viewerId) {
    await admin.query(`DELETE FROM auth.memberships WHERE user_id=$1`, [viewerId]);
    await admin.query(`DELETE FROM auth.users WHERE user_id=$1`, [viewerId]);
    console.log(`уборка: временный наблюдатель ${viewerId} удалён`);
  }
  const after = await snapshot();
  check('календарь, позиции заказов, план и чужие параметры — как до смоука', JSON.stringify(before) === JSON.stringify(after), { before, after });
  await supplierSweep(admin, CAB, supMark);
  await admin.end();
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
