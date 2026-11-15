// lib/teamTasks.js — «Команда → Задачи» (12.11.2026): чистые правила досок/колонок/задач, без БД.
// Данные — lib/teamTasksData.js, API — app/api/cabinets/[id]/tasks, UI — app/cabinets/[id]/tasks.
// Тесты — lib/__tests__/teamTasks.test.mjs.

export const BOARD_COLORS = ["#5B7BE0", "#D07B62", "#4CC38A", "#9B6BD6", "#D9A44A", "#E5636A", "#3BA7B8", "#9A9CA3"];

// Шаблоны колонок новой доски. is_done — колонка «готово»: срок задач в ней не горит.
export const BOARD_TEMPLATES = {
  basic: {
    name: "Простая", hint: "Нужно сделать → В работе → На проверке → Готово",
    columns: [["Нужно сделать", "#9A9CA3"], ["В работе", "#5B7BE0"], ["На проверке", "#D9A44A"], ["Готово", "#4CC38A", true]],
  },
  purchase: {
    name: "Закупка", hint: "Идея → Заказано → Оплачено → В пути → Принято на ФФ",
    columns: [["Идея", "#9A9CA3"], ["Заказано", "#5B7BE0"], ["Оплачено", "#9B6BD6"], ["В пути", "#D9A44A"], ["Принято на ФФ", "#4CC38A", true]],
  },
  content: {
    name: "Контент", hint: "Бриф → Съёмка → Дизайн → Залито на МП",
    columns: [["Бриф", "#9A9CA3"], ["Съёмка", "#9B6BD6"], ["Дизайн", "#5B7BE0"], ["Залито на МП", "#4CC38A", true]],
  },
  empty: { name: "Пустая", hint: "Одна колонка, остальные добавите сами", columns: [["Задачи", "#9A9CA3"]] },
};

export const LIMITS = { name: 80, title: 300, description: 10000, message: 5000, label: 30, labels: 10, checklist: 300 };

const HEX = /^#[0-9A-Fa-f]{6}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class TaskInputError extends Error {}
const fail = (m) => { throw new TaskInputError(m); };

function text(v, max, what, { required = true } = {}) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) { if (required) fail(`Укажите ${what}`); return null; }
  if (s.length > max) fail(`${what[0].toUpperCase() + what.slice(1)}: не длиннее ${max} символов`);
  return s;
}

export const color = (v, fallback = BOARD_COLORS[0]) => (typeof v === "string" && HEX.test(v) ? v : fallback);

export function boardInput(b) {
  const tpl = BOARD_TEMPLATES[b?.template] ? b.template : "basic";
  return { name: text(b?.name, LIMITS.name, "название доски"), color: color(b?.color), template: tpl };
}

export function columnInput(b) {
  return { name: text(b?.name, LIMITS.name, "название колонки"), color: color(b?.color, "#9A9CA3"), is_done: b?.is_done === true };
}

export function labelsInput(v) {
  if (v == null) return [];
  if (!Array.isArray(v)) fail("Метки — списком");
  const out = [];
  for (const x of v) {
    const s = typeof x === "string" ? x.trim() : "";
    if (!s) continue;
    if (s.length > LIMITS.label) fail(`Метка: не длиннее ${LIMITS.label} символов`);
    if (!out.some((y) => y.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  if (out.length > LIMITS.labels) fail(`Не больше ${LIMITS.labels} меток`);
  return out;
}

export function dueInput(v) {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !DATE.test(v) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) fail("Срок — дата ГГГГ-ММ-ДД");
  return v;
}

// Правка задачи: в результат попадают только переданные поля (частичное обновление).
export function taskPatch(b, { creating = false } = {}) {
  const p = {};
  if (creating || "title" in b) p.title = text(b.title, LIMITS.title, "название задачи");
  if ("description" in b) p.description = text(b.description, LIMITS.description, "описание", { required: false });
  if ("assignee_id" in b) {
    const n = b.assignee_id == null || b.assignee_id === "" ? null : Number(b.assignee_id);
    if (n !== null && !(Number.isInteger(n) && n > 0)) fail("Неверный исполнитель");
    p.assignee_id = n;
  }
  if ("due_date" in b) p.due_date = dueInput(b.due_date);
  if ("labels" in b) p.labels = labelsInput(b.labels);
  return p;
}

export const messageInput = (v) => text(v, LIMITS.message, "текст сообщения");
export const checklistInput = (v) => text(v, LIMITS.checklist, "пункт чек-листа");

// Состояние срока: done | late | today | tomorrow | later | none. today — 'YYYY-MM-DD' по МСК.
export function dueState(due, today, done) {
  if (!due) return "none";
  if (done) return "done";
  const d = Math.round((Date.parse(due + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 864e5);
  return d < 0 ? "late" : d === 0 ? "today" : d === 1 ? "tomorrow" : "later";
}

// Новый порядок id в колонке: moving встаёт перед beforeId (или в конец, если beforeId нет в списке).
export function reorder(ids, moving, beforeId) {
  const rest = ids.filter((x) => x !== moving);
  const i = beforeId == null ? -1 : rest.indexOf(beforeId);
  if (i < 0) rest.push(moving); else rest.splice(i, 0, moving);
  return rest;
}

// Системные строки чата: что поменялось в задаче. names — user_id → имя.
export function changeNotes(before, patch, names = {}) {
  const who = (id) => (id == null ? "никто" : names[id] || `#${id}`);
  const out = [];
  if ("assignee_id" in patch && (patch.assignee_id ?? null) !== (before.assignee_id ?? null))
    out.push(`исполнитель: ${who(patch.assignee_id)}`);
  if ("due_date" in patch && (patch.due_date ?? null) !== (before.due_date ?? null))
    out.push(patch.due_date ? `срок: ${patch.due_date.split("-").reverse().join(".")}` : "срок снят");
  if ("title" in patch && patch.title !== before.title) out.push("переименована");
  return out;
}

// Имя участника для показа: имя/фамилия → name → email.
export function memberName(u) {
  const fl = [u.first_name, u.last_name].filter(Boolean).join(" ").trim();
  return fl || u.name || u.email || `#${u.user_id}`;
}

// ── Календарь задач (14.11.2026) — /tasks-calendar ───────────────────────────────────────────────
// Цвет участника — один на всю «Команду» (аватар, чат, плашка в календаре). Красного в наборе нет:
// красным отмечается просрочка. Цвета раздаются по возрастанию user_id — новый сотрудник (id больше)
// получает следующий цвет и никого не перекрашивает.
export const MEMBER_COLORS = ["#5B7BE0", "#E0795A", "#3FB37F", "#9B6BD6", "#D9A44A", "#3BA7B8", "#D9609F", "#8FA83A", "#7A86A8", "#A8785A"];

export function memberColors(members = []) {
  const ids = [...new Set(members.map((m) => Number(m.id)))].sort((a, b) => a - b);
  const out = {};
  ids.forEach((uid, i) => { out[uid] = MEMBER_COLORS[i % MEMBER_COLORS.length]; });
  return out;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);

// Месяц из ссылки: 'YYYY-MM' либо месяц сегодняшнего дня.
export const monthInput = (v, today) => (typeof v === "string" && MONTH.test(v) ? v : today.slice(0, 7));

export function shiftMonth(month, n) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

// Сетка месяца: недели с понедельника, по 7 дней { date, inMonth } (как у платёжного календаря).
export function monthGrid(month) {
  const [y, m] = month.split("-").map(Number);
  const first = Date.UTC(y, m - 1, 1);
  const last = Date.UTC(y, m, 0);
  let cur = first - ((new Date(first).getUTCDay() + 6) % 7) * 864e5;
  const weeks = [];
  while (cur <= last) {
    const week = [];
    for (let i = 0; i < 7; i++, cur += 864e5) week.push({ date: dayStr(cur), inMonth: cur >= first && cur <= last });
    weeks.push(week);
  }
  return weeks;
}

// Границы сетки (первая и последняя клетка) — за них грузятся задачи.
export function calendarRange(month) {
  const g = monthGrid(month);
  return { from: g[0][0].date, to: g[g.length - 1][6].date };
}

// Фильтр по людям: who — список user_id и/или 0 («без исполнителя»); пусто — все.
export function byPeople(tasks, who = []) {
  if (!who.length) return tasks;
  const set = new Set(who.map(Number));
  return tasks.filter((t) => set.has(t.assigneeId == null ? 0 : Number(t.assigneeId)));
}

// Итоги месяца: задачи со сроком в этом месяце. late — срок прошёл, а задача не в «готово».
export function calendarSummary(tasks, month, today) {
  const s = { total: 0, done: 0, left: 0, late: 0 };
  for (const t of tasks) {
    if (!t.dueDate || t.dueDate.slice(0, 7) !== month) continue;
    s.total++;
    if (t.isDone) s.done++; else { s.left++; if (t.dueDate < today) s.late++; }
  }
  return s;
}
