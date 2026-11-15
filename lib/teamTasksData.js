// lib/teamTasksData.js — «Команда → Задачи»: чтение/запись tenant.task_* (миграция 077).
// Все вызовы — внутри withTenant (RLS по cabinet_id), строго последовательно (один PG-клиент).
// Правила ввода — lib/teamTasks.js; здесь только SQL.
import { tenantQuery } from "@/lib/db.js";
import { BOARD_TEMPLATES, TaskInputError, reorder, changeNotes, memberName, memberColors } from "@/lib/teamTasks.js";

const CAB = "current_setting('app.cabinet_id')::bigint";
const num = (v) => (v == null ? null : Number(v));
const iso = (d) => (d == null ? null : typeof d === "string" ? d.slice(0, 10) : d.toLocaleDateString("sv-SE"));
const notFound = (what) => { throw new TaskInputError(`${what} не найдена`); };

export async function loadMembers(cabinetId) {
  const rows = await tenantQuery(
    `SELECT u.user_id, u.email, u.name, u.first_name, u.last_name, m.role
     FROM auth.memberships m JOIN auth.users u ON u.user_id = m.user_id
     WHERE m.cabinet_id = $1
     ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, u.user_id`, [cabinetId]);
  const colors = memberColors(rows.map((u) => ({ id: u.user_id })));
  return rows.map((u) => ({ id: Number(u.user_id), name: memberName(u), role: u.role, color: colors[Number(u.user_id)] }));
}

// Календарь задач: задачи со сроком в [from, to] по всем неархивным доскам + колонки этих досок
// (панель задачи и кружок «готово» работают без дозагрузки) + сколько открытых задач осталось без срока
// и сколько просрочено всего — по исполнителям (0 = без исполнителя), чтобы итоги слушались фильтра.
export async function loadCalendar(from, to, today) {
  const LIVE = `FROM tenant.tasks t
     JOIN tenant.task_boards b ON b.cabinet_id = t.cabinet_id AND b.id = t.board_id AND b.archived_at IS NULL
     JOIN tenant.task_columns c ON c.cabinet_id = t.cabinet_id AND c.id = t.column_id`;
  const tasks = await tenantQuery(
    `SELECT t.id, t.board_id, t.column_id, t.title, t.assignee_id, t.due_date, t.labels, c.is_done
     ${LIVE} WHERE t.due_date BETWEEN $1::date AND $2::date
     ORDER BY t.due_date, c.is_done, t.id`, [from, to]);
  const cols = await tenantQuery(
    `SELECT c.id, c.board_id, c.name, c.color, c.is_done
     FROM tenant.task_columns c
     JOIN tenant.task_boards b ON b.cabinet_id = c.cabinet_id AND b.id = c.board_id AND b.archived_at IS NULL
     ORDER BY c.board_id, c.position, c.id`);
  const open = await tenantQuery(
    `SELECT COALESCE(t.assignee_id, 0) AS who,
            count(*) FILTER (WHERE t.due_date IS NULL) AS no_due,
            count(*) FILTER (WHERE t.due_date < $1::date) AS late
     ${LIVE} WHERE NOT c.is_done GROUP BY 1`, [today]);
  const columns = {};
  for (const c of cols) (columns[num(c.board_id)] ||= []).push({ id: num(c.id), name: c.name, color: c.color, isDone: c.is_done });
  return {
    tasks: tasks.map((t) => ({
      id: num(t.id), boardId: num(t.board_id), columnId: num(t.column_id), title: t.title,
      assigneeId: num(t.assignee_id), dueDate: iso(t.due_date), labels: t.labels || [], isDone: t.is_done,
    })),
    columns,
    open: open.map((r) => ({ who: num(r.who), noDue: num(r.no_due), late: num(r.late) })),
  };
}

export async function loadBoards() {
  const rows = await tenantQuery(
    `SELECT b.id, b.name, b.color, b.position,
            (SELECT count(*) FROM tenant.tasks t JOIN tenant.task_columns c
               ON c.cabinet_id = t.cabinet_id AND c.id = t.column_id
             WHERE t.board_id = b.id AND NOT c.is_done) AS open_count
     FROM tenant.task_boards b WHERE b.archived_at IS NULL ORDER BY b.position, b.id`);
  return rows.map((r) => ({ id: num(r.id), name: r.name, color: r.color, openCount: num(r.open_count) }));
}

export async function loadBoard(boardId) {
  const cols = await tenantQuery(
    `SELECT id, name, color, position, is_done FROM tenant.task_columns WHERE board_id = $1 ORDER BY position, id`, [boardId]);
  const tasks = await tenantQuery(
    `SELECT t.id, t.column_id, t.title, t.assignee_id, t.due_date, t.labels, t.position, t.description IS NOT NULL AS has_desc,
            (SELECT count(*) FROM tenant.task_messages m WHERE m.task_id = t.id AND m.kind = 'msg') AS msg_count,
            (SELECT count(*) FROM tenant.task_checklist k WHERE k.task_id = t.id) AS check_total,
            (SELECT count(*) FROM tenant.task_checklist k WHERE k.task_id = t.id AND k.done) AS check_done
     FROM tenant.tasks t WHERE t.board_id = $1 ORDER BY t.position, t.id`, [boardId]);
  return {
    columns: cols.map((c) => ({ id: num(c.id), name: c.name, color: c.color, isDone: c.is_done })),
    tasks: tasks.map((t) => ({
      id: num(t.id), columnId: num(t.column_id), title: t.title, assigneeId: num(t.assignee_id),
      dueDate: iso(t.due_date), labels: t.labels || [], hasDescription: t.has_desc,
      msgCount: num(t.msg_count), checkTotal: num(t.check_total), checkDone: num(t.check_done),
    })),
  };
}

export async function loadTask(taskId) {
  const [t] = await tenantQuery(
    `SELECT t.id, t.board_id, t.column_id, t.title, t.description, t.assignee_id, t.due_date, t.labels,
            t.created_by, to_char(t.created_at AT TIME ZONE 'Europe/Moscow', 'DD.MM.YYYY') AS created_at, b.name AS board_name, c.name AS column_name, c.is_done
     FROM tenant.tasks t
     JOIN tenant.task_boards b ON b.cabinet_id = t.cabinet_id AND b.id = t.board_id
     JOIN tenant.task_columns c ON c.cabinet_id = t.cabinet_id AND c.id = t.column_id
     WHERE t.id = $1`, [taskId]);
  if (!t) notFound("Задача");
  const checklist = await tenantQuery(
    `SELECT id, text, done FROM tenant.task_checklist WHERE task_id = $1 ORDER BY position, id`, [taskId]);
  const messages = await tenantQuery(
    `SELECT id, user_id, kind, body, to_char(created_at AT TIME ZONE 'Europe/Moscow', 'DD.MM HH24:MI') AS created_at FROM tenant.task_messages WHERE task_id = $1 ORDER BY id`, [taskId]);
  return {
    task: {
      id: num(t.id), boardId: num(t.board_id), columnId: num(t.column_id), title: t.title, description: t.description,
      assigneeId: num(t.assignee_id), dueDate: iso(t.due_date), labels: t.labels || [], createdBy: num(t.created_by),
      createdAt: t.created_at, boardName: t.board_name, columnName: t.column_name, isDone: t.is_done,
    },
    checklist: checklist.map((k) => ({ id: num(k.id), text: k.text, done: k.done })),
    messages: messages.map((m) => ({ id: num(m.id), userId: num(m.user_id), kind: m.kind, body: m.body, at: m.created_at })),
  };
}

// ── Доски ───────────────────────────────────────────────────────────────
export async function createBoard({ name, color, template }, userId) {
  const [b] = await tenantQuery(
    `INSERT INTO tenant.task_boards (cabinet_id, name, color, position, created_by)
     VALUES (${CAB}, $1, $2, (SELECT COALESCE(max(position), 0) + 1 FROM tenant.task_boards), $3) RETURNING id`,
    [name, color, userId]);
  let pos = 0;
  for (const [cname, ccolor, done] of BOARD_TEMPLATES[template].columns)
    await tenantQuery(
      `INSERT INTO tenant.task_columns (cabinet_id, board_id, name, color, position, is_done)
       VALUES (${CAB}, $1, $2, $3, $4, $5)`, [b.id, cname, ccolor, ++pos, !!done]);
  return num(b.id);
}

async function boardExists(id) {
  const [b] = await tenantQuery(`SELECT id FROM tenant.task_boards WHERE id = $1 AND archived_at IS NULL`, [id]);
  if (!b) notFound("Доска");
}

export async function updateBoard(id, { name, color }) {
  await boardExists(id);
  await tenantQuery(`UPDATE tenant.task_boards SET name = $2, color = $3 WHERE id = $1`, [id, name, color]);
}

// Доска с задачами не удаляется — уходит в архив (задачи и чат сохраняются в БД).
export async function archiveBoard(id) {
  await boardExists(id);
  await tenantQuery(`UPDATE tenant.task_boards SET archived_at = now() WHERE id = $1`, [id]);
}

// ── Колонки ─────────────────────────────────────────────────────────────
async function columnRow(id) {
  const [c] = await tenantQuery(`SELECT id, board_id, name, is_done FROM tenant.task_columns WHERE id = $1`, [id]);
  if (!c) notFound("Колонка");
  return c;
}

export async function addColumn(boardId, { name, color, is_done }) {
  await boardExists(boardId);
  const [c] = await tenantQuery(
    `INSERT INTO tenant.task_columns (cabinet_id, board_id, name, color, position, is_done)
     VALUES (${CAB}, $1, $2, $3, (SELECT COALESCE(max(position), 0) + 1 FROM tenant.task_columns WHERE board_id = $1), $4)
     RETURNING id`, [boardId, name, color, is_done]);
  return num(c.id);
}

export async function updateColumn(id, { name, color, is_done }) {
  await columnRow(id);
  await tenantQuery(`UPDATE tenant.task_columns SET name = $2, color = $3, is_done = $4 WHERE id = $1`, [id, name, color, is_done]);
}

export async function deleteColumn(id) {
  const c = await columnRow(id);
  const [{ n }] = await tenantQuery(`SELECT count(*) AS n FROM tenant.tasks WHERE column_id = $1`, [id]);
  if (Number(n) > 0) throw new TaskInputError("В колонке есть задачи: перенесите их или удалите");
  const [{ k }] = await tenantQuery(`SELECT count(*) AS k FROM tenant.task_columns WHERE board_id = $1`, [c.board_id]);
  if (Number(k) <= 1) throw new TaskInputError("На доске должна остаться хотя бы одна колонка");
  await tenantQuery(`DELETE FROM tenant.task_columns WHERE id = $1`, [id]);
}

// dir = -1 (левее) | 1 (правее).
export async function moveColumn(id, dir) {
  const c = await columnRow(id);
  const ids = (await tenantQuery(`SELECT id FROM tenant.task_columns WHERE board_id = $1 ORDER BY position, id`, [c.board_id]))
    .map((r) => num(r.id));
  const i = ids.indexOf(num(id)), j = i + (dir < 0 ? -1 : 1);
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  for (let p = 0; p < ids.length; p++) await tenantQuery(`UPDATE tenant.task_columns SET position = $2 WHERE id = $1`, [ids[p], p + 1]);
}

// ── Задачи ──────────────────────────────────────────────────────────────
async function sys(taskId, userId, body) {
  await tenantQuery(
    `INSERT INTO tenant.task_messages (cabinet_id, task_id, user_id, kind, body) VALUES (${CAB}, $1, $2, 'sys', $3)`,
    [taskId, userId, body]);
}

function checkAssignee(patch, members) {
  if (patch.assignee_id != null && !members.some((m) => m.id === patch.assignee_id))
    throw new TaskInputError("Исполнитель не состоит в кабинете");
}

export async function createTask(boardId, columnId, patch, userId, members) {
  await boardExists(boardId);
  checkAssignee(patch, members);
  let col = columnId;
  if (col == null) {
    const [first] = await tenantQuery(`SELECT id FROM tenant.task_columns WHERE board_id = $1 ORDER BY position, id LIMIT 1`, [boardId]);
    if (!first) notFound("Колонка");
    col = num(first.id);
  } else {
    const c = await columnRow(col);
    if (num(c.board_id) !== num(boardId)) throw new TaskInputError("Колонка с другой доски");
  }
  const [t] = await tenantQuery(
    `INSERT INTO tenant.tasks (cabinet_id, board_id, column_id, title, description, assignee_id, due_date, labels, position, created_by)
     VALUES (${CAB}, $1, $2, $3, $4, $5, $6, $7,
             (SELECT COALESCE(max(position), 0) + 1 FROM tenant.tasks WHERE column_id = $2), $8) RETURNING id`,
    [boardId, col, patch.title, patch.description ?? null, patch.assignee_id ?? null, patch.due_date ?? null, patch.labels ?? [], userId]);
  return num(t.id);
}

async function taskRow(id) {
  const [t] = await tenantQuery(
    `SELECT id, board_id, column_id, title, assignee_id, due_date FROM tenant.tasks WHERE id = $1 FOR UPDATE`, [id]);
  if (!t) notFound("Задача");
  return { ...t, assignee_id: num(t.assignee_id), due_date: iso(t.due_date) };
}

const COLS = ["title", "description", "assignee_id", "due_date", "labels"];

export async function updateTask(id, patch, userId, members) {
  const before = await taskRow(id);
  checkAssignee(patch, members);
  const keys = COLS.filter((k) => k in patch);
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(", ");
  await tenantQuery(`UPDATE tenant.tasks SET ${sets}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => patch[k])]);
  const names = Object.fromEntries(members.map((m) => [m.id, m.name]));
  for (const note of changeNotes(before, patch, names)) await sys(id, userId, note);
}

export async function moveTask(id, columnId, beforeId, userId) {
  const t = await taskRow(id);
  const c = await columnRow(columnId);
  if (num(c.board_id) !== num(t.board_id)) throw new TaskInputError("Колонка с другой доски");
  const ids = (await tenantQuery(`SELECT id FROM tenant.tasks WHERE column_id = $1 ORDER BY position, id`, [columnId]))
    .map((r) => num(r.id));
  const order = reorder(ids, num(id), beforeId == null ? null : Number(beforeId));
  if (num(t.column_id) !== num(columnId))
    await tenantQuery(`UPDATE tenant.tasks SET column_id = $2, updated_at = now() WHERE id = $1`, [id, columnId]);
  for (let p = 0; p < order.length; p++) await tenantQuery(`UPDATE tenant.tasks SET position = $2 WHERE id = $1`, [order[p], p + 1]);
  if (num(t.column_id) !== num(columnId)) await sys(id, userId, `перенесена в «${c.name}»`);
}

export async function deleteTask(id) {
  await taskRow(id);
  await tenantQuery(`DELETE FROM tenant.tasks WHERE id = $1`, [id]);
}

// ── Чек-лист и чат ──────────────────────────────────────────────────────
export async function addChecklist(taskId, text) {
  await taskRow(taskId);
  await tenantQuery(
    `INSERT INTO tenant.task_checklist (cabinet_id, task_id, text, position)
     VALUES (${CAB}, $1, $2, (SELECT COALESCE(max(position), 0) + 1 FROM tenant.task_checklist WHERE task_id = $1))`, [taskId, text]);
}

export async function toggleChecklist(id, done) {
  const r = await tenantQuery(`UPDATE tenant.task_checklist SET done = $2 WHERE id = $1 RETURNING id`, [id, !!done]);
  if (!r.length) notFound("Пункт");
}

export async function deleteChecklist(id) {
  await tenantQuery(`DELETE FROM tenant.task_checklist WHERE id = $1`, [id]);
}

export async function addMessage(taskId, userId, body) {
  await taskRow(taskId);
  await tenantQuery(
    `INSERT INTO tenant.task_messages (cabinet_id, task_id, user_id, kind, body) VALUES (${CAB}, $1, $2, 'msg', $3)`,
    [taskId, userId, body]);
}
