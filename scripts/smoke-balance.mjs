// Смоук «Баланса» (21.11.2026, автосохранение): POST снапшота на тестовую дату → GET отдаёт счета,
// дебиторку, каталог; история считает итоги (раньше читала несуществующие колонки → нули);
// повторный POST (как делает автосохранение) не задваивает счета. Тестовая дата 2001-01-01 —
// за собой убирает. Только кабинет #1. Запуск: node scripts/smoke-balance.mjs [1] [baseUrl]
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query, withTenant, tenantQuery } = await import('../lib/db.js');
const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
const tq = (sql, params = []) => withTenant(CAB, () => tenantQuery(sql, params));
const D = '2001-01-01';

let failed = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!cond) failed++;
};
const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [owner_user_id]);
const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version,
  active_cabinet_id: null, touched_at: Date.now() }, { password: process.env.SAAS_SESSION_SECRET, ttl: 7 * 86400 });
const cookie = `saas_session=${encodeURIComponent(seal)}`;
const api = async (path, body) => {
  const r = await fetch(`${BASE}/api/cabinets/${CAB}/${path}`, body
    ? { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { headers: { cookie } });
  return { status: r.status, data: await r.json() };
};
const cleanup = async () => {
  await tq('DELETE FROM tenant.balance_accounts WHERE as_of_date = $1', [D]);
  await tq('DELETE FROM tenant.balance_snapshot WHERE as_of_date = $1', [D]);
};

try {
  await cleanup();
  const before = await api('balance');
  check('GET отдаёт каталог массивом', before.status === 200 && Array.isArray(before.data.catalog), before);
  const pd = before.data.supplierPaidBreakdown;
  check('старых статей в ответе нет', !('inTransitBreakdown' in before.data) && !('inProductionBreakdown' in before.data), Object.keys(before.data));
  const db = before.data.supplierDebtBreakdown;
  check('«долг поставщикам» (справочно): Σ строк = итог', db && Math.abs(db.items.reduce((s, i) => s + i.value, 0) - db.total) < 0.05, db);
  const plannedSql = await tq(`SELECT COALESCE(SUM(m.amount), 0)::float8 AS s FROM tenant.dds_movements m
      JOIN tenant.purchase_orders o ON o.id = split_part(m.source_ref, ':', 2)::bigint AND o.deleted_at IS NULL AND o.status <> 'draft'
     WHERE m.source_kind = 'purchase' AND m.source_ref LIKE 'order:%' AND m.status = 'planned'`);
  const notEntered = db.items.reduce((s, i) => s + i.notEntered, 0);
  check('долг = неоплаченное в календаре (+ не внесённое) — независимый SQL',
    Math.abs(db.total - notEntered - plannedSql[0].s) < 0.05, { api: db.total, notEntered, sql: plannedSql[0].s });
  check('«оплачено поставщику»: Σ строк = итог', pd && Math.abs(pd.items.reduce((s, i) => s + i.value, 0) - pd.total) < 0.05, pd);
  // Независимый SQL: оплаченное по живым заказам минус логистика принятых отправок — верхняя граница статьи
  // (из неё ещё вычитается стоимость принятых штук).
  const paidSql = await tq(`SELECT COALESCE(SUM(m.amount), 0)::float8 AS s FROM tenant.dds_movements m
      JOIN tenant.purchase_orders o ON o.id = split_part(m.source_ref, ':', 2)::bigint AND o.deleted_at IS NULL AND o.status <> 'draft'
      LEFT JOIN tenant.purchase_shipments sh ON split_part(m.source_ref, ':', 3) = 'ship' AND sh.id = split_part(m.source_ref, ':', 4)::bigint
     WHERE m.source_kind = 'purchase' AND m.source_ref LIKE 'order:%' AND m.status = 'paid'
       AND COALESCE(sh.status, '') <> 'accepted'`);
  const anyAccepted = await tq(`SELECT count(*)::int n FROM tenant.purchase_shipments WHERE deleted_at IS NULL AND status = 'accepted'`);
  check(anyAccepted[0].n ? 'оплачено поставщику ≤ оплаченного в календаре (есть принятые)' : 'оплачено поставщику = оплаченное в календаре (принятых нет) — независимый SQL',
    anyAccepted[0].n ? pd.total <= paidSql[0].s + 0.05 : Math.abs(pd.total - paidSql[0].s) < 0.05, { api: pd.total, sql: paidSql[0].s });
  check('пассивы GET без долга поставщикам (только ручные)', before.data.snapshot == null || Math.abs(before.data.totals.liabilities
    - (Number(before.data.snapshot.payables) + Number(before.data.snapshot.loans) + Number(before.data.snapshot.other_liabilities))) < 0.05, before.data.totals);
  const acc = before.data.catalog.slice(0, 2).map((c, i) => ({ subject: c.subject, account_name: c.account_name, amount: 1000 * (i + 1) }));
  const body = {
    as_of_date: D, note: 'smoke',
    fields: { cash_on_hand: 3000, other_assets: 500, loans: 700, stock_value: 0, mp_balance: 0, ff_stock: 0, stock_in_transit: 0, in_production: 0, supplier_debt: 0, supplier_paid: 250 },
    accounts: acc,
    receivables: [{ source: 'Тест', amount: 123, note: null, received: false }, { source: '  ', amount: 9 }],
  };
  const p1 = await api('balance', body);
  check('POST ok', p1.status === 200 && p1.data.ok && p1.data.saved_at, p1);
  check('POST не отдаёт пустой каталог (форма не обнуляется)', !('catalog' in p1.data), p1.data);
  const p2 = await api('balance', body); // автосохранение шлёт одно и то же повторно
  check('повторный POST ok', p2.status === 200 && p2.data.ok, p2);
  const g = await api(`balance?date=${D}`);
  check('GET на дату — снапшот этой даты', g.data.snapshot?.as_of_date === D, g.data.snapshot);
  check('счета вернулись без задвоения', g.data.accounts.length === acc.length
    && g.data.accounts.reduce((s, a) => s + Number(a.amount), 0) === acc.reduce((s, a) => s + a.amount, 0), g.data.accounts);
  check('дебиторка сохранилась (пустой источник отброшен)', g.data.receivables.length === 1
    && g.data.receivables[0].source === 'Тест' && g.data.receivables[0].amount === 123, g.data.receivables);
  const h = await api(`balance?history=1&date_from=${D}&date_to=${D}`);
  const row = h.data.items?.[0];
  check('история считает итоги', row && row.assets_total === 3750 && row.liabilities_total === 700 && row.net_worth === 3050, row);
  const hAll = await api('balance?history=1');
  check('история без заглушки 2099', !hAll.data.items.some((r) => r.as_of_date > '2090'), hAll.data.items.map((r) => r.as_of_date));
  const bad = await api('balance', { as_of_date: 'вчера', fields: {} });
  check('кривая дата → 400', bad.status === 400, bad);
} finally {
  await cleanup();
  const left = await tq('SELECT count(*)::int n FROM tenant.balance_snapshot WHERE as_of_date = $1', [D]);
  check('за собой убрано', left[0].n === 0, left);
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
