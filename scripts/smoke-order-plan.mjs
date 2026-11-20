// scripts/smoke-order-plan.mjs — смоук «Плана заказов» (20.11.2026).
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-order-plan.mjs 1 [base]
// Пишет ТОЛЬКО своё и только в кабинет #1: партии плана, созданные кнопкой `place` (убираются по id), и временного
// наблюдателя (проверка 403). Заказы, справочник, ДДС не трогает — отпечаток позиций заказов сверяется до и после.
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
import { supplierMark, supplierSweep } from './lib/smokeSuppliers.mjs';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');
const { addDays } = await import('../lib/purchaseItems.js');

const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук пишет в БД — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
const EXPECTED_MODELS = 11; // модели кабинета #1 с планом продаж в горизонте на 20.11.2026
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
const post = (cookie, body) => api(cookie, 'order-plan', 'POST', body);

const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);

const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' }); // пароль — PGPASSFILE=/root/.pgpass-admin
await admin.connect();

const fingerprint = async () => (await admin.query(
  `SELECT count(*)::int AS n, COALESCE(sum(qty), 0)::text AS qty,
          md5(COALESCE(string_agg(id||':'||coalesce(label,'')||':'||coalesce(variant,'')||':'||qty||':'||coalesce(prod_dt::text,'')
              ||':'||coalesce(delivery_dt::text,'')||':'||coalesce(stage,''), '|' ORDER BY id), '')) AS h
     FROM tenant.purchase_order_lines WHERE cabinet_id = $1`, [CAB])).rows[0];
const foreign = async (ids) => (await admin.query(
  `SELECT (SELECT count(*)::int FROM tenant.production_plan_items WHERE cabinet_id = $1 AND NOT (id = ANY($2::bigint[]))) AS items,
          (SELECT count(*)::int FROM tenant.dds_movements WHERE cabinet_id = $1) AS dds`, [CAB, ids])).rows[0];

const created = [];
const before = await fingerprint();
const foreignBefore = await foreign([]);
let viewerId = null, supMark = null;
try {
  supMark = await supplierMark(admin, CAB);
  // ── Чтение ─────────────────────────────────────────────────────────────────
  const g0 = await api(own, 'order-plan');
  check('GET → 200', g0.status === 200 && g0.data.ok === true, g0);
  const d0 = g0.data;
  check('ответ: params, slots, rows, totals, unmatched, today, role',
    d0.params && Array.isArray(d0.slots) && Array.isArray(d0.rows) && Array.isArray(d0.totals?.bySlot) && Array.isArray(d0.unmatched)
    && /^\d{4}-\d{2}-\d{2}$/.test(d0.today || '') && d0.role === 'owner', Object.keys(d0));
  check(`моделей с планом продаж: ${EXPECTED_MODELS}`, d0.rows.length === EXPECTED_MODELS, d0.rows.map((r) => r.code));
  check('слоты: шаг = cadence, приезд = заказ + произв. + дост.', d0.slots.length > 0 && d0.slots.every((s, i) =>
    s.arrivalDt === addDays(s.orderDt, d0.params.prodDays + d0.params.deliveryDays)
    && (i === 0 || s.orderDt === addDays(d0.slots[i - 1].orderDt, d0.params.cadence))), d0.slots);
  check('поставщик (lastSupplier) в ответ не идёт даже владельцу', !JSON.stringify(d0).includes('lastSupplier'));
  check('у каждой строки ячейка на каждый слот, Σ размеров = qty',
    d0.rows.every((r) => r.cells.length === d0.slots.length && r.cells.every((c) => (c.sizes || []).reduce((s, x) => s + x.qty, 0) === c.qty)));
  check('итог по слотам = Σ ячеек', d0.totals.bySlot.every((t, i) => t === d0.rows.reduce((s, r) => s + r.cells[i].qty, 0)));

  // Одна цифра: «заказано/в плане» = неприехавшие записи «Производственного плана» по модели (заказы + партии плана;
  // смоук production-plan сверяет заказанное с «Товарами в закупке»).
  const pp = await api(own, 'production-plan');
  // Поступление = всё, что не принято (прибывшее без приёмки — тоже), кроме черновиков заказов.
  const incOf = (id) => (pp.data.entries || []).filter((e) => e.groupKey === `a:${id}` && e.deliveryDt && e.status !== 'draft'
      && !(e.source === 'order' && e.status === 'accepted') && !(e.source === 'plan' && e.deliveryDone))
    .reduce((s, e) => s + Number(e.qty || 0), 0);
  const badInc = d0.rows.filter((r) => r.incomingTotal !== incOf(r.articleId)).map((r) => ({ code: r.code, plan: r.incomingTotal, pp: incOf(r.articleId) }));
  check('«заказано/в плане» = записи производственного плана по модели', pp.status === 200 && badInc.length === 0, badInc);

  // Остаток модели: часть МП = Σ «доступно» её карточек WB/Ozon, как на «Потребности» (loadStockSources: WB quantity
  // + в пути от клиента, Ozon fbo_present − fbo_reserved, отрицательное → 0 по каждому SKU); stockNow = МП + ФФ + новое ФФ.
  {
    const { withTenant } = await import('../lib/db.js');
    const { loadStockSources } = await import('../lib/purchaseNeedData.js');
    const src = await withTenant(CAB, () => loadStockSources());
    const wb = new Map(src.wbStock.map((x) => [Number(x.sku_key), Math.max(0, Number(x.available) || 0) + (Number(x.in_way_from) || 0)]));
    const oz = new Map(src.ozStock.map((x) => [Number(x.sku_key), Math.max(0, Number(x.available) || 0)]));
    const links = (await admin.query(
      `SELECT k.supplier_article_id AS aid, k.platform, k.nm_id, k.product_id FROM tenant.supplier_article_links k
         JOIN tenant.supplier_articles sa ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
        WHERE k.cabinet_id = $1`, [CAB])).rows;
    const linked = d0.rows.filter((r) => links.some((l) => Number(l.aid) === r.articleId));
    if (!linked.length) {
      console.log('NOTE  остаток = Σ карточек: у моделей плана пока нет привязанных карточек WB/Ozon — сверка пропущена');
    } else {
      const bad = [];
      for (const r of linked) {
        const mine = links.filter((l) => Number(l.aid) === r.articleId);
        const wbIds = [...new Set(mine.filter((l) => l.nm_id != null).map((l) => Number(l.nm_id)))];
        const ozIds = [...new Set(mine.filter((l) => l.product_id != null).map((l) => Number(l.product_id)))];
        const exp = wbIds.reduce((s, i) => s + (wb.get(i) || 0), 0) + ozIds.reduce((s, i) => s + (oz.get(i) || 0), 0);
        const ffNew = Math.max(0, (r.ffNew?.arrived || 0) - (r.ffNew?.toMp || 0));
        const mpPart = r.stockNow - (r.stockFf || 0) - ffNew;
        if (r.stockMp !== exp || mpPart !== exp) bad.push({ code: r.code, stockNow: r.stockNow, stockMp: r.stockMp, stockFf: r.stockFf, ffNew, exp });
      }
      check(`остаток модели (без ФФ) = Σ «доступно» её карточек, как на «Потребности» (${linked.length} моделей с карточками)`, bad.length === 0, bad);
    }
  }

  // ── Кнопка «В план» ───────────────────────────────────────────────────────
  let target = null;
  for (const r of d0.rows) { const ci = r.cells.findIndex((c) => c.qty > 0); if (ci >= 0) { target = { r, ci, c: r.cells[ci] }; break; } }
  check('есть ячейка с предложением > 0', !!target);
  if (target) {
    const { r, ci, c } = target;
    const sizes = c.sizes.filter((s) => s.qty > 0);
    const p1 = await post(own, { action: 'place', articleId: r.articleId, orderDt: c.orderDt, rows: sizes });
    check(`place ${r.code} ${c.orderDt} (${c.qty} шт) → 200`, p1.status === 200 && (p1.data.ids || []).length === sizes.length, p1);
    created.push(...(p1.data.ids || []));
    const rowsDb = (await admin.query(
      `SELECT label, variant, qty, prod_dt::text AS prod_dt, delivery_dt::text AS delivery_dt, note FROM tenant.production_plan_items
        WHERE cabinet_id = $1 AND id = ANY($2::bigint[]) ORDER BY id`, [CAB, created])).rows;
    const prod = addDays(c.orderDt, d0.params.prodDays);
    check('партии: код модели, «План заказов…», даты заказ+произв. и +дост., Σ шт = ячейке',
      rowsDb.length === sizes.length && rowsDb.every((x) => x.label === r.code && /^План заказов, заказ ≈ \d{2}\.\d{2}\.\d{4}$/.test(x.note || '')
        && x.prod_dt === prod && x.delivery_dt === addDays(prod, d0.params.deliveryDays))
      && rowsDb.reduce((s, x) => s + Number(x.qty), 0) === c.qty, rowsDb);
    const g1 = await api(own, 'order-plan');
    const r1 = (g1.data.rows || []).find((x) => x.articleId === r.articleId);
    const c1 = r1?.cells?.[ci];
    check(`после place предложение слота ≤ 1 (было ${c.qty}, стало ${c1?.qty})`, c1 && c1.orderDt === c.orderDt && c1.qty <= 1, c1);
    check('после place «заказано/в плане» выросло на поставленное', r1 && r1.incomingTotal === r.incomingTotal + c.qty, { was: r.incomingTotal, now: r1?.incomingTotal });

    // ── Отказы ──────────────────────────────────────────────────────────────
    const bad = async (name, body, status = 400) => { const x = await post(own, body); check(`${name} → ${status}`, x.status === status, x); };
    await bad('place с qty 0', { action: 'place', articleId: r.articleId, orderDt: c.orderDt, rows: [{ variant: sizes[0].variant, qty: 0 }] });
    await bad('place без размеров', { action: 'place', articleId: r.articleId, orderDt: c.orderDt, rows: [] });
    await bad('place: дробное количество', { action: 'place', articleId: r.articleId, orderDt: c.orderDt, rows: [{ variant: '', qty: 1.5 }] });
    await bad('place: дата не из слотов', { action: 'place', articleId: r.articleId, orderDt: addDays(c.orderDt, 1), rows: [{ variant: '', qty: 1 }] });
    await bad('place: модель не из плана', { action: 'place', articleId: 999999999, orderDt: c.orderDt, rows: [{ variant: '', qty: 1 }] });
    await bad('неизвестное действие', { action: 'nope' });
  }
  const nowMine = (await admin.query(`SELECT count(*)::int AS n FROM tenant.production_plan_items WHERE cabinet_id=$1 AND id = ANY($2::bigint[])`, [CAB, created])).rows[0].n;
  check('после отказов новых партий не появилось', (await foreign(created)).items === foreignBefore.items && nowMine === created.length);

  // ── Роли ──────────────────────────────────────────────────────────────────
  const [v] = (await admin.query(`INSERT INTO auth.users (email, password_hash, name, email_verified_at)
    VALUES ($1, 'x', '__smoke viewer', now()) RETURNING user_id`, [`__smoke_order_plan_${Date.now()}@sysell`])).rows;
  viewerId = v.user_id;
  await admin.query(`INSERT INTO auth.memberships (user_id, cabinet_id, role) VALUES ($1, $2, 'viewer')`, [viewerId, CAB]);
  const viewer = await cookieFor(viewerId);
  const gv = await api(viewer, 'order-plan');
  check('наблюдатель: чтение → 200, роль viewer, те же цифры', gv.status === 200 && gv.data.role === 'viewer'
    && JSON.stringify(gv.data.totals) === JSON.stringify((await api(own, 'order-plan')).data.totals), gv.status);
  check('наблюдатель: поставщика в ответе нет', !JSON.stringify(gv.data).includes('lastSupplier'));
  if (target) {
    check('наблюдатель: place → 403', (await post(viewer, { action: 'place', articleId: target.r.articleId, orderDt: target.c.orderDt,
      rows: [{ variant: '', qty: 1 }] })).status === 403);
  }
  check('без сессии → 401/403', [401, 403].includes((await api('', 'order-plan')).status));

  // ── Страница ──────────────────────────────────────────────────────────────
  const page = await fetch(`${BASE}/cabinets/${CAB}/order-plan`, { headers: { cookie: own }, redirect: 'manual' });
  check('страница /order-plan → 200', page.status === 200, page.status);
} catch (e) {
  failed++;
  console.error('FAIL  исключение', e);
} finally {
  // Уборка — от админа, только своё: партии, созданные place (по id), временный наблюдатель.
  if (created.length) {
    const d = await admin.query(`DELETE FROM tenant.production_plan_items WHERE cabinet_id=$1 AND id = ANY($2::bigint[]) AND note LIKE 'План заказов%'`, [CAB, created]);
    console.log(`уборка: тестовых партий удалено ${d.rowCount}`);
  }
  if (viewerId) {
    await admin.query(`DELETE FROM auth.memberships WHERE user_id=$1`, [viewerId]);
    await admin.query(`DELETE FROM auth.users WHERE user_id=$1`, [viewerId]);
    console.log(`уборка: временный наблюдатель ${viewerId} удалён`);
  }
  const after = await fingerprint();
  const foreignAfter = await foreign([]);
  check(`позиции заказов кабинета не тронуты (${after.n} строк, ${after.qty} шт)`, before.n === after.n && before.qty === after.qty && before.h === after.h, { before, after });
  check('партии плана и ДДС — как до смоука', JSON.stringify(foreignBefore) === JSON.stringify(foreignAfter), { foreignBefore, foreignAfter });
  await supplierSweep(admin, CAB, supMark);
  await admin.end();
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
