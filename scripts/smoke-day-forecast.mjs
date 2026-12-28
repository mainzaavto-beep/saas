// Смоук «Прогноза прибыли» (Главная): сегодня и вчера через живой API. Запуск: node scripts/smoke-day-forecast.mjs 1
// GET за сегодня обновляет снимок дня (как открытие Главной); за вчера — снимок обязан остаться прежним.
import { readFileSync } from 'node:fs';
for (const l of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const { sealData } = await import('iron-session');
const { query, withTenant, tenantQuery } = await import('../lib/db.js');
const cab = Number(process.argv[2] || 1);
if (cab !== 1) { console.error('только кабинет #1'); process.exit(2); }
const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [cab]);
const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [owner_user_id]);
const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version,
  active_cabinet_id: null, touched_at: Date.now() }, { password: process.env.SAAS_SESSION_SECRET, ttl: 3600 });
const get = async (day) => {
  const t = Date.now();
  const r = await fetch(`http://localhost:3200/api/cabinets/${cab}/day-forecast?day=${day}`, { headers: { cookie: `saas_session=${encodeURIComponent(seal)}` } });
  return { status: r.status, ms: Date.now() - t, d: await r.json() };
};
let bad = 0;
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) bad++; };
const db = (day) => withTenant(cab, async () => ({
  wb: Number((await tenantQuery(`SELECT count(*) c FROM tenant.wb_orders WHERE substr(order_dt,1,10) = $1`, [day]))[0].c),
  ozon: Number((await tenantQuery(`SELECT count(*) c FROM tenant.ozon_orders WHERE substr(order_dt,1,10) = $1 AND product_id IS NOT NULL`, [day]))[0].c),
  snap: JSON.stringify(await tenantQuery(`SELECT platform, computed_at::text, raw::text FROM tenant.day_profit_forecast WHERE forecast_date = $1::date ORDER BY 1`, [day])),
}));
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
const y = new Date(Date.parse(today + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
const before = await db(y);
const [T, Y] = await Promise.all([get('today'), get('yesterday')]);
const [after, now] = [await db(y), await db(today)];
ok(T.status === 200 && T.d.day === today, `сегодня ${T.d.day}, ${T.ms} мс`);
ok(Y.status === 200 && Y.d.day === y, `вчера ${Y.d.day}, ${Y.ms} мс`);
for (const pl of Object.keys(Y.d.platforms || {})) {
  ok(Y.d.platforms[pl].orders === after[pl], `вчера ${pl}: заказов ${Y.d.platforms[pl].orders} = база ${after[pl]}`);
  ok(T.d.platforms[pl]?.orders === now[pl], `сегодня ${pl}: заказов ${T.d.platforms[pl]?.orders} = база ${now[pl]}`);
}
const ov = await (await fetch(`http://localhost:3200/api/cabinets/${cab}/overview?from=${y}&to=${y}`, { headers: { cookie: `saas_session=${encodeURIComponent(seal)}` } })).json();
const tile = Number(ov.kpi?.orderRub ?? NaN);
ok(Math.abs(tile - Y.d.total.ordersRub) < 1, `сумма заказов вчера ${Y.d.total.ordersRub} = «Заказы, ₽» Главной ${tile}`);
for (const x of [T.d, Y.d]) for (const [k, f] of [...Object.entries(x.platforms || {}), ['итого', x.total]]) {
  const m = f.revenue > 0 ? (100 * f.profit) / f.revenue : null;
  ok(m == null ? f.margin === null : Math.abs(m - f.margin) < 0.02 && f.revenue <= f.ordersRub + 1, `${x.day} ${k}: маржа ${f.margin}% = ${f.profit} / ${f.revenue} (заказов на ${f.ordersRub})`);
}
ok(before.snap === after.snap, 'снимок за вчера не изменился');
for (const x of [T.d, Y.d]) console.log(x.day, JSON.stringify(x.total), Object.entries(x.platforms || {}).map(([k, f]) => `${k}: raw ${f.raw} tax ${f.tax} ads ${f.ads} profit ${f.profit} отм ${f.cancelled}`).join(' | '));
process.exit(bad ? 1 : 0);
