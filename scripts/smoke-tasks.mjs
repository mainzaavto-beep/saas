#!/usr/bin/env node
// scripts/smoke-tasks.mjs — смоук «Команда → Задачи» (миграция 077). Только кабинет #1, по живому HTTP.
// Доска из шаблона «Закупка» → колонки → задача → правка (исполнитель/срок/метки) → перенос → чек-лист → чат →
// системные строки → ошибки ввода 400 → viewer (если есть) 403 на запись. Свою доску удаляет за собой.
// Запуск: node scripts/smoke-tasks.mjs [cabinetId=1] [baseUrl]
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query, withTenant, tenantQuery } = await import('../lib/db.js');
const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук пишет в БД — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
const NAME = '__smoke tasks';
let failed = 0;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 400)}`); if (!cond) failed++; };

async function cookieFor(userId) {
  const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [userId]);
  const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version, active_cabinet_id: null, touched_at: Date.now() },
    { password: process.env.SAAS_SESSION_SECRET, ttl: 7 * 86400 });
  return `saas_session=${encodeURIComponent(seal)}`;
}
const call = async (cookie, method, body, qs = '') => {
  const r = await fetch(`${BASE}/api/cabinets/${CAB}/tasks${qs}`, {
    method, headers: { cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const cleanup = () => withTenant(CAB, () => tenantQuery(`DELETE FROM tenant.task_boards WHERE name = $1`, [NAME]));

const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);
const me = Number(owner_user_id);
try {
  await cleanup();
  const g0 = await call(own, 'GET');
  check('GET 200, role owner, me из сессии', g0.status === 200 && g0.data.role === 'owner' && g0.data.me === me, g0);

  const b = await call(own, 'POST', { action: 'board_create', name: NAME, color: '#9B6BD6', template: 'purchase' });
  check('доска создана', b.status === 200 && b.data.id > 0, b);
  const bid = b.data.id;
  let g = await call(own, 'GET', null, `?board=${bid}`);
  check('колонки из шаблона «Закупка» (5, последняя — готово)',
    g.data.columns?.length === 5 && g.data.columns.at(-1).isDone && !g.data.columns[0].isDone, g.data.columns);
  const [c1, c2] = g.data.columns;

  const t = await call(own, 'POST', { action: 'task_create', board_id: bid, title: 'Смоук: заказать образцы' });
  check('задача создана в первой колонке', t.status === 200, t);
  const tid = t.data.id;
  const t2 = await call(own, 'POST', { action: 'task_create', board_id: bid, column_id: c2.id, title: 'Смоук: вторая' });

  const u = await call(own, 'POST', { action: 'task_update', id: tid, assignee_id: me, due_date: '2026-12-01', labels: ['Фабрика', 'фабрика', 'WB'] });
  check('правка задачи 200', u.status === 200, u);
  const mv = await call(own, 'POST', { action: 'task_move', id: tid, column_id: c2.id, before_id: t2.data.id });
  check('перенос 200', mv.status === 200, mv);
  g = await call(own, 'GET', null, `?board=${bid}`);
  const inC2 = g.data.tasks.filter((x) => x.columnId === c2.id).map((x) => x.id);
  check('перенос: встала перед второй', JSON.stringify(inC2) === JSON.stringify([tid, t2.data.id]), inC2);
  const card = g.data.tasks.find((x) => x.id === tid);
  check('карточка: исполнитель, срок, метки без дублей', card.assigneeId === me && card.dueDate === '2026-12-01'
    && JSON.stringify(card.labels) === '["Фабрика","WB"]', card);
  check('доска в списке, открытых 2', g.data.boards.find((x) => x.id === bid)?.openCount === 2, g.data.boards);

  await call(own, 'POST', { action: 'check_add', task_id: tid, text: 'Получить счёт' });
  await call(own, 'POST', { action: 'message_add', task_id: tid, body: 'Смоук: привет' });
  const d = await call(own, 'GET', null, `?task=${tid}`);
  const sys = d.data.messages?.filter((m) => m.kind === 'sys').map((m) => m.body) || [];
  check('задача: чек-лист 1, сообщение 1', d.data.checklist?.length === 1 && d.data.messages.filter((m) => m.kind === 'msg').length === 1, d.data);
  check('системные строки: исполнитель, срок, перенос', sys.some((s) => s.startsWith('исполнитель')) && sys.includes('срок: 01.12.2026')
    && sys.includes(`перенесена в «${c2.name}»`), sys);
  check('сообщение — от владельца', d.data.messages.find((m) => m.kind === 'msg')?.userId === me, d.data.messages);
  const ck = d.data.checklist[0];
  check('чек-лист: отметка', (await call(own, 'POST', { action: 'check_toggle', id: ck.id, done: true })).status === 200);
  g = await call(own, 'GET', null, `?board=${bid}`);
  const c3 = g.data.tasks.find((x) => x.id === tid);
  check('карточка: ☑ 1/1, 💬 1', c3.checkDone === 1 && c3.checkTotal === 1 && c3.msgCount === 1, c3);

  check('400: пустое название', (await call(own, 'POST', { action: 'task_create', board_id: bid, title: '  ' })).status === 400);
  check('400: срок не дата', (await call(own, 'POST', { action: 'task_update', id: tid, due_date: '01.12.2026' })).status === 400);
  check('400: чужой исполнитель', (await call(own, 'POST', { action: 'task_update', id: tid, assignee_id: 999999999 })).status === 400);
  check('400: удалить колонку с задачами', (await call(own, 'POST', { action: 'column_delete', id: c2.id })).status === 400);
  check('удалить пустую колонку', (await call(own, 'POST', { action: 'column_delete', id: c1.id })).status === 200);
  check('400: неизвестное действие', (await call(own, 'POST', { action: 'nope' })).status === 400);

  // Календарь («Команда → Календарь»): задачи со сроком всех досок на сетке месяца.
  let cal = await call(own, 'GET', null, '?calendar=2026-12');
  const ct = cal.data.tasks?.find((x) => x.id === tid);
  check('календарь: 200, месяц из ссылки', cal.status === 200 && cal.data.month === '2026-12', cal.data?.month);
  check('календарь: задача со сроком — на своей дате', ct && ct.dueDate === '2026-12-01' && ct.assigneeId === me && ct.boardId === bid
    && ct.columnId === c2.id && typeof ct.isDone === 'boolean', ct);
  check('календарь: задачи без срока нет', !cal.data.tasks.some((x) => x.id === t2.data.id));
  check('календарь: колонки доски', cal.data.columns?.[bid]?.some((c) => c.id === c2.id), cal.data.columns?.[bid]);
  const colors = (cal.data.members || []).map((m) => m.color);
  check('календарь: у каждого участника свой цвет', colors.length > 0 && colors.every((c) => /^#[0-9A-F]{6}$/i.test(c))
    && new Set(colors).size === Math.min(colors.length, 10), colors);
  check('календарь: «без срока» считается по людям', cal.data.open?.some((o) => o.noDue > 0), cal.data.open);
  check('календарь: перенос срока 200', (await call(own, 'POST', { action: 'task_update', id: tid, due_date: '2027-01-15' })).status === 200);
  cal = await call(own, 'GET', null, '?calendar=2026-12');
  check('календарь: ушла из декабря', !cal.data.tasks.some((x) => x.id === tid));
  cal = await call(own, 'GET', null, '?calendar=2027-01');
  check('календарь: появилась в январе', cal.data.tasks.find((x) => x.id === tid)?.dueDate === '2027-01-15');
  cal = await call(own, 'GET', null, '?calendar=2026-13');
  check('календарь: битый месяц → текущий', cal.status === 200 && cal.data.month === cal.data.today.slice(0, 7), cal.data?.month);

  const viewers = await query(`SELECT user_id FROM auth.memberships WHERE cabinet_id = $1 AND role = 'viewer' LIMIT 1`, [CAB]);
  if (viewers[0]) {
    const vc = await cookieFor(viewers[0].user_id);
    check('viewer: GET 200', (await call(vc, 'GET', null, `?board=${bid}`)).status === 200);
    check('viewer: POST 403', (await call(vc, 'POST', { action: 'message_add', task_id: tid, body: 'x' })).status === 403);
  } else console.log('SKIP  viewer — в кабинете нет наблюдателя');

  check('доска в архив', (await call(own, 'POST', { action: 'board_archive', id: bid })).status === 200);
  g = await call(own, 'GET');
  check('архивной доски нет в списке', !g.data.boards.some((x) => x.id === bid), g.data.boards);
  cal = await call(own, 'GET', null, '?calendar=2027-01');
  check('календарь: задач архивной доски нет', !cal.data.tasks.some((x) => x.id === tid));
} finally {
  await cleanup();
}
process.exit(failed ? 1 : 0);
