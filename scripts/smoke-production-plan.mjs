// scripts/smoke-production-plan.mjs — смоук «Производственного плана» (миграция 079).
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-production-plan.mjs 1 [base]
// Пишет ТОЛЬКО своё и только в кабинет #1: партии плана с меткой `__smoke-plan…`, фото по ключу этой метки,
// временного наблюдателя (для проверки 403). Заказы, справочник, ДДС не трогает — отпечаток позиций заказов
// сверяется до и после.
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
import { supplierMark, supplierSweep } from './lib/smokeSuppliers.mjs';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');
const { addDays, DELIVERY_DAYS_DEFAULT } = await import('../lib/purchaseItems.js');

const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук пишет в БД — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
let failed = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 400)}`);
  if (!cond) failed++;
};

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
const post = (cookie, body) => api(cookie, 'production-plan', 'POST', body);

const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);

const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' }); // пароль — PGPASSFILE=/root/.pgpass-admin
await admin.connect();

const fingerprint = async () => (await admin.query(
  `SELECT count(*)::int AS n, COALESCE(sum(qty), 0)::text AS qty,
          md5(COALESCE(string_agg(id||':'||coalesce(label,'')||':'||coalesce(variant,'')||':'||qty||':'||coalesce(price_cny::text,'')||':'||coalesce(weight_kg::text,'')
              ||':'||coalesce(prod_dt::text,'')||':'||coalesce(delivery_dt::text,'')||':'||coalesce(stage,''), '|' ORDER BY id), '')) AS h
     FROM tenant.purchase_order_lines WHERE cabinet_id = $1`, [CAB])).rows[0];
const foreign = async () => (await admin.query(
  `SELECT (SELECT count(*)::int FROM tenant.production_plan_items WHERE cabinet_id = $1 AND label NOT LIKE '\\_\\_smoke-plan%') AS items,
          (SELECT count(*)::int FROM tenant.production_plan_photos WHERE cabinet_id = $1 AND key NOT LIKE 'l:\\_\\_smoke-plan%') AS photos,
          (SELECT count(*)::int FROM tenant.dds_movements WHERE cabinet_id = $1) AS dds`, [CAB])).rows[0];

const LABEL = `__smoke-plan ${Date.now()}`;
const PROD = '2027-01-11', DELIV = '2027-02-20';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const mine = (d) => (d.entries || []).filter((e) => e.source === 'plan' && e.label === LABEL);

const before = await fingerprint();
const foreignBefore = await foreign();
let viewerId = null, photoKey = null;
let supMark = null;
try {
  supMark = await supplierMark(admin, CAB);
  // ── Чтение ─────────────────────────────────────────────────────────────────
  const g0 = await api(own, 'production-plan');
  check('GET → 200', g0.status === 200 && g0.data.ok === true, g0);
  check('ответ: entries, photos, catalogPhotos, today, suppliers, articles, role',
    Array.isArray(g0.data.entries) && typeof g0.data.photos === 'object' && typeof g0.data.catalogPhotos === 'object'
    && /^\d{4}-\d{2}-\d{2}$/.test(g0.data.today || '') && Array.isArray(g0.data.suppliers) && Array.isArray(g0.data.articles)
    && g0.data.role === 'owner', Object.keys(g0.data));
  const ord0 = g0.data.entries.filter((e) => e.source === 'order');
  check('записи из заказов: ключ товара, количество и обе даты у каждой',
    ord0.every((e) => e.groupKey && e.qty > 0 && e.prodDt && e.deliveryDt && e.orderId && e.lineId), ord0.find((e) => !(e.groupKey && e.qty > 0 && e.prodDt && e.deliveryDt)));
  check('контакт поставщика и документы в ответ не идут', !/supplier_contact|"files"/.test(JSON.stringify(g0.data)));

  // Одна цифра: заказанное в плане = части позиций на «Товарах в закупке».
  const pi = await api(own, 'purchase-items');
  const partsQty = (pi.data.rows || []).reduce((s, r) => s + (r.parts || []).reduce((a, p) => a + Number(p.qty || 0), 0), 0);
  const ordQty = ord0.reduce((s, e) => s + Number(e.qty || 0), 0);
  check(`Σ заказанного в плане = Σ частей «Товаров в закупке» (${ordQty} шт)`, pi.status === 200 && ordQty === partsQty, { ordQty, partsQty });

  // ── Партия плана: создание ────────────────────────────────────────────────
  const c = await post(own, { action: 'create', label: LABEL, supplier: '__smoke supplier', note: 'смоук',
    prod_dt: PROD, rows: [{ variant: 'S', qty: 10 }, { variant: 'M', qty: 20 }] });
  check('создание партии с двумя размерами → 200, два id', c.status === 200 && (c.data.ids || []).length === 2, c);
  const [idS, idM] = c.data.ids || [];
  const g1 = await api(own, 'production-plan');
  const m1 = mine(g1.data);
  check('обе партии видны в плане', m1.length === 2 && m1.reduce((s, e) => s + e.qty, 0) === 30, m1);
  const eS = m1.find((e) => e.variant === 'S');
  check('доставка не задана → расчётная (производство + 25 дн)',
    eS && eS.prodDt === PROD && eS.prodDefault === false && eS.deliveryDefault === true
    && eS.deliveryDt === addDays(PROD, DELIVERY_DAYS_DEFAULT), eS);
  check('партия плана: статус «в плане», planId, без заказа', eS && eS.status === 'planned' && eS.planId === idS && !eS.orderId, eS);
  check('записи заказов от создания партии не изменились', g1.data.entries.filter((e) => e.source === 'order').length === ord0.length);
  photoKey = eS?.groupKey || null;
  check('ключ товара партии — по названию', /^l:/.test(photoKey || ''), photoKey);

  // ── Правка ────────────────────────────────────────────────────────────────
  check('правка количества и даты доставки → 200', (await post(own, { action: 'update', id: idS, qty: 15, delivery_dt: DELIV })).status === 200);
  const g2 = await api(own, 'production-plan');
  const eS2 = mine(g2.data).find((e) => e.planId === idS);
  check('после правки: 15 шт, своя дата доставки, производство прежнее',
    eS2 && eS2.qty === 15 && eS2.deliveryDt === DELIV && eS2.deliveryDefault === false && eS2.prodDt === PROD, eS2);
  check('только доставка (производство сброшено) → производство расчётное',
    (await post(own, { action: 'update', id: idM, prod_dt: null, delivery_dt: DELIV })).status === 200);
  const eM2 = mine((await api(own, 'production-plan')).data).find((e) => e.planId === idM);
  check('производство = доставка − 25 дн', eM2 && eM2.prodDefault === true && eM2.prodDt === addDays(DELIV, -DELIVERY_DAYS_DEFAULT), eM2);

  // ── Отказы ────────────────────────────────────────────────────────────────
  const bad = async (name, body, status = 400) => { const r = await post(own, body); check(`${name} → ${status}`, r.status === status, r); };
  await bad('партия без дат', { action: 'create', label: LABEL, rows: [{ qty: 1 }] });
  await bad('доставка раньше производства', { action: 'create', label: LABEL, prod_dt: DELIV, delivery_dt: PROD, rows: [{ qty: 1 }] });
  await bad('количество 0', { action: 'create', label: LABEL, prod_dt: PROD, rows: [{ qty: 0 }] });
  await bad('без размеров', { action: 'create', label: LABEL, prod_dt: PROD, rows: [] });
  await bad('без названия товара', { action: 'create', label: '  ', prod_dt: PROD, rows: [{ qty: 1 }] });
  await bad('битая дата', { action: 'create', label: LABEL, prod_dt: '11.01.2027', rows: [{ qty: 1 }] });
  await bad('один плохой размер из двух — не создаётся ничего', { action: 'create', label: LABEL, prod_dt: PROD, rows: [{ variant: 'L', qty: 5 }, { variant: 'XL', qty: -1 }] });
  check('после отказов партий по-прежнему две', mine((await api(own, 'production-plan')).data).length === 2);
  await bad('правка: снять обе даты', { action: 'update', id: idS, prod_dt: null, delivery_dt: null });
  await bad('действие без id', { action: 'update' });
  await bad('чужой/несуществующий id', { action: 'update', id: 999999999, qty: 1 }, 404);
  await bad('неизвестное действие', { action: 'nope', id: idS });

  // ── Фото товара ───────────────────────────────────────────────────────────
  check('фото: сохранить → 200', (await post(own, { action: 'photo_set', key: photoKey, photo: PNG })).status === 200);
  check('фото видно в ответе', (await api(own, 'production-plan')).data.photos?.[photoKey] === PNG);
  check('фото: заменить → 200 (одна строка на товар)', (await post(own, { action: 'photo_set', key: photoKey, photo: PNG })).status === 200
    && (await admin.query(`SELECT count(*)::int AS n FROM tenant.production_plan_photos WHERE cabinet_id=$1 AND key=$2`, [CAB, photoKey])).rows[0].n === 1);
  await bad('фото: не картинка', { action: 'photo_set', key: photoKey, photo: 'data:text/html;base64,AAAA' });
  await bad('фото: SVG нельзя', { action: 'photo_set', key: photoKey, photo: 'data:image/svg+xml;base64,AAAA' });
  await bad('фото: слишком большое', { action: 'photo_set', key: photoKey, photo: 'data:image/png;base64,' + 'A'.repeat(130000) });
  await bad('фото: неверный ключ', { action: 'photo_set', key: 'x:1', photo: PNG });
  await bad('фото: без картинки', { action: 'photo_set', key: photoKey });
  check('фото: убрать → 200', (await post(own, { action: 'photo_clear', key: photoKey })).status === 200);
  check('фото убрано', (await api(own, 'production-plan')).data.photos?.[photoKey] === undefined);

  // ── Роли ──────────────────────────────────────────────────────────────────
  const [v] = (await admin.query(`INSERT INTO auth.users (email, password_hash, name, email_verified_at)
    VALUES ($1, 'x', '__smoke viewer', now()) RETURNING user_id`, [`__smoke_prod_plan_${Date.now()}@sysell`])).rows;
  viewerId = v.user_id;
  await admin.query(`INSERT INTO auth.memberships (user_id, cabinet_id, role) VALUES ($1, $2, 'viewer')`, [viewerId, CAB]);
  const viewer = await cookieFor(viewerId);
  const gv = await api(viewer, 'production-plan');
  check('наблюдатель: чтение → 200, роль viewer', gv.status === 200 && gv.data.role === 'viewer', gv.status);
  check('наблюдатель: создание → 403', (await post(viewer, { action: 'create', label: LABEL, prod_dt: PROD, rows: [{ qty: 1 }] })).status === 403);
  check('наблюдатель: удаление → 403', (await post(viewer, { action: 'delete', id: idS })).status === 403);
  check('наблюдатель: фото → 403', (await post(viewer, { action: 'photo_set', key: photoKey, photo: PNG })).status === 403);
  check('без сессии → 401/403', [401, 403].includes((await api('', 'production-plan')).status));
  check('после попыток наблюдателя партий по-прежнему две', mine((await api(own, 'production-plan')).data).length === 2);

  // ── Удаление (мягкое) ─────────────────────────────────────────────────────
  check('удаление партии → 200', (await post(own, { action: 'delete', id: idS })).status === 200);
  const g3 = await api(own, 'production-plan');
  check('удалённой партии в плане нет, вторая осталась', mine(g3.data).length === 1 && mine(g3.data)[0].planId === idM, mine(g3.data));
  const [del] = (await admin.query(`SELECT deleted_at FROM tenant.production_plan_items WHERE cabinet_id=$1 AND id=$2`, [CAB, idS])).rows;
  check('удаление мягкое: строка осталась с deleted_at', !!del?.deleted_at, del);
  await bad('повторная правка удалённой', { action: 'update', id: idS, qty: 3 }, 404);

  // ── Страница ──────────────────────────────────────────────────────────────
  const page = await fetch(`${BASE}/cabinets/${CAB}/production-plan`, { headers: { cookie: own }, redirect: 'manual' });
  check('страница /production-plan → 200', page.status === 200, page.status);
} catch (e) {
  failed++;
  console.error('FAIL  исключение', e);
} finally {
  // Уборка — от админа, только своё: партии плана по метке, фото по ключу метки, временный наблюдатель.
  const d = await admin.query(`DELETE FROM tenant.production_plan_items WHERE cabinet_id=$1 AND label = $2`, [CAB, LABEL]);
  if (photoKey) await admin.query(`DELETE FROM tenant.production_plan_photos WHERE cabinet_id=$1 AND key=$2`, [CAB, photoKey]);
  console.log(`уборка: тестовых партий удалено ${d.rowCount}`);
  if (viewerId) {
    await admin.query(`DELETE FROM auth.memberships WHERE user_id=$1`, [viewerId]);
    await admin.query(`DELETE FROM auth.users WHERE user_id=$1`, [viewerId]);
    console.log(`уборка: временный наблюдатель ${viewerId} удалён`);
  }
  const after = await fingerprint();
  const foreignAfter = await foreign();
  check(`позиции заказов кабинета не тронуты (${after.n} строк, ${after.qty} шт)`, before.n === after.n && before.qty === after.qty && before.h === after.h, { before, after });
  check('чужие партии плана, чужие фото и ДДС — как до смоука',
    JSON.stringify(foreignBefore) === JSON.stringify(foreignAfter), { foreignBefore, foreignAfter });
  await supplierSweep(admin, CAB, supMark);
  await admin.end();
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
