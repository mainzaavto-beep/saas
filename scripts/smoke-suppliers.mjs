#!/usr/bin/env node
// scripts/smoke-suppliers.mjs — смоук справочника поставщиков и маски для сотрудников (миграция 084, спека
// docs/superpowers/specs/2026-11-16-suppliers-directory-design.md). Только кабинет #1.
// Владелец заводит поставщика с «секретами» (имя, телефон, WeChat), заказ с позициями (код фабрики, название у фабрики),
// оплату, прибывшую отправку, модель с названием у фабрики, партию плана. Временный менеджер обходит все страницы
// закупок, ДДС, календарь, «Потребность» (JSON и Excel) — ни одного секрета (маркер ЖЩ); владелец секреты видит.
// Права: suppliers → 403, заказ/позиции/партии плана → 403, правка позиции менеджером не меняет текст.
// Итоги «Товаров в закупке» и Σ платежей «Графика» у менеджера = у владельца. Фото и ₽/шт по h:-ключу работают.
// Уборка за собой (заказ, модель, партия, фото, поставщик, менеджер); отпечаток чужих поставщиков до/после.
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-suppliers.mjs [cabinetId=1] [baseUrl]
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
const check = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 500)}`); if (!cond) failed++; };

const R = Date.now().toString(36);
const MARK = 'ЖЩ'; // кириллица: не встречается в base64 фото и служебных ключах
const SUP = `${MARK}SUP${R} Фабрика`, TEL = `${MARK}TEL${R}`, WX = `${MARK}WX${R}`;
const CODE = `${MARK}CODE${R}`, ALIAS = `${MARK}ALIAS${R}`, PLAN = `${MARK}PLAN${R}`, MODEL = `__smk${R}`;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
const later = new Date(Date.now() + 40 * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });

async function cookieFor(userId) {
  const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [userId]);
  const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version, active_cabinet_id: null, touched_at: Date.now() },
    { password: process.env.SAAS_SESSION_SECRET, ttl: 7 * 86400 });
  return `saas_session=${encodeURIComponent(seal)}`;
}
const raw = (cookie, path, method = 'GET', body) => fetch(`${BASE}/api/cabinets/${CAB}/${path}`,
  { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const json = async (cookie, path, method = 'GET', body) => {
  const r = await raw(cookie, path, method, body);
  const text = await r.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: r.status, data, text };
};

const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);
const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' });
await admin.connect();
const supPrint = async () => (await admin.query(
  `SELECT string_agg(id || ':' || name || ':' || alias || ':' || coalesce(phone,'') || ':' || (deleted_at IS NULL), '|' ORDER BY id) AS f
     FROM tenant.suppliers WHERE cabinet_id = $1 AND name NOT LIKE $2`, [CAB, `${MARK}%`])).rows[0].f;
const before = await supPrint();

let orderId = null, mgrId = null, supId = null, modelId = null, planIds = [], supMark = null, labelKey = null;
try {
  supMark = await supplierMark(admin, CAB);
  const [m] = (await admin.query(`INSERT INTO auth.users (email, password_hash, name, email_verified_at)
    VALUES ($1, 'x', '__smoke mgr', now()) RETURNING user_id`, [`__smoke_suppliers_${R}@sysell`])).rows;
  mgrId = m.user_id;
  await admin.query(`INSERT INTO auth.memberships (user_id, cabinet_id, role) VALUES ($1, $2, 'manager')`, [mgrId, CAB]);
  const mgr = await cookieFor(mgrId);

  // --- владелец заводит всё с секретами ---
  const cs = await json(own, 'suppliers', 'POST', { action: 'create', name: SUP, phone: TEL, wechat: WX, cargo_address: `${MARK} склад` });
  check('владелец: поставщик создан', cs.status === 200 && cs.data.id > 0, cs);
  supId = cs.data.id;
  const sup = (await json(own, `suppliers?id=${supId}`)).data.supplier;
  check('условное имя назначено «Поставщик N»', /^Поставщик \d+$/.test(sup?.alias || ''), sup);
  const ALIASNAME = sup.alias;
  const dupe = await json(own, 'suppliers', 'POST', { action: 'create', name: ` ${SUP.toLowerCase()} ` });
  check('дубль имени (регистр/пробелы) → 400', dupe.status === 400, dupe);

  const mc = await json(own, 'supplier-articles', 'POST', { action: 'create', code: MODEL, name: 'смоук-модель', alias: { code: ALIAS, supplier: SUP } });
  check('владелец: модель с названием у фабрики', mc.status === 200, mc);
  modelId = mc.data.id;

  const co = await json(own, 'purchase-orders', 'POST', { action: 'create', supplier_id: supId, order_dt: today, rate_cny: 12 });
  check('владелец: заказ по supplier_id', co.status === 200 && co.data.id > 0, co);
  orderId = co.data.id;
  const P = (action, body) => json(own, 'purchase-orders', 'POST', { action, order_id: orderId, ...body });
  const l1 = (await P('line_add', { label: CODE, variant: 'M', qty: 5, price_cny: 10, weight_kg: 0.1 })).data.id;
  const l2 = (await P('line_add', { label: ALIAS, variant: 'S', qty: 3, price_cny: 20, weight_kg: 0.2 })).data.id;
  check('владелец: две позиции', l1 > 0 && l2 > 0, { l1, l2 });
  check('владелец: оплата', (await P('pay_add', { kind: 'prepay', amount: 50, rate: 12, plan_date: today })).status === 200);
  const sh = await P('ship_add', { cargo_rub: 300, ff_rub: 100 });
  check('владелец: отправка', sh.status === 200 && sh.data.id > 0, sh);
  check('отправка прибыла', (await P('ship_arrived', { id: sh.data.id, arrived_dt: today })).status === 200);
  const ov = await json(own, `purchase-orders?id=${orderId}`);
  check('владелец видит настоящее имя и код', ov.data.order?.supplier === SUP && ov.text.includes(CODE), ov.data.order);
  check('владелец получает список поставщиков', Array.isArray(ov.data.supplierOptions) && ov.data.supplierOptions.some((s) => s.id === supId));

  const pp = await json(own, 'production-plan', 'POST', { action: 'create', label: PLAN, supplier: SUP, prod_dt: later, rows: [{ variant: 'M', qty: 4 }] });
  check('владелец: партия плана', pp.status === 200 && pp.data.ids?.length === 1, pp);
  planIds = pp.data.ids || [];
  const planSup = (await admin.query(`SELECT supplier_id FROM tenant.production_plan_items WHERE cabinet_id=$1 AND id=$2`, [CAB, planIds[0]])).rows[0];
  check('партия плана привязана к поставщику', Number(planSup?.supplier_id) === supId, planSup);

  const month = today.slice(0, 7);
  const PAGES = ['purchase-orders', `purchase-orders?id=${orderId}`, `purchase-orders?supplier=${encodeURIComponent(MARK)}`,
    `purchase-orders?supplier=${encodeURIComponent(ALIASNAME)}`, 'purchase-items', 'production-plan', 'money-schedule',
    'deliveries?status=all', `deliveries?status=all&q=${encodeURIComponent(CODE)}`, 'purchases?archived=1', 'purchases',
    'purchase-need', 'supplier-articles', `payment-calendar?month=${month}`, `dds`];

  // --- менеджер: ни одного секрета ---
  const mviews = {};
  for (const p of PAGES) {
    const r = await json(mgr, p);
    mviews[p] = r;
    check(`менеджер ${p}: 200 и без секретов`, r.status === 200 && !r.text.includes(MARK), { status: r.status, at: r.text.slice(Math.max(0, r.text.indexOf(MARK) - 120), r.text.indexOf(MARK) + 60) });
  }
  const xr = await raw(mgr, 'purchase-need?format=xlsx');
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await xr.arrayBuffer()));
  const cellsText = [];
  wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => cellsText.push(String(c.value ?? '')))));
  check('менеджер: Excel «Потребности» без секретов', xr.status === 200 && !cellsText.join('\n').includes(MARK), { status: xr.status });

  const mo = mviews[`purchase-orders?id=${orderId}`].data;
  check('менеджер: условное имя в заказе', mo.order?.supplier === ALIASNAME, mo.order);
  check('менеджер: позиция с названием у фабрики → модель', mo.lines?.some((l) => l.label === `${MODEL} · смоук-модель`), mo.lines?.map((l) => l.label));
  check('менеджер: позиция без модели → «Товар без модели»', mo.lines?.some((l) => l.label === 'Товар без модели'));
  check('менеджер: нет списка поставщиков справочника', !('supplierOptions' in mo));
  check('менеджер: фильтр по условному имени находит заказ', mviews[`purchase-orders?supplier=${encodeURIComponent(ALIASNAME)}`].data.items?.some((o) => o.id === orderId));
  check('менеджер: фильтр по настоящему имени — пусто', !mviews[`purchase-orders?supplier=${encodeURIComponent(MARK)}`].data.items?.some((o) => o.id === orderId));
  check('менеджер: поиск отправок по коду фабрики — пусто', !mviews[`deliveries?status=all&q=${encodeURIComponent(CODE)}`].data.items?.some((i) => i.order_id === orderId));
  check('менеджер: отправка видна под условным именем', mviews['deliveries?status=all'].data.items?.some((i) => i.order_id === orderId && i.name.startsWith(ALIASNAME)));

  // --- права ---
  check('менеджер: suppliers GET → 403', (await json(mgr, 'suppliers')).status === 403);
  check('менеджер: suppliers POST → 403', (await json(mgr, 'suppliers', 'POST', { action: 'create', name: 'x' })).status === 403);
  check('менеджер: создать заказ → 403', (await json(mgr, 'purchase-orders', 'POST', { action: 'create', supplier: 'x' })).status === 403);
  check('менеджер: добавить позицию → 403', (await json(mgr, 'purchase-orders', 'POST', { action: 'line_add', order_id: orderId, label: 'x', qty: 1 })).status === 403);
  check('менеджер: удалить заказ → 403', (await json(mgr, 'purchase-orders', 'POST', { action: 'delete', order_id: orderId })).status === 403);
  const mu = await json(mgr, 'purchase-orders', 'POST', { action: 'line_update', order_id: orderId, id: l1, label: 'Товар без модели', price_cny: 1, stage: 'production' });
  const l1row = (await admin.query(`SELECT label, price_cny::float8 AS p, stage FROM tenant.purchase_order_lines WHERE cabinet_id=$1 AND id=$2`, [CAB, l1])).rows[0];
  check('менеджер: правка позиции меняет этап, но не текст и цену', mu.status === 200 && l1row.label === CODE && l1row.p === 10 && l1row.stage === 'production', { mu: mu.status, l1row });
  const mh = await json(mgr, 'purchase-orders', 'POST', { action: 'update', order_id: orderId, supplier: 'Чужой', note: 'менеджер' });
  const orow = (await admin.query(`SELECT supplier, supplier_id, note FROM tenant.purchase_orders WHERE cabinet_id=$1 AND id=$2`, [CAB, orderId])).rows[0];
  check('менеджер: правка шапки не меняет поставщика', mh.status === 200 && orow.supplier === SUP && Number(orow.supplier_id) === supId && orow.note === 'менеджер', orow);
  check('менеджер: партия плана → 403', (await json(mgr, 'production-plan', 'POST', { action: 'create', label: 'x', prod_dt: later, rows: [{ qty: 1 }] })).status === 403);
  check('менеджер: правка партии плана → 403', (await json(mgr, 'production-plan', 'POST', { action: 'update', id: planIds[0], qty: 9 })).status === 403);
  check('менеджер: название у фабрики → 403', (await json(mgr, 'supplier-articles', 'POST', { action: 'alias_add', id: modelId, code: 'x' })).status === 403);
  check('менеджер: удалить модель → 403', (await json(mgr, 'supplier-articles', 'POST', { action: 'delete', id: modelId })).status === 403);

  // --- одинаковые цифры ---
  const oItems = (await json(own, 'purchase-items')).data, mItems = mviews['purchase-items'].data;
  check('итоги «Товаров в закупке» совпадают', JSON.stringify(oItems.totals) === JSON.stringify(mItems.totals), { o: oItems.totals, m: mItems.totals });
  check('число строк «Товаров в закупке» совпадает', oItems.rows.length === mItems.rows.length);
  const oMs = (await json(own, 'money-schedule')).data, mMs = mviews['money-schedule'].data;
  const sum = (xs) => Math.round(xs.reduce((s, e) => s + (Number(e.amount) || 0), 0) * 100);
  check('Σ платежей «Графика» совпадает', sum(oMs.outflows) === sum(mMs.outflows), { o: sum(oMs.outflows), m: sum(mMs.outflows) });
  const groups = (xs) => new Set(xs.map((e) => e.groupKey)).size;
  check('товаров в «Графике» столько же', groups(oMs.qtyEntries) === groups(mMs.qtyEntries));

  // --- запись сотрудника по замаскированному ключу ---
  const mPlanEntry = mviews['production-plan'].data.entries.find((e) => e.planId === planIds[0]);
  const oPlanEntry = (await json(own, 'production-plan')).data.entries.find((e) => e.planId === planIds[0]);
  labelKey = oPlanEntry?.groupKey;
  check('ключ партии у менеджера — h:', /^h:[0-9a-f]{16}$/.test(mPlanEntry?.groupKey || '') && /^l:/.test(labelKey || ''), { m: mPlanEntry?.groupKey, o: labelKey });
  const ph = await json(mgr, 'production-plan', 'POST', { action: 'photo_set', key: mPlanEntry.groupKey, photo: PNG });
  const phRow = (await admin.query(`SELECT count(*)::int AS n FROM tenant.production_plan_photos WHERE cabinet_id=$1 AND key=$2`, [CAB, labelKey])).rows[0].n;
  check('менеджер: фото по h:-ключу легло под настоящий ключ', ph.status === 200 && phRow === 1, { ph, phRow });
  check('менеджер: фото по чужому h:-ключу → 400', (await json(mgr, 'production-plan', 'POST', { action: 'photo_set', key: 'h:0000000000000000', photo: PNG })).status === 400);
  check('менеджер: фото по l:-ключу → 400', (await json(mgr, 'production-plan', 'POST', { action: 'photo_set', key: labelKey, photo: PNG })).status === 400);
  const mPhotos = (await json(mgr, 'production-plan')).data.photos;
  check('менеджер видит фото под h:-ключом', mPhotos[mPlanEntry.groupKey] === PNG && !Object.keys(mPhotos).some((k) => k.includes(MARK.toLowerCase())));
  const ps = await json(mgr, 'money-schedule', 'POST', { action: 'product_set', key: mPlanEntry.groupKey, unit_payout: 123, sell_days: 30 });
  const psRow = (await admin.query(`SELECT unit_payout::float8 AS u FROM tenant.money_schedule_products WHERE cabinet_id=$1 AND key=$2`, [CAB, labelKey])).rows[0];
  check('менеджер: ₽/шт по h:-ключу легло под настоящий ключ', ps.status === 200 && psRow?.u === 123, { ps, psRow });

  // --- владелец: карточка, переименование ---
  const card = (await json(own, `suppliers?id=${supId}`)).data;
  check('карточка: заказ и товары поставщика', card.orders?.some((o) => o.id === orderId) && card.lines?.length === 2 && card.models?.some((x) => x.id === modelId), card);
  check('карточка: 1 товар без модели', card.unmatched === 1, card.unmatched);
  const rn = await json(own, 'suppliers', 'POST', { action: 'update', id: supId, name: `${SUP} 2`, alias: `${ALIASNAME}z` });
  const after = (await admin.query(`SELECT o.supplier, (SELECT supplier FROM tenant.supplier_article_aliases WHERE cabinet_id=$1 AND article_id=$3) AS al,
      (SELECT string_agg(DISTINCT counterparty, ',') FROM tenant.dds_movements WHERE cabinet_id=$1 AND source_ref LIKE $4 AND status <> 'archived') AS cp
    FROM tenant.purchase_orders o WHERE o.cabinet_id=$1 AND o.id=$2`, [CAB, orderId, modelId, `order:${orderId}:%`])).rows[0];
  check('переименование: тексты и контрагент ДДС пошли за поставщиком', rn.status === 200 && after.supplier === `${SUP} 2` && after.al === `${SUP} 2` && after.cp === `${ALIASNAME}z`, after);
} catch (e) {
  failed++;
  console.error('FAIL  исключение', e);
} finally {
  if (orderId) {
    await json(own, 'purchase-orders', 'POST', { action: 'delete', order_id: orderId }); // строки ДДС → archived кодом панели
    await admin.query(`DELETE FROM tenant.purchase_shipment_lines WHERE cabinet_id=$1 AND shipment_id IN (SELECT id FROM tenant.purchase_shipments WHERE cabinet_id=$1 AND order_id=$2)`, [CAB, orderId]);
    for (const t of ['purchase_shipments', 'purchase_order_payments', 'purchase_order_lines']) await admin.query(`DELETE FROM tenant.${t} WHERE cabinet_id=$1 AND order_id=$2`, [CAB, orderId]);
    await admin.query(`DELETE FROM tenant.purchase_orders WHERE cabinet_id=$1 AND id=$2`, [CAB, orderId]);
  }
  for (const id of planIds) await admin.query(`DELETE FROM tenant.production_plan_items WHERE cabinet_id=$1 AND id=$2`, [CAB, id]);
  if (labelKey) {
    await admin.query(`DELETE FROM tenant.production_plan_photos WHERE cabinet_id=$1 AND key=$2`, [CAB, labelKey]);
    await admin.query(`DELETE FROM tenant.money_schedule_products WHERE cabinet_id=$1 AND key=$2`, [CAB, labelKey]);
  }
  if (modelId) {
    await admin.query(`DELETE FROM tenant.supplier_article_aliases WHERE cabinet_id=$1 AND article_id=$2`, [CAB, modelId]);
    await admin.query(`DELETE FROM tenant.supplier_articles WHERE cabinet_id=$1 AND id=$2`, [CAB, modelId]);
  }
  await supplierSweep(admin, CAB, supMark);
  if (mgrId) {
    await admin.query(`DELETE FROM auth.memberships WHERE user_id=$1`, [mgrId]);
    await admin.query(`DELETE FROM auth.users WHERE user_id=$1`, [mgrId]);
  }
  const left = (await admin.query(`SELECT count(*)::int AS n FROM tenant.suppliers WHERE cabinet_id=$1 AND name LIKE $2`, [CAB, `${MARK}%`])).rows[0].n;
  check('уборка: тестовых поставщиков не осталось', left === 0, left);
  check('чужие поставщики не тронуты', (await supPrint()) === before);
  await admin.end();
}
console.log(failed ? `${failed} FAIL` : 'ALL PASS');
process.exit(failed ? 1 : 0);
