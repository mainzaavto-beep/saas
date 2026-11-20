// scripts/smoke-novelty.mjs — смоук новинок и кругов образца (миграция 087).
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-novelty.mjs 1 [base]
// Пишет ТОЛЬКО своё и только в кабинет #1: модель `__smoke-novelty…`, её круги, временного менеджера (403 и маска
// комментариев). Позиции заказов и чужие партии плана сверяются до и после; в конце всё своё удаляется.
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');

const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук пишет в БД — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
const CODE = `__smoke-novelty-${Date.now()}`;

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
const plan = (c, body) => api(c, 'production-plan', 'POST', body);
const arts = (c, body) => api(c, 'supplier-articles', 'POST', body);

const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);
const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' }); // пароль — PGPASSFILE=/root/.pgpass-admin
await admin.connect();
const fingerprint = async () => (await admin.query(
  `SELECT (SELECT md5(COALESCE(string_agg(id||':'||coalesce(label,'')||':'||qty||':'||coalesce(prod_dt::text,'')||':'||coalesce(delivery_dt::text,'')||':'||coalesce(stage,''), '|' ORDER BY id), ''))
             FROM tenant.purchase_order_lines WHERE cabinet_id = $1) AS lines,
          (SELECT md5(COALESCE(string_agg(id||':'||label||':'||qty||':'||coalesce(deleted_at::text,''), '|' ORDER BY id), ''))
             FROM tenant.production_plan_items WHERE cabinet_id = $1) AS plan,
          (SELECT count(*)::int FROM tenant.article_sample_rounds r JOIN tenant.supplier_articles sa ON sa.cabinet_id = r.cabinet_id AND sa.id = r.article_id
            WHERE r.cabinet_id = $1 AND sa.code NOT LIKE '\\_\\_smoke-novelty%') AS foreign_rounds`, [CAB])).rows[0];

const before = await fingerprint();
let artId = null, mgrId = null;
try {
  const c = await arts(own, { action: 'create', code: CODE, name: 'смоук новинки', novelty: true });
  check('владелец: «+ Новинка» → 200', c.status === 200 && c.data.id > 0, c);
  artId = c.data.id;
  const key = `a:${artId}`;
  let g = await api(own, 'production-plan');
  let nov = g.data.novelties?.find((n) => n.key === key);
  check('GET: новинка с одним пустым кругом, метка «Разработка»', nov && nov.rounds.length === 1 && g.data.badges[key] === 'dev', nov);
  const r1 = nov.rounds[0].id;
  const second = await plan(own, { action: 'round_create', article_id: artId });
  check('второй круг до решения по первому → 400', second.status === 400, second);
  check('round_update: даты и комментарий', (await plan(own, { action: 'round_update', id: r1, sew_due: '2027-01-10', note: 'фабрика секрет' })).status === 200);
  check('битая дата → 400', (await plan(own, { action: 'round_update', id: r1, sew_due: '10.01.2027' })).status === 400);
  const rw = await plan(own, { action: 'round_decide', id: r1, decision: 'rework' });
  check('решение «Доработка» → открыт круг 2', rw.status === 200 && rw.data.next > 0, rw);
  check('решение по НЕ последнему кругу → 400', (await plan(own, { action: 'round_decide', id: r1, decision: 'minor' })).status === 400);
  check('удалить НЕ последний круг → 400', (await plan(own, { action: 'round_delete', id: r1 })).status === 400);
  g = await api(own, 'production-plan');
  nov = g.data.novelties.find((n) => n.key === key);
  check('GET: 2 круга, у первого комментарий и расчётные даты в БД не пишутся',
    nov.rounds.length === 2 && nov.rounds[0].note === 'фабрика секрет' && nov.rounds[0].arrive_due === null && nov.stage.state === 'sewing', nov);

  // временный менеджер: видит этапы, но без комментариев, писать не может
  const [m] = (await admin.query(`INSERT INTO auth.users (email, password_hash, name, email_verified_at)
    VALUES ($1, 'x', '__smoke manager', now()) RETURNING user_id`, [`__smoke_novelty_${Date.now()}@sysell`])).rows;
  mgrId = m.user_id;
  await admin.query(`INSERT INTO auth.memberships (user_id, cabinet_id, role) VALUES ($1, $2, 'manager')`, [mgrId, CAB]);
  const mgr = await cookieFor(mgrId);
  const gm = await api(mgr, 'production-plan');
  const nm = gm.data.novelties?.find((n) => n.key === key);
  check('менеджер: видит круги без комментариев', nm && nm.rounds.length === 2 && nm.rounds.every((r) => !('note' in r)), nm);
  check('менеджер: round_create → 403', (await plan(mgr, { action: 'round_create', article_id: artId })).status === 403);
  check('менеджер: round_decide → 403', (await plan(mgr, { action: 'round_decide', id: rw.data.next, decision: 'ok' })).status === 403);
  check('менеджер: dev_clear → 403', (await arts(mgr, { action: 'dev_clear', id: artId })).status === 403);
  check('менеджер: «+ Новинка» → 403', (await arts(mgr, { action: 'create', code: `${CODE}-m`, novelty: true })).status === 403);

  check('«Мелкие правки → заказ» по кругу 2', (await plan(own, { action: 'round_decide', id: rw.data.next, decision: 'minor' })).status === 200);
  g = await api(own, 'production-plan');
  check('метка → «Первый заказ», стадия done', g.data.badges[key] === 'first_order' && g.data.novelties.find((n) => n.key === key).stage.state === 'done');
  const sa = await api(own, 'supplier-articles');
  check('справочник: та же метка', sa.data.items?.find((a) => a.id === artId)?.badge === 'first_order');
  check('новый круг после окончания → 400', (await plan(own, { action: 'round_create', article_id: artId })).status === 400);
  check('dev_clear → новинка пропала из плана', (await arts(own, { action: 'dev_clear', id: artId })).status === 200
    && !(await api(own, 'production-plan')).data.novelties.some((n) => n.key === key));

  const after = await fingerprint();
  check('позиции заказов, партии плана и чужие круги не тронуты', JSON.stringify(before) === JSON.stringify(after), { before, after });
} finally {
  if (artId) {
    await admin.query(`DELETE FROM tenant.article_sample_rounds WHERE cabinet_id = $1 AND article_id = $2`, [CAB, artId]);
    await admin.query(`DELETE FROM tenant.supplier_articles WHERE cabinet_id = $1 AND code LIKE '\\_\\_smoke-novelty%'`, [CAB]);
    console.log(`уборка: модель ${artId} и её круги удалены`);
  }
  if (mgrId) {
    await admin.query(`DELETE FROM auth.memberships WHERE user_id=$1`, [mgrId]);
    await admin.query(`DELETE FROM auth.users WHERE user_id=$1`, [mgrId]);
    console.log(`уборка: временный менеджер ${mgrId} удалён`);
  }
  await admin.end();
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
