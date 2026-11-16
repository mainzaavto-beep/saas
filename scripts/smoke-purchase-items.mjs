#!/usr/bin/env node
// scripts/smoke-purchase-items.mjs — смоук «Товаров в закупке» и «Справочника артикулов» (15.11.2026). Только кабинет #1.
// Создаёт тестовый заказ с двумя размерами → сверяет расчётные даты (30 + 25 дн), свои даты и их сброс, этап,
// «даты всем позициям», части после отправки, просрочку → справочник (создание, дубль, привязка, чужая привязка,
// мягкое удаление) → удаляет за собой всё созданное. В конце сверяет отпечаток СУЩЕСТВУЮЩИХ позиций кабинета:
// до и после — один и тот же (смоук чужие строки не трогает).
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-purchase-items.mjs [cabinetId=1] [baseUrl]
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
const CODE = '__smoke-art-1', CODE2 = '__smoke-art-2', MODEL = '__smoke-model-1', ALIAS_A = '__smoke-alias-a', ALIAS_B = '__smoke-alias-b';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let failed = 0;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 400)}`); if (!cond) failed++; };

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
const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' }); // пароль — PGPASSFILE=/root/.pgpass-admin
await admin.connect();
const fingerprint = async () => (await admin.query(
  `SELECT count(*)::int AS n, COALESCE(sum(qty), 0)::text AS qty,
          md5(COALESCE(string_agg(id||':'||coalesce(label,'')||':'||coalesce(variant,'')||':'||qty||':'||coalesce(price_cny::text,'')||':'||coalesce(weight_kg::text,'')
              ||':'||coalesce(prod_dt::text,'')||':'||coalesce(delivery_dt::text,'')||':'||coalesce(stage,''), '|' ORDER BY id), '')) AS h
     FROM tenant.purchase_order_lines WHERE cabinet_id = $1`, [CAB])).rows[0];
const before = await fingerprint();
const dirBefore = (await admin.query(`SELECT count(*)::int AS n FROM tenant.supplier_articles WHERE cabinet_id = $1`, [CAB])).rows[0].n;

let orderId = null;
let supMark = null;
try {
  supMark = await supplierMark(admin, CAB);
  const c = await api(own, 'purchase-orders', 'POST', { action: 'create', supplier: '__smoke purchase-items', rate_cny: 11.9, order_dt: '2026-10-01' });
  check('заказ создан', c.status === 200 && c.data.id > 0, c);
  orderId = c.data.id;
  const P = (action, b) => api(own, 'purchase-orders', 'POST', { action, order_id: orderId, ...b });
  const st = await P('update', { status: 'ordered' });
  check('статус «заказан»', st.status === 200, st);
  const m = (await P('line_add', { label: CODE, variant: 'M', qty: 100, price_cny: 10 })).data.id;
  const s = (await P('line_add', { label: CODE, variant: 'S', qty: 50, price_cny: 10 })).data.id;

  const items = async () => {
    const r = await api(own, 'purchase-items');
    const mine = (r.data.rows || []).filter((x) => x.orderId === orderId);
    return { r, mine, M: mine.find((x) => x.lineId === m), S: mine.find((x) => x.lineId === s) };
  };
  let v = await items();
  check('GET purchase-items 200, две позиции заказа', v.r.status === 200 && v.mine.length === 2, v.r);
  check('контакт поставщика в ответ не попал', !JSON.stringify(v.r.data).includes('supplier_contact'));
  check('расчётные даты: +30 и ещё +25', v.M?.prodDt === '2026-10-31' && v.M?.deliveryDt === '2026-11-25' && v.M.prodDefault && v.M.deliveryDefault, v.M);
  check('статус по заказу — «заказан»', v.M?.status === 'ordered' && v.M.parts.length === 1 && v.M.parts[0].rest && v.M.parts[0].qty === 100, v.M);
  check('размеры одного товара — одна группа', v.M?.groupKey && v.M.groupKey === v.S?.groupKey, [v.M?.groupKey, v.S?.groupKey]);
  check('сетка недель: ≥ 8 недель, текущая помечена', (v.r.data.weeks || []).filter((w) => w.from).length >= 8 && v.r.data.weeks.some((w) => w.current), v.r.data.weeks);
  const stored = async (id) => (await admin.query(`SELECT prod_dt::text, delivery_dt::text, stage FROM tenant.purchase_order_lines WHERE cabinet_id=$1 AND id=$2`, [CAB, id])).rows[0];
  const s0 = await stored(m);
  check('расчётные даты в БД не записаны', s0.prod_dt == null && s0.delivery_dt == null && s0.stage == null, s0);

  check('этап руками → 200', (await P('line_update', { id: m, stage: 'production' })).status === 200);
  check('этап вне списка → 400', (await P('line_update', { id: m, stage: 'transit' })).status === 400);
  check('своя дата производства → 200', (await P('line_update', { id: m, prod_dt: '2026-12-01' })).status === 200);
  v = await items();
  check('этап «в производстве», доставка едет за производством', v.M?.status === 'production' && v.M.prodDt === '2026-12-01' && !v.M.prodDefault
    && v.M.deliveryDt === '2026-12-26' && v.M.deliveryDefault, v.M);
  check('соседний размер не изменился', v.S?.status === 'ordered' && v.S.prodDt === '2026-10-31', v.S);
  await P('line_update', { id: m, prod_dt: null, stage: null });
  v = await items();
  check('сброс своей даты и этапа → расчётные', v.M?.prodDt === '2026-10-31' && v.M.prodDefault && v.M.status === 'ordered', v.M);

  await P('line_update', { id: s, delivery_dt: '2026-11-01' });
  v = await items();
  check('дата в прошлом → просрочено, колонка «Просрочено»', v.S?.late === true && v.S.parts[0].week === 'late' && v.r.data.weeks[0]?.key === 'late', v.S);

  const none = await P('lines_dates', {});
  check('даты всем: без дат → 400', none.status === 400, none);
  const all = await P('lines_dates', { delivery_dt: '2027-02-01' });
  check('даты всем позициям → 200', all.status === 200 && all.data.lines === 2, all);
  v = await items();
  check('дата доставки у обеих позиций', v.M?.deliveryDt === '2027-02-01' && v.S?.deliveryDt === '2027-02-01' && v.M.prodDefault, [v.M, v.S]);
  const copy = await P('line_copy', { id: m, variant: 'L' });
  check('копия позиции наследует дату', copy.status === 200 && (await stored(copy.data.id)).delivery_dt === '2027-02-01', copy);

  const sh = await P('ship_add', { lines: [{ line_id: m, qty_shipped: 40 }] });
  check('отправка части → 200', sh.status === 200 && sh.data.id > 0, sh);
  v = await items();
  const parts = v.M?.parts || [];
  check('позиция по частям: остаток 60 + в пути 40', parts.length === 2 && parts[0].rest && parts[0].qty === 60 && parts[1].status === 'transit' && parts[1].qty === 40, parts);
  // Заказ с отправкой уходит в «отгружается» → неотправленный остаток без своего этапа считается «в производстве».
  check('статус позиции — по отстающей части (остаток «в производстве»)', v.M?.status === 'production' && parts[0].status === 'production', v.M?.status);

  // Справочник артикулов.
  const d0 = await api(own, 'supplier-articles');
  check('GET supplier-articles 200; позиции заказа — «нет в справочнике»', d0.status === 200 && (d0.data.unbound || []).some((u) => u.label === CODE), d0);
  const a = await api(own, 'supplier-articles', 'POST', { action: 'create', code: CODE, supplier: '__smoke purchase-items', name: 'тест' });
  check('артикул поставщика создан', a.status === 200 && a.data.id > 0, a);
  const aid = a.data.id;
  check('дубль артикула (другой регистр) → 400', (await api(own, 'supplier-articles', 'POST', { action: 'create', code: ` ${CODE.toUpperCase()} ` })).status === 400);
  check('пустой артикул → 400', (await api(own, 'supplier-articles', 'POST', { action: 'create', code: '  ' })).status === 400);
  const d1 = await api(own, 'supplier-articles');
  const it = (d1.data.items || []).find((x) => x.id === aid);
  check('в заказах: 3 позиции (M, S и копия L), 250 шт', it?.usage?.lines === 3 && it.usage.qty === 250 && it.usage.orders === 1, it);
  check('из «нет в справочнике» ушло', !(d1.data.unbound || []).some((u) => u.label === CODE));
  v = await items();
  check('позиции привязаны к артикулу поставщика', v.M?.supplierArticle?.id === aid && v.S?.supplierArticle?.id === aid, v.M?.supplierArticle);

  // Артикул WB для привязки — из строк «Потребности» (активный), чтобы заодно проверить «с учётом заказанного».
  const need0 = await api(own, 'purchase-need?window=7&horizon=30');
  const needRow = (d, k) => (d.rows || []).find((r) => (r.skus?.wb || []).map(Number).includes(Number(k)));
  const nm = (need0.data.rows || []).find((r) => r.skus?.wb?.length)?.skus.wb[0]
    ?? (await admin.query(`SELECT nm_id FROM tenant.wb_articles WHERE cabinet_id = $1 ORDER BY nm_id LIMIT 1`, [CAB])).rows[0]?.nm_id;
  if (nm) {
    const l1 = await api(own, 'supplier-articles', 'POST', { action: 'link_add', id: aid, platform: 'wb', nm_id: Number(nm), variant: 'M' });
    check('привязка артикула WB → 200', l1.status === 200 && l1.data.link_id > 0, l1);
    const l2 = await api(own, 'supplier-articles', 'POST', { action: 'link_add', id: aid, platform: 'wb', nm_id: Number(nm) });
    check('повторная привязка — без дубля', l2.status === 200 && l2.data.duplicate === true, l2);
    const b = await api(own, 'supplier-articles', 'POST', { action: 'create', code: CODE2 });
    const l3 = await api(own, 'supplier-articles', 'POST', { action: 'link_add', id: b.data.id, platform: 'wb', nm_id: Number(nm) });
    check('тот же артикул ко второму поставщицкому → 400', l3.status === 400, l3);
    check('привязка без площадки → 400', (await api(own, 'supplier-articles', 'POST', { action: 'link_add', id: aid, platform: 'x', nm_id: 1 })).status === 400);
    const d2 = await api(own, 'supplier-articles');
    const links = (d2.data.items || []).find((x) => x.id === aid)?.links || [];
    check('привязка видна в справочнике', links.length === 1 && Number(links[0].nm_id) === Number(nm) && links[0].variant === 'M', links);
    // «Потребность»: размер M (100 шт, отправка не принята) едет на привязанный артикул; S и L без привязки — в «не привязано».
    const r0 = needRow(need0.data, nm);
    if (r0) {
      const need1 = await api(own, 'purchase-need?window=7&horizon=30');
      const r1 = needRow(need1.data, nm);
      check('потребность: заказанное через справочник +100 шт на артикул', need1.status === 200 && r1?.orderedQty === r0.orderedQty + 100, [r0.orderedQty, r1?.orderedQty]);
      check('потребность: «Закупить» не изменилось', r1?.needQty === r0.needQty && need1.data.totals.needQty === need0.data.totals.needQty, [r0.needQty, r1?.needQty]);
      check('потребность: «с учётом заказанного» = формула с заказанным', r1?.needQtyOrdered === Math.max(0, r0.needQtyOrdered - 100) && need1.data.totals.orderedQty === need0.data.totals.orderedQty + 100, [r0.needQtyOrdered, r1?.needQtyOrdered]);
      const un = (need1.data.orderedUnlinked || []).find((u) => u.label === CODE);
      check('потребность: размеры без привязки (S + L = 150 шт) — в «не привязано»', un?.qty === 150 && un.reason === 'no_links', un);
    } else {
      console.log('SKIP  потребность: привязанного артикула нет в строках');
    }
    check('отвязка → 200', (await api(own, 'supplier-articles', 'POST', { action: 'link_delete', link_id: l1.data.link_id })).status === 200);
    check('отвязка повторно → 404', (await api(own, 'supplier-articles', 'POST', { action: 'link_delete', link_id: l1.data.link_id })).status === 404);
  } else {
    console.log('SKIP  привязки: в кабинете нет артикулов WB');
  }
  // ---- модель = внутренний артикул (16.11.2026): названия у поставщиков, выбор из списка, фото, перенос старого ключа ----
  {
    const P = (action, b) => api(own, 'purchase-orders', 'POST', { action, order_id: orderId, ...b });
    const la = (await P('line_add', { label: ALIAS_A, variant: 'M', qty: 7, price_cny: 5 })).data.id;
    const lb = (await P('line_add', { label: ALIAS_B, variant: 'L', qty: 3, price_cny: 5 })).data.id;
    const mc = await api(own, 'supplier-articles', 'POST', { action: 'create', code: MODEL, name: 'смоук-модель', alias: { code: ALIAS_A, supplier: 'Фабрика А' } });
    check('модель с названием поставщика создана', mc.status === 200 && mc.data.id > 0, mc);
    const mid = mc.data.id;
    check('название поставщика = чужой код → 400', (await api(own, 'supplier-articles', 'POST', { action: 'alias_add', id: mid, code: CODE })).status === 400);
    check('код модели = чужое название поставщика → 400', (await api(own, 'supplier-articles', 'POST', { action: 'create', code: ` ${ALIAS_A.toUpperCase()} ` })).status === 400);
    await admin.query(`INSERT INTO tenant.production_plan_photos (cabinet_id, key, photo) VALUES ($1, $2, $3) ON CONFLICT (cabinet_id, key) DO UPDATE SET photo = EXCLUDED.photo`, [CAB, `l:${ALIAS_B}`, PNG]);
    check('второе название поставщика → 200', (await api(own, 'supplier-articles', 'POST', { action: 'alias_add', id: mid, code: ALIAS_B, supplier: 'Фабрика Б' })).status === 200);
    const dm = await api(own, 'supplier-articles');
    const mdl = (dm.data.items || []).find((x) => x.id === mid);
    check('у модели 2 названия поставщика', mdl?.aliases?.length === 2, mdl);
    check('фото плана под старым ключом переехало в модель', mdl?.photo === PNG, mdl?.photo?.slice(0, 40));
    const left = (await admin.query(`SELECT count(*)::int AS n FROM tenant.production_plan_photos WHERE cabinet_id=$1 AND key=$2`, [CAB, `l:${ALIAS_B}`])).rows[0].n;
    check('старое фото плана убрано', left === 0, left);
    check('выбор несуществующей модели → 400', (await P('line_update', { id: lb, article_id: 999999999 })).status === 400);
    const lc = await P('line_add', { label: 'смоук без названия', qty: 2, price_cny: 5, article_id: mid });
    check('позиция с моделью из списка → 200', lc.status === 200, lc);
    const pi = await api(own, 'purchase-items');
    const rowsM = (pi.data.rows || []).filter((x) => [la, lb, lc.data.id].includes(x.lineId));
    check('3 позиции (2 названия поставщиков + выбор из списка) — один товар модели',
      rowsM.length === 3 && rowsM.every((x) => x.groupKey === `a:${mid}` && x.groupLabel === MODEL), rowsM.map((x) => [x.lineId, x.groupKey]));
    check('фото модели в «Товарах в закупке»', rowsM.every((x) => x.photo === PNG));
    const pp = await api(own, 'production-plan');
    check('фото модели в плане', pp.data.photos?.[`a:${mid}`] === PNG);
    check('фото: не картинка → 400', (await api(own, 'supplier-articles', 'POST', { action: 'photo_set', id: mid, photo: 'data:image/svg+xml;base64,AA==' })).status === 400);
    check('фото удалено → 200', (await api(own, 'supplier-articles', 'POST', { action: 'photo_clear', id: mid })).status === 200);
    const alB = mdl.aliases.find((x) => x.code === ALIAS_B);
    check('убрать название → 200', (await api(own, 'supplier-articles', 'POST', { action: 'alias_delete', alias_id: alB.id })).status === 200);
    check('удаление модели → 200', (await api(own, 'supplier-articles', 'POST', { action: 'delete', id: mid })).status === 200);
    const freed = (await admin.query(`SELECT count(*)::int AS n FROM tenant.supplier_article_aliases WHERE cabinet_id=$1 AND article_id=$2`, [CAB, mid])).rows[0].n;
    check('названия удалённой модели освободились', freed === 0, freed);
    const pi2 = await api(own, 'purchase-items');
    const rc = (pi2.data.rows || []).find((x) => x.lineId === lc.data.id);
    check('позиция с удалённой моделью идёт своей строкой по названию', rc?.groupKey === 'l:смоук без названия', rc?.groupKey);
  }
  check('переименование → 200', (await api(own, 'supplier-articles', 'POST', { action: 'update', id: aid, name: 'тест 2' })).status === 200);
  check('удаление из справочника → 200', (await api(own, 'supplier-articles', 'POST', { action: 'delete', id: aid })).status === 200);
  const d3 = await api(own, 'supplier-articles');
  check('удалённого в справочнике нет', !(d3.data.items || []).some((x) => x.id === aid));
  check('действие без id → 400', (await api(own, 'supplier-articles', 'POST', { action: 'update' })).status === 400);
  check('без сессии → 401/403', [401, 403].includes((await api('', 'purchase-items')).status));
} catch (e) {
  failed++;
  console.error('FAIL  исключение', e);
} finally {
  // Уборка — от админа, только своё: тестовые артикулы справочника (по коду) и тестовый заказ целиком.
  await admin.query(`DELETE FROM tenant.supplier_article_links WHERE cabinet_id=$1 AND supplier_article_id IN
    (SELECT id FROM tenant.supplier_articles WHERE cabinet_id=$1 AND code IN ($2, $3))`, [CAB, CODE, CODE2]);
  await admin.query(`DELETE FROM tenant.supplier_article_aliases WHERE cabinet_id=$1 AND article_id IN
    (SELECT id FROM tenant.supplier_articles WHERE cabinet_id=$1 AND code IN ($2, $3, $4))`, [CAB, CODE, CODE2, MODEL]);
  await admin.query(`DELETE FROM tenant.supplier_article_links WHERE cabinet_id=$1 AND supplier_article_id IN
    (SELECT id FROM tenant.supplier_articles WHERE cabinet_id=$1 AND code = $2)`, [CAB, MODEL]);
  await admin.query(`DELETE FROM tenant.production_plan_photos WHERE cabinet_id=$1 AND key IN ($2, $3)`, [CAB, `l:${ALIAS_A}`, `l:${ALIAS_B}`]);
  await admin.query(`DELETE FROM tenant.supplier_articles WHERE cabinet_id=$1 AND code IN ($2, $3, $4)`, [CAB, CODE, CODE2, MODEL]);
  if (orderId) {
    // Оплат и платной логистики у тестового заказа нет — строк ДДС он не создаёт (в ДДС смоук не пишет, гард ddsGuard).
    const dds = (await admin.query(`SELECT count(*)::int AS n FROM tenant.dds_movements WHERE cabinet_id=$1 AND source_ref LIKE $2`, [CAB, `order:${orderId}:%`])).rows[0].n;
    check('тестовый заказ не оставил строк в ДДС', dds === 0, dds);
    await admin.query(`DELETE FROM tenant.purchase_shipment_lines WHERE cabinet_id=$1 AND shipment_id IN (SELECT id FROM tenant.purchase_shipments WHERE cabinet_id=$1 AND order_id=$2)`, [CAB, orderId]);
    for (const t of ['purchase_shipments', 'purchase_order_payments', 'purchase_order_lines']) await admin.query(`DELETE FROM tenant.${t} WHERE cabinet_id=$1 AND order_id=$2`, [CAB, orderId]);
    await admin.query(`DELETE FROM tenant.purchase_orders WHERE cabinet_id=$1 AND id=$2`, [CAB, orderId]);
    console.log(`уборка: заказ ${orderId} и тестовые артикулы удалены`);
  }
  const after = await fingerprint();
  const dirAfter = (await admin.query(`SELECT count(*)::int AS n FROM tenant.supplier_articles WHERE cabinet_id = $1`, [CAB])).rows[0].n;
  check(`существующие позиции кабинета не тронуты (${after.n} строк, ${after.qty} шт)`, before.n === after.n && before.qty === after.qty && before.h === after.h, { before, after });
  check('справочник после уборки — как до смоука', dirBefore === dirAfter, { dirBefore, dirAfter });
  await supplierSweep(admin, CAB, supMark);
  await admin.end();
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
