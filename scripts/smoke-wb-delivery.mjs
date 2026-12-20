// Смоук карты доставки WB (/api/cabinets/[id]/wb-delivery) — только чтение.
// Сверяет ответ API с прямым SQL по tenant.wb_delivery_probe и списку целей сборщика.
// Аутентификация — sealed-cookie, как scripts/smoke-buyout.mjs.
// Запуск: node scripts/smoke-wb-delivery.mjs [cabinetId=1] [baseUrl=http://127.0.0.1:3200]
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query, withTenant, tenantQuery } = await import('../lib/db.js');
const { STALE_HOURS, defaultCompareDates } = await import('../lib/wbDelivery.js');
const CAB = Number(process.argv[2] || 1);
const BASE = process.argv[3] || 'http://127.0.0.1:3200';

let failed = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}`}`);
  if (!cond) failed++;
};
const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [owner_user_id]);
const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version,
  active_cabinet_id: null, touched_at: Date.now() }, { password: process.env.SAAS_SESSION_SECRET, ttl: 7 * 86400 });
const get = async (path) => {
  const r = await fetch(`${BASE}/api/cabinets/${CAB}/${path}`, { headers: { cookie: `saas_session=${encodeURIComponent(seal)}` } });
  return { status: r.status, data: await r.json() };
};

const r = await get('wb-delivery');
const d = r.data;
check('HTTP 200 без error', r.status === 200 && !d.error, `${r.status} ${d.error || ''}`);
check('есть снимок', !!d.snapshot?.date, d.snapshot);
const ageH = (Date.now() - Date.parse(d.snapshot?.collectedAt)) / 3600e3;
check(`снимок не старше ${STALE_HOURS} ч (stale=false)`, ageH <= STALE_HOURS && d.snapshot?.stale === false, `${ageH.toFixed(1)} ч`);
const bad = (d.points || []).filter((p) => p.status !== 'ok' && p.status !== 'no_dest');
check('у каждой точки с dest — status ok', d.points?.length > 0 && bad.length === 0, bad.map((p) => `${p.code}:${p.status}`));
check('у строк в наличии hours > 0', (d.rows || []).every((x) => !x.in_stock || x.hours > 0));
check('без наличия — hours null', (d.rows || []).every((x) => x.in_stock || x.hours == null));

const direct = await withTenant(CAB, async () => {
  const [{ n }] = await tenantQuery('SELECT count(*)::int AS n FROM tenant.wb_delivery_probe WHERE cabinet_id = $1 AND probe_date = $2', [CAB, d.snapshot.date]);
  const targets = await tenantQuery(
    `WITH last AS (SELECT max(date) d FROM tenant.wb_daily_stock WHERE cabinet_id = $1)
     SELECT DISTINCT s.nm_id::bigint AS nm FROM tenant.wb_daily_stock s, last
      WHERE s.cabinet_id = $1 AND s.date = last.d AND s.quantity > 0
        AND COALESCE((SELECT i.status FROM tenant.item_status i WHERE i.cabinet_id = s.cabinet_id AND i.platform = 'wb'
                       AND i.nm_id = s.nm_id ORDER BY i.updated_at DESC LIMIT 1), 'active') = 'active'`, [CAB]);
  return { n, targets: targets.map((t) => Number(t.nm)) };
});
check('строк ответа = count(*) снимка в БД', d.rows.length === direct.n, `${d.rows.length} vs ${direct.n}`);
const seen = new Set([...d.rows.map((x) => x.nm_id), ...d.notOnWb.map((x) => x.nmId)]);
const lost = direct.targets.filter((nm) => !seen.has(nm));
check('каждый товар-цель есть в rows или notOnWb', lost.length === 0, lost);
check('items = товары снимка', d.items.length === new Set(d.rows.map((x) => x.nm_id)).size);
check('факт — FBO по ФО, n > 0', d.fact.length > 0 && d.fact.every((f) => f.n > 0), d.fact);
check('история по точкам есть', Object.keys(d.history || {}).length > 0);
const histMismatch = d.points.filter((p) => p.status === 'ok').filter((p) => {
  const h = (d.history[p.code] || []).find((x) => x.date === d.snapshot.date);
  return !h || Math.abs(h.hours - p.hours) > 1e-9;
});
check('история на дату снимка = срок точки (одна медиана по товарам)', histMismatch.length === 0, histMismatch.map((p) => p.code));

// Фильтр по товару сужает и обещание, и факт.
const nm = d.items[0]?.nmId;
if (nm) {
  const f = (await get(`wb-delivery?nm=${nm}`)).data;
  const nAll = d.fact.reduce((s, x) => s + x.n, 0);
  const nOne = f.fact.reduce((s, x) => s + x.n, 0);
  check(`фильтр nm=${nm}: факт сужается`, nOne <= nAll, `${nOne} vs ${nAll}`);
  check(`фильтр nm=${nm}: n точек ≤ размеров товара`, f.points.every((p) => p.n <= d.items[0].sizes.length));
}
const bd = (await get('wb-delivery?date=2001-01-01')).data;
check('битая/чужая дата → последний снимок', bd.snapshot?.date === d.snapshot.date, bd.snapshot);

// «Было → стало»: даты по умолчанию, итог по всем городам, поставки = прямой SQL, битые даты.
const def = defaultCompareDates(d.snapshot.dates);
check('compare по умолчанию: стало = последний снимок, было — по правилу 7 дней',
  d.compare?.to === d.snapshot.dates[0] && d.compare?.from === def.from, { compare: [d.compare?.from, d.compare?.to], def });
const withDest = d.points.filter((p) => p.status !== 'no_dest').length;
const sm = d.compare?.summary || {};
check('compare: итог покрывает все города с кодом точки', !def.from || sm.faster + sm.slower + sm.same + sm.noData === withDest, sm);
const supDirect = await withTenant(CAB, () => tenantQuery(
  `SELECT count(DISTINCT income_id)::int AS n FROM tenant.wb_incomes WHERE cabinet_id = $1 AND date >= current_date - 60`, [CAB]));
check('supplies = поставки WB за 60 дней', d.supplies?.length === supDirect[0].n, `${d.supplies?.length} vs ${supDirect[0].n}`);
check('supplies: «не состоялась» только у непринятых', (d.supplies || []).every((s) => !s.stalled || !s.dateClose));
check('supplies: новые сверху', (d.supplies || []).every((s, i, a) => !i || a[i - 1].date >= s.date));
check('historyPeriod до даты снимка', d.historyPeriod?.to === d.snapshot.date, d.historyPeriod);
const bc = (await get('wb-delivery?from=2001-01-01&to=xx')).data.compare;
check('битые from/to → по умолчанию', bc?.from === def.from && bc?.to === def.to, bc && [bc.from, bc.to]);
if (def.from) {
  const sw = (await get(`wb-delivery?from=${def.to}&to=${def.from}`)).data.compare;
  check('from > to → переставлены', sw?.from === def.from && sw?.to === def.to, sw && [sw.from, sw.to]);
}

const med = Object.fromEntries((d.points || []).map((p) => [p.code, p.hours]));
console.log(`справочно: медиана msk ${med.msk} ч, vvo ${med.vvo} ч${med.msk < med.vvo ? '' : '  ⚠ msk не быстрее vvo'}`);
console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
