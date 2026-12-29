#!/usr/bin/env node
// scripts/smoke-money-split.mjs — смоук «Распределения денег» (28.12.2026), только кабинет #1.
// Сверка с «Планом поступлений» и /pnl; полный цикл на одной выплате: разложить → повтор 409 → потратить → отменить.
// Свои строки (трата, раскладка, запись ДДС) убирает. Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-money-split.mjs 1
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { sealData } from 'iron-session';
for (const l of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query, withTenant, tenantQuery } = await import('../lib/db.js');
const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('только кабинет #1'); process.exit(2); }
let bad = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + JSON.stringify(d).slice(0, 300)}`); if (!c) bad++; };
const cookieOf = async (id) => {
  const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [id]);
  return `saas_session=${encodeURIComponent(await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version,
    active_cabinet_id: null, touched_at: Date.now() }, { password: process.env.SAAS_SESSION_SECRET, ttl: 3600 }))}`;
};
const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const owner = await cookieOf(owner_user_id);
const api = async (path, body, cookie = owner) => {
  const r = await fetch(`http://127.0.0.1:3200/api/cabinets/${CAB}/${path}`, { method: body ? 'POST' : 'GET',
    headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { s: r.status, d: await r.json() };
};
const near = (a, b, e = 0.02) => Math.abs(a - b) < e;
const env = (d) => Object.fromEntries(d.envelopes.map((x) => [x.key, x.left]));

const g = await api('money-split');
ok('GET 200, выплаты есть', g.s === 200 && g.d.payouts.length > 0, g.d);
for (const p of g.d.payouts) if (p.amount > 0) ok(`${p.ref}: Σ раскладки = выплате ${p.amount}`, near(p.toGoods + p.toTax + p.toDev + p.toOwner, p.amount), p);

const open = g.d.payouts.filter((p) => p.status === 'due');
const months = [...new Set(open.map((p) => p.date.slice(0, 7)))];
for (const m of months) {
  const inc = await api(`payment-calendar?kind=income&month=${m}`);
  const items = inc.d.weeks.flatMap((w) => w.days.flatMap((x) => x.items));
  for (const p of open.filter((x) => x.date.startsWith(m))) {
    const it = items.find((x) => x.ref === p.ref);
    ok(`${p.ref}: сумма = «План поступлений»`, it && near(it.amount, p.amount), { it, p });
  }
}
const other = await query(`SELECT user_id, role FROM auth.memberships WHERE cabinet_id = $1 AND role <> 'owner' LIMIT 1`, [CAB]);
if (other[0]) ok(`${other[0].role}: 403`, (await api('money-split', null, await cookieOf(other[0].user_id))).s === 403);
else console.log('NOTE  сотрудников без роли owner нет — 403 проверяет только гард');

const t = open[0];
if (!t) { console.log('NOTE  нет неразложенной выплаты — цикл записи пропущен'); process.exit(bad ? 1 : 0); }
const count = () => withTenant(CAB, async () => (await tenantQuery(`SELECT count(*)::int AS n, COALESCE(sum(amount),0)::float8 AS s FROM tenant.dds_movements WHERE status <> 'archived'`))[0]);
const dds0 = await count(), e0 = env(g.d);
let spendId = null, placed = false;
try {
  const acc = g.d.payouts.find((p) => p.status === 'accruing');
  if (acc) ok('незакрытый период → 400', (await api('money-split', { action: 'distribute', ref: acc.ref, amount: 1, date: g.d.today })).s === 400);
  ok('без суммы → 400', (await api('money-split', { action: 'distribute', ref: t.ref, amount: '', date: g.d.today })).s === 400);
  ok('без изменений после отказов', JSON.stringify(await count()) === JSON.stringify(dds0));
  const sum = Math.round((t.amount + 1000) * 100) / 100;
  const r = await api('money-split', { action: 'distribute', ref: t.ref, amount: sum, date: t.date }); placed = r.s === 200;
  ok('разложить 200', placed, r.d);
  ok('повтор → 409', (await api('money-split', { action: 'distribute', ref: t.ref, amount: sum, date: t.date })).s === 409);
  const a = (await api('money-split')).d, p = a.payouts.find((x) => x.ref === t.ref);
  ok('фактическая сумма; товар и налог прежние', p.status === 'done' && near(p.amount, sum) && near(p.cogs, t.cogs) && near(p.tax, t.tax), p);
  ok('конверты выросли на раскладку', near(env(a).goods - e0.goods, p.toGoods) && near(env(a).tax - e0.tax, p.toTax) && near(env(a).dev - e0.dev, p.toDev), a.envelopes);
  ok('в ДДС ровно одна новая строка', (await count()).n === dds0.n + 1);
  const sp = await api('money-split', { action: 'spend', envelope: 'tax', amount: 123.45, date: a.today, note: 'смоук' }); spendId = sp.d.id;
  ok('трата уменьшает конверт', near(env((await api('money-split')).d).tax, env(a).tax - 123.45), sp.d);
} finally {
  if (spendId) ok('удалить трату', (await api('money-split', { action: 'spend_delete', id: spendId })).s === 200);
  if (placed) ok('отменить раскладку', (await api('money-split', { action: 'undo', ref: t.ref })).s === 200);
}
const z = (await api('money-split')).d;
ok('конверты как до смоука', JSON.stringify(env(z)) === JSON.stringify(e0), env(z));
ok('выплата снова ждёт', z.payouts.find((x) => x.ref === t.ref)?.status === 'due');
ok('ДДС как до смоука', JSON.stringify(await count()) === JSON.stringify(dds0));
// физическая уборка своих погашенных строк
const start = `now() - interval '10 minutes'`;
execFileSync('psql', ['-h', 'localhost', '-U', 'postgres', '-d', 'saas', '-v', 'ON_ERROR_STOP=1', '-c',
  `DELETE FROM tenant.envelope_spends WHERE cabinet_id = 1 AND id = ${Number(spendId) || 0} AND deleted_at IS NOT NULL;
   DELETE FROM tenant.payout_splits WHERE cabinet_id = 1 AND payout_ref = '${t.ref}' AND reverted_at > ${start};`]);
console.log(bad ? `ПРОВАЛЕНО: ${bad}` : 'ВСЁ ЗЕЛЁНОЕ');
process.exit(bad ? 1 : 0);
