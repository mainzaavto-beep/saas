// scripts/smoke-sales-plan-article.mjs — смоук «план продаж по внутреннему артикулу» (миграция 083).
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-sales-plan-article.mjs 1 [base]
// Пишет ТОЛЬКО своё и только в кабинет #1: строки плана в месяцах 2099-01..03 (копирование/перенос) и одну временную привязку
// модели к карточке WB (если у модели её не было). Остальные строки плана сверяются до и после.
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
const PERIOD = '2099-01';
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
const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);
const api = async (path, method = 'GET', body) => {
  const r = await fetch(`${BASE}/api/cabinets/${CAB}/${path}`, {
    method, headers: { cookie: own, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' });
await admin.connect();
const fingerprint = async () => (await admin.query(
  `SELECT count(*)::int AS n, md5(COALESCE(string_agg(id||':'||period||':'||platform||':'||coalesce(nm_id::text,'')||':'||coalesce(product_id::text,'')
          ||':'||qty_plan||':'||status||':'||updated_at::text, '|' ORDER BY id), '')) AS h
     FROM tenant.sales_plan WHERE cabinet_id = $1 AND period NOT LIKE '2099-%'`, [CAB])).rows[0];

let tempLinkId = null;
const before = await fingerprint();
let supMark = null;
try {
  supMark = await supplierMark(admin, CAB);
  const [art] = (await admin.query(
    `SELECT id, code FROM tenant.supplier_articles sa WHERE cabinet_id=$1 AND deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM tenant.supplier_article_links k WHERE k.cabinet_id=sa.cabinet_id AND k.supplier_article_id=sa.id AND k.platform='wb')
      ORDER BY id LIMIT 1`, [CAB])).rows;
  if (!art) throw new Error('нет модели без привязки WB — смоуку не на чем проверять');
  const aid = Number(art.id);

  // 1. Справочник в форме — модели, у этой модели карточки WB нет.
  let f = await api(`plan/fact?period=${PERIOD}&platform=WB`);
  const d = (f.data.directory || []).find((x) => x.article_id === aid);
  check('форма: модель без карточки есть в справочнике', d && d.skus.length === 0, f.data.directory?.slice(0, 3));

  // 2. Создание строки по модели (WB и Ozon) — без карточки.
  let r = await api('plan', 'POST', { period: PERIOD, platform: 'WB', sku_label: art.code, article_id: aid, qty_plan: 10, price_no_spp: 1000 });
  check('создание строки WB по внутреннему артикулу → 200', r.status === 200 && r.data.created, r);
  const rowId = r.data.id;
  r = await api('plan', 'POST', { period: PERIOD, platform: 'OZON', sku_label: art.code, article_id: aid, qty_plan: 5, price_no_spp: 900 });
  check('создание строки Ozon по внутреннему артикулу → 200', r.status === 200 && r.data.created, r);
  r = await api('plan', 'POST', { period: PERIOD, platform: 'YA', sku_label: art.code, article_id: aid, qty_plan: 1 });
  check('Яндекс убран (20.11.2026) → 400', r.status === 400, r);
  r = await api('plan', 'POST', { period: PERIOD, platform: 'WB', sku_label: art.code, article_id: aid, qty_plan: 12, price_no_spp: 1000 });
  check('повтор той же модели в месяце — обновление, не дубль', r.status === 200 && r.data.updated && r.data.id === rowId, r);
  r = await api('plan', 'POST', { period: PERIOD, platform: 'WB', sku_label: 'x', article_id: 987654321 });
  check('несуществующая модель → 400', r.status === 400, r);
  r = await api('plan', 'POST', { period: PERIOD, platform: 'WB', sku_label: 'x' });
  check('без модели и артикула → 400', r.status === 400, r);

  // 3. План-факт: строка видна, «нет карточки», факта нет.
  f = await api(`plan/fact?period=${PERIOD}&platform=WB`);
  let it = (f.data.items || []).find((x) => x.id === rowId);
  check('план-факт: строка по модели видна', !!it, f.data.items);
  check('без карточки: no_card, факт пуст, qty_plan 12', it && it.no_card && it.qty_fact == null && it.qty_plan === 12 && it.article_code === art.code, it);

  // 4. Правка строки по id.
  r = await api('plan', 'POST', { ...it, qty_plan: 15 });
  check('правка строки по модели → 200', r.status === 200, r);

  // 5. Привязали карточку WB позже — факт пошёл по ней сам.
  const [nm] = (await admin.query(
    `SELECT a.nm_id FROM tenant.wb_articles a WHERE a.cabinet_id=$1
        AND NOT EXISTS (SELECT 1 FROM tenant.supplier_article_links k WHERE k.cabinet_id=a.cabinet_id AND k.platform='wb' AND k.nm_id=a.nm_id)
      ORDER BY a.nm_id LIMIT 1`, [CAB])).rows;
  if (nm) {
    tempLinkId = (await admin.query(
      `INSERT INTO tenant.supplier_article_links (cabinet_id, supplier_article_id, platform, nm_id, note)
       VALUES ($1,$2,'wb',$3,'__smoke-sales-plan') RETURNING id`, [CAB, aid, nm.nm_id])).rows[0].id;
    f = await api(`plan/fact?period=${PERIOD}&platform=WB`);
    it = (f.data.items || []).find((x) => x.id === rowId);
    check('после привязки: skus = карточка, no_card снят', it && !it.no_card && it.skus.includes(Number(nm.nm_id)) && it.qty_plan === 15, it);
  } else console.log('SKIP  нет свободной карточки WB для временной привязки');

  // 5б. Копирование и перенос плана (20.11.2026): копии — черновики, дубли пропускаются, перенос — только в пустой месяц.
  const P2 = '2099-02', P3 = '2099-03';
  await admin.query(`UPDATE tenant.sales_plan SET approved=1, drr_plan=0.1, margin_plan_pct=0.2, buyout_rate_plan=0.45 WHERE cabinet_id=$1 AND id=$2`, [CAB, rowId]);
  r = await api('plan', 'POST', { action: 'copy_month', period: PERIOD, target: P2 });
  check('скопировать месяц: 2 строки (WB+Ozon)', r.status === 200 && r.data.copied === 2 && r.data.skipped.length === 0, r);
  const cp = (await admin.query(`SELECT * FROM tenant.sales_plan WHERE cabinet_id=$1 AND period=$2 AND platform='WB' AND status='active'`, [CAB, P2])).rows;
  check('копия: те же поля, черновик', cp.length === 1 && Number(cp[0].article_id) === aid && Number(cp[0].qty_plan) === 15
    && Number(cp[0].drr_plan) === 0.1 && Number(cp[0].margin_plan_pct) === 0.2 && Number(cp[0].buyout_rate_plan) === 0.45 && Number(cp[0].approved) === 0, cp);
  const [m2] = (await admin.query(`SELECT 1 FROM tenant.sales_plan_months WHERE cabinet_id=$1 AND period=$2`, [CAB, P2])).rows;
  check('месяц назначения заведён в меню', !!m2);
  r = await api('plan', 'POST', { action: 'copy_month', period: PERIOD, target: P2 });
  check('повторная копия: всё пропущено, не дубли', r.status === 200 && r.data.copied === 0 && r.data.skipped.length === 2, r);
  r = await api('plan', 'POST', { action: 'copy_row', id: rowId, target: P2 });
  check('копия строки в месяц, где товар есть → пропуск', r.status === 200 && r.data.copied === 0 && r.data.skipped.length === 1, r);
  r = await api('plan', 'POST', { action: 'copy_row', id: rowId, target: P3 });
  check('копия строки в пустой месяц → 1', r.status === 200 && r.data.copied === 1, r);
  r = await api('plan', 'POST', { action: 'move_month', period: P2, target: P3 });
  check('перенос в непустой месяц → 400', r.status === 400, r);
  r = await api('plan', 'POST', { action: 'move_month', period: P2, target: P2 });
  check('перенос в тот же месяц → 400', r.status === 400, r);
  await admin.query(`DELETE FROM tenant.sales_plan WHERE cabinet_id=$1 AND period=$2`, [CAB, P3]);
  r = await api('plan', 'POST', { action: 'move_month', period: P2, target: P3 });
  const left = (await admin.query(`SELECT count(*)::int n FROM tenant.sales_plan WHERE cabinet_id=$1 AND period=$2 AND status='active'`, [CAB, P2])).rows[0].n;
  const [m2b] = (await admin.query(`SELECT 1 FROM tenant.sales_plan_months WHERE cabinet_id=$1 AND period=$2`, [CAB, P2])).rows;
  check('перенос месяца: 2 строки переехали, старый месяц убран', r.status === 200 && r.data.moved === 2 && left === 0 && !m2b, { r, left, m2b });

  // 6. Месяц появился в меню (страница), удаление месяца архивирует строки по модели.
  r = await api('plan', 'POST', { action: 'delete_month', period: PERIOD });
  check('удалить план месяца: строки по модели архивируются (2 площадки)', r.status === 200 && r.data.archived === 2, r);
} catch (e) {
  failed++;
  console.error('FAIL  исключение', e);
} finally {
  const d = await admin.query(`DELETE FROM tenant.sales_plan WHERE cabinet_id=$1 AND period LIKE '2099-%'`, [CAB]);
  await admin.query(`DELETE FROM tenant.sales_plan_months WHERE cabinet_id=$1 AND period LIKE '2099-%'`, [CAB]);
  if (tempLinkId) await admin.query(`DELETE FROM tenant.supplier_article_links WHERE cabinet_id=$1 AND id=$2`, [CAB, tempLinkId]);
  console.log(`уборка: строк плана 2099-* удалено ${d.rowCount}${tempLinkId ? ', временная привязка удалена' : ''}`);
  const after = await fingerprint();
  check(`остальные строки плана не тронуты (${after.n})`, before.n === after.n && before.h === after.h, { before, after });
  await supplierSweep(admin, CAB, supMark);
  await admin.end();
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
