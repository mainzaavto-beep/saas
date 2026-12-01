// scripts/smoke-files.mjs — смоук «Обмена файлами» (/files, /api/files).
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-files.mjs [base]
// Загружает и удаляет СВОЙ файл `__smoke-files-<ts>.txt`; временный пользователь не из SAAS_OPS_USER_IDS — для 403.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { sealData } from 'iron-session';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');
const { exchangeDir, isOpsUser } = await import('../lib/fileExchange.js');
const BASE = process.argv[2] || 'http://127.0.0.1:3200';
let failed = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 300)}`);
  if (!cond) failed++;
};
async function cookieFor(userId) {
  const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [userId]);
  const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version, active_cabinet_id: null, touched_at: Date.now() },
    { password: process.env.SAAS_SESSION_SECRET, ttl: 3600 });
  return `saas_session=${encodeURIComponent(seal)}`;
}
const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = 1');
if (!isOpsUser(owner_user_id)) { console.error('владелец кабинета #1 не в SAAS_OPS_USER_IDS'); process.exit(2); }
const own = await cookieFor(owner_user_id);
const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' });
await admin.connect();
const NAME = `__smoke-files-${Date.now()}.txt`;
let tmpUser = null;
try {
  const up = async (cookie, name, body) => {
    const fd = new FormData();
    fd.append('file', new Blob([body]), name);
    const r = await fetch(`${BASE}/api/files`, { method: 'POST', headers: { cookie }, body: fd });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  const u = await up(own, `../${NAME}`, 'привет');
  check('загрузка → 200, имя без пути', u.status === 200 && u.data.saved?.[0] === NAME, u);
  check('файл лежит в папке обмена', existsSync(join(exchangeDir(), NAME)));
  const u2 = await up(own, NAME, 'второй');
  check('то же имя → сохранено с номером', u2.status === 200 && u2.data.saved?.[0] === NAME.replace('.txt', ' (2).txt'), u2);
  const l = await fetch(`${BASE}/api/files`, { headers: { cookie: own } }).then((r) => r.json());
  check('в списке оба файла', [NAME, NAME.replace('.txt', ' (2).txt')].every((n) => l.files?.some((f) => f.name === n)), l);
  const d = await fetch(`${BASE}/api/files?name=${encodeURIComponent(NAME)}`, { headers: { cookie: own } });
  check('скачивание → тот же текст, attachment', d.status === 200 && (await d.text()) === 'привет'
    && /^attachment/.test(d.headers.get('content-disposition') || ''), d.status);
  for (const bad of ['../.env.local', '.env.local', '/etc/passwd', `../exchange/${NAME}`, '']) {
    const r = await fetch(`${BASE}/api/files?name=${encodeURIComponent(bad)}`, { headers: { cookie: own } });
    check(`чужой путь «${bad}» → 404`, r.status === 404, r.status);
  }
  const [t] = (await admin.query(`INSERT INTO auth.users (email, password_hash, name, email_verified_at)
    VALUES ($1, 'x', '__smoke files', now()) RETURNING user_id`, [`__smoke_files_${Date.now()}@sysell`])).rows;
  tmpUser = t.user_id;
  const stranger = await cookieFor(tmpUser);
  check('не владелец сервиса: список → 403', (await fetch(`${BASE}/api/files`, { headers: { cookie: stranger } })).status === 403);
  check('не владелец сервиса: скачать → 403', (await fetch(`${BASE}/api/files?name=${encodeURIComponent(NAME)}`, { headers: { cookie: stranger } })).status === 403);
  check('не владелец сервиса: загрузить → 403', (await up(stranger, 'x.txt', 'x')).status === 403);
  const page = async (cookie) => (await fetch(`${BASE}/cabinets/1/marking`, { headers: { cookie }, redirect: 'manual' })).text();
  check('в шапке кабинета у владельца сервиса есть ссылка 📁 на /files', /href="\/files"/.test(await page(own)));
  await admin.query(`INSERT INTO auth.memberships (user_id, cabinet_id, role) VALUES ($1, 1, 'manager')`, [tmpUser]);
  check('у менеджера кабинета ссылки на /files нет', !/href="\/files"/.test(await page(stranger)));
  await admin.query('DELETE FROM auth.memberships WHERE user_id = $1', [tmpUser]);
  check('без входа → 401', (await fetch(`${BASE}/api/files`)).status === 401);
  for (const n of [NAME, NAME.replace('.txt', ' (2).txt')]) {
    const r = await fetch(`${BASE}/api/files?name=${encodeURIComponent(n)}`, { method: 'DELETE', headers: { cookie: own } });
    check(`удаление ${n} → 200`, r.status === 200 && !existsSync(join(exchangeDir(), n)));
  }
} catch (e) {
  console.error(e); failed++;
} finally {
  if (tmpUser) {
    await admin.query('DELETE FROM auth.memberships WHERE user_id = $1', [tmpUser]);
    await admin.query('DELETE FROM auth.users WHERE user_id = $1', [tmpUser]);
  }
  await admin.end();
}
console.log(failed ? `\nFAILED: ${failed}` : '\nALL PASS');
process.exit(failed ? 1 : 0);
