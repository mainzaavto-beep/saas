// scripts/smoke-ff-from-orders.mjs — смоук «На ФФ из закупок ≈» на /inventory (02.12.2026). Чтение + (с 21.12.2026)
// временная ручная отметка «Отгружено» на одной поставке кабинета #1, снимается в конце.
// Запуск: node scripts/smoke-ff-from-orders.mjs 1 [base]
// Проверяет: (1) «На ФФ ≈» по модели и размеру = loadMarkingNeed().ff («Честный знак») — одна цифра;
// (2) Σ «Принято» (модели + несопоставленное) = Σ принятых частей «Товаров в закупке» (живые не-черновые заказы);
// (3) роут отвечает владельцу 200 и итоги = Σ моделей; (4) у модели без карточек «ушло» = null.
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query, withTenant } = await import('../lib/db.js');
const { loadDirectory } = await import('../lib/purchaseItemsData.js');
const { loadPrivacy } = await import('../lib/suppliersData.js');
const { loadFfFromOrders } = await import('../lib/ffFromOrdersData.js');
const { loadMarkingNeed } = await import('../lib/markingData.js');
const { loadAllBundles } = await import('../lib/purchaseOrdersData.js');
const { buildItems, todayMsk, normLabel } = await import('../lib/purchaseItems.js');

const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
let failed = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 400)}`);
  if (!cond) failed++;
};

const { ff, need, acceptedParts } = await withTenant(CAB, async () => {
  const directory = await loadDirectory();
  const ctx = await loadPrivacy('owner', { directory });
  const ff = await loadFfFromOrders({ directory, ctx });
  const need = await loadMarkingNeed(directory);
  const { rows } = buildItems(await loadAllBundles(), { today: todayMsk(), directory });
  let acceptedParts = 0;
  for (const r of rows) if (r.orderStatus !== 'draft') for (const p of r.parts || []) {
    if (p.status === 'accepted') acceptedParts += p.accepted != null ? Number(p.accepted) || 0 : Number(p.qty) || 0;
  }
  return { ff, need, acceptedParts };
});

console.log(`моделей ${ff.models.length}, принято ${ff.totals.accepted}, на ФФ ≈ ${ff.totals.ff}, несопоставлено ${ff.unmatched.length}`);
const diffs = [];
for (const m of ff.models) {
  const n = need.get(m.articleId);
  for (const s of m.sizes) {
    const want = n?.get(normLabel(s.size))?.ff;
    const exp = m.hasCards ? want : null; // «Честный знак» без карточек отдаёт null, у нас ff = принято
    if (m.hasCards ? s.ff !== exp : s.ff !== s.accepted) diffs.push({ code: m.code, size: s.size, ours: s.ff, marking: want });
  }
  if (!m.hasCards) check(`${m.code}: без карточек — ушло null`, m.toWb === null && m.toOzon === null, m);
}
const withCards = ff.models.filter((m) => m.hasCards).length;
if (withCards) check(`«На ФФ ≈» по модели и размеру = «Честный знак» (моделей с карточками: ${withCards})`, diffs.length === 0, diffs);
else console.log('SKIPPED  сверка с «Честным знаком»: нет моделей с карточками — списание на МП не проверено (формула общая: ffLeft)');
check('без карточек: на ФФ = принято', diffs.length === 0, diffs);
const unAcc = ff.unmatched.reduce((s, u) => s + u.qty, 0);
check('Σ принято (модели + несопоставленное) = Σ принятых частей заказов', ff.totals.accepted + unAcc === acceptedParts,
  { models: ff.totals.accepted, unmatched: unAcc, parts: acceptedParts });

const [u] = await query(`SELECT u.user_id, u.email, u.name, u.session_version FROM auth.users u
  JOIN auth.memberships m ON m.user_id = u.user_id WHERE m.cabinet_id = $1 AND m.role = 'owner' ORDER BY u.user_id LIMIT 1`, [CAB]);
const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version, active_cabinet_id: null, touched_at: Date.now() },
  { password: process.env.SAAS_SESSION_SECRET, ttl: 3600 });
const r = await fetch(`${BASE}/api/cabinets/${CAB}/inventory/ff-orders`, { headers: { cookie: `saas_session=${encodeURIComponent(seal)}` } });
const j = await r.json().catch(() => ({}));
check('GET владельцем → 200', r.status === 200, { status: r.status, j });
if (r.status === 200) {
  const sum = (f) => j.models.reduce((s, m) => s + (m[f] || 0), 0);
  check('итоги роута = Σ моделей', j.totals.ff === sum('ff') && j.totals.accepted === sum('accepted'), j.totals);
  check('роут = библиотека', j.totals.ff === ff.totals.ff && j.models.length === ff.models.length, { route: j.totals, lib: ff.totals });
}
// ── Двухэтапное списание (21.12.2026): список поставок и ручная отметка «Отгружено» ────────────────────────────
// Пишет ТОЛЬКО tenant.mp_supply_shipped кабинета #1 и убирает за собой (отметку, которой не было до смоука).
if (r.status === 200) {
  const sup = j.supplies?.list || [];
  check('список поставок есть', Array.isArray(sup), j.supplies);
  const delIds = (await query(`SELECT DISTINCT income_id FROM tenant.wb_incomes WHERE cabinet_id = $1 AND deleted_at IS NOT NULL`, [CAB]))
    .map((x) => Number(x.income_id));
  const leaked = sup.filter((x) => x.platform === 'wb' && delIds.includes(x.supplyId) && !x.shippedAt);
  check('удалённые у WB поставки в списке не видны (без отметки)', leaked.length === 0, leaked);
  const t0 = j.totals;
  check('на ФФ = принято − едет − принято WB/Ozon − недостача (по итогам, без ухода в минус)',
    j.models.every((m) => !m.hasCards || m.sizes.every((s) => s.ff === Math.max(0, s.accepted - s.transit - s.toWb - s.toOzon - s.shortage))), t0);
  const cand = sup.find((x) => x.state === 'planned' && !x.shippedAt);
  if (!cand) console.log('SKIPPED  ручная отметка: нет незапланированной к списанию поставки');
  else {
    const post = (action) => fetch(`${BASE}/api/cabinets/${CAB}/inventory/ff-orders`, {
      method: 'POST', headers: { cookie: `saas_session=${encodeURIComponent(seal)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, platform: cand.platform, supplyId: cand.supplyId }) });
    const get = async () => (await fetch(`${BASE}/api/cabinets/${CAB}/inventory/ff-orders`, { headers: { cookie: `saas_session=${encodeURIComponent(seal)}` } })).json();
    try {
      check('«Отгружено» → 200', (await post('ship')).status === 200);
      const j1 = await get();
      const c1 = j1.supplies.list.find((x) => x.platform === cand.platform && x.supplyId === cand.supplyId);
      check('поставка стала «едет», списано предварительно = заявлено', c1?.state === 'shipped' && c1.provisional === cand.declared, c1);
      check('«Едет на МП» в итогах выросло не больше заявленного, ФФ уменьшился на столько же',
        j1.totals.transit > t0.transit && j1.totals.transit - t0.transit <= cand.declared
        && t0.ff - j1.totals.ff === j1.totals.transit - t0.transit, { before: t0, after: j1.totals });
    } finally {
      check('«Снять отметку» → 200', (await post('unship')).status === 200);
    }
    const j2 = await get();
    check('после снятия — как было', j2.totals.ff === t0.ff && j2.totals.transit === t0.transit, { before: t0, after: j2.totals });
    const bad = await fetch(`${BASE}/api/cabinets/${CAB}/inventory/ff-orders`, {
      method: 'POST', headers: { cookie: `saas_session=${encodeURIComponent(seal)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ship', platform: 'wb', supplyId: 1 }) });
    check('чужая/несуществующая поставка → 400', bad.status === 400, bad.status);
  }
}
console.log(failed ? `\n${failed} FAIL` : '\nвсё PASS');
process.exit(failed ? 1 : 0);
