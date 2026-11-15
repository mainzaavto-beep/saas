"use client";
// /cabinets/[id]/tasks-calendar — «Команда → Календарь» (14.11.2026): задачи всех досок на сетке месяца по сроку.
// Форма — как у платёжного календаря (месяц, плитки итогов, сетка ПН…ВС, «ещё N», на телефоне — список дней).
// У каждого участника свой цвет (lib/teamTasks.js memberColors — тот же, что на аватаре и в чате задач),
// сверху — фильтр по людям, он же легенда цветов. Задачу можно перетащить на другой день (меняется срок),
// отметить готовой кружком и открыть той же панелью, что на доске.
// API: /api/cabinets/[id]/tasks (GET ?calendar=YYYY-MM, POST task_create / task_update / task_move).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { LIMITS, byPeople, calendarSummary, monthGrid, shiftMonth } from "@/lib/teamTasks.js";
import { CSS, Ic, Ava, api, TaskPanel } from "../tasks/TasksPage.jsx";

const EMPTY = [];
const MAX_PILLS = 3;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DOW = ["ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС"];
const WD = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const MONTHS_NOM = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const MONTHS_PRE = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];
const dow = (s) => (new Date(s + "T00:00:00Z").getUTCDay() + 6) % 7; // 0 = Пн
const monthTitle = (m) => `${MONTHS_NOM[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const dayTitle = (s) => `${WD[dow(s)]}, ${Number(s.slice(8))} ${MONTHS_GEN[Number(s.slice(5, 7)) - 1]}`;
const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};
const NONE = { id: 0, name: "Без исполнителя" };

const TC_CSS = `
.tk.tc{display:block;height:auto;min-height:0}
.tc .tk-btn{display:inline-flex;align-items:center;gap:6px;text-decoration:none}
.tc-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:14px}
.tc-title{margin:0 2px;min-width:176px;text-align:center;font-size:22px;font-weight:800;letter-spacing:-.01em}
.tc-who{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px}
.tc-chip{--pc:var(--accent);display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px 0 5px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-size:13px;cursor:pointer;transition:opacity .15s,border-color .15s,background .15s}
.tc-chip.all{padding:0 14px}
.tc-chip:hover{border-color:color-mix(in srgb,var(--pc) 65%,var(--line))}
.tc-chip.on{border-color:var(--pc);background:color-mix(in srgb,var(--pc) 18%,var(--surface));font-weight:600}
.tc-who.flt .tc-chip:not(.on){opacity:.55}
.tc-who.flt .tc-chip:not(.on):hover{opacity:1}
.tc-chip .n{font-size:11.5px;font-weight:500;color:var(--muted);font-variant-numeric:tabular-nums}
.tc-kpis{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.tc-kpi{flex:1 1 160px;min-width:140px;padding:12px 16px;background:var(--surface);border:1px solid var(--line);border-radius:10px}
.tc-kpi .l{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.3px}
.tc-kpi .v{margin-top:4px;font-size:18px;font-weight:800;font-variant-numeric:tabular-nums}
.tc-kpi .s{margin-top:2px;min-height:15px;font-size:11.5px;color:var(--muted)}
.tc-note{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px;padding:10px 14px;border:1px dashed color-mix(in srgb,var(--ink) 22%,transparent);border-radius:10px;color:var(--muted);font-size:13px;line-height:1.4}
.tc-note a{color:var(--accent);text-decoration:none;font-weight:600;white-space:nowrap}
.tc-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));background:var(--surface);border:1px solid var(--line);border-radius:14px;overflow:hidden;transition:opacity .15s}
.tc-grid.wait,.tc-list.wait{opacity:.55}
.tc-dow{padding:8px 10px;font-size:11px;font-weight:700;letter-spacing:.4px;color:var(--muted);border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--ink) 4%,transparent)}
.tc-day{min-width:0;min-height:124px;padding:6px 6px 8px;display:flex;flex-direction:column;gap:4px;border-right:1px solid var(--line);border-bottom:1px solid var(--line)}
.tc-day:nth-child(7n){border-right:0}
.tc-day.last{border-bottom:0}
.tc-day.we{background:color-mix(in srgb,var(--ink) 3%,transparent)}
.tc-day.out>*{opacity:.45}
.tc-day.over{background:color-mix(in srgb,var(--accent) 10%,transparent);box-shadow:inset 0 0 0 2px var(--accent)}
.tc-dh{display:flex;align-items:center;justify-content:space-between;height:24px;flex:none}
.tc-num{min-width:24px;height:24px;padding:0 6px;display:inline-grid;place-items:center;border:0;border-radius:12px;background:none;color:var(--ink);font-size:12.5px;font-weight:600;font-variant-numeric:tabular-nums}
button.tc-num{cursor:pointer}
button.tc-num:hover{background:color-mix(in srgb,var(--ink) 9%,transparent)}
.tc-day.today .tc-num{background:var(--accent);color:var(--accentInk);font-weight:800}
.tc-add{opacity:0}
.tc-day:hover .tc-add,.tc-add:focus-visible{opacity:1}
.tc-pill{--pc:var(--faint);display:flex;align-items:center;gap:6px;min-width:0;height:24px;flex:none;padding:0 6px 0 5px;border-radius:6px;border-left:3px solid var(--pc);background:color-mix(in srgb,var(--pc) 22%,var(--surface));transition:background .12s}
.tc-pill:hover{background:color-mix(in srgb,var(--pc) 36%,var(--surface))}
.tc-pill.none{border-left-style:dashed;background:color-mix(in srgb,var(--ink) 7%,transparent)}
.tc-pill.none:hover{background:color-mix(in srgb,var(--ink) 12%,transparent)}
.tc-pill[draggable=true]{cursor:grab}
.tc-pill.drag{opacity:.35}
.tc-pill.late{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--neg) 75%,transparent)}
.tc-pill.done{opacity:.6}
.tc-pill.done .tc-pt{text-decoration:line-through}
.tc-ck{width:14px;height:14px;flex:none;display:grid;place-items:center;padding:0;border-radius:50%;border:1.5px solid color-mix(in srgb,var(--pc) 70%,var(--ink));background:none;color:#fff;cursor:pointer}
.tc-ck:hover:not(:disabled){border-color:var(--pos)}
.tc-ck:disabled{cursor:default}
.done>.tc-ck{background:var(--pos);border-color:var(--pos)}
.tc-pt{flex:1;min-width:0;padding:0;border:0;background:none;color:var(--ink);font-size:12px;line-height:24px;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.tc-more{align-self:flex-start;padding:1px 6px;border:0;border-radius:5px;background:none;color:var(--muted);font-size:11.5px;cursor:pointer}
.tc-more:hover{color:var(--ink);background:color-mix(in srgb,var(--ink) 8%,transparent)}
.tc-rows{display:flex;flex-direction:column;gap:6px}
.tc-row{--pc:var(--faint);display:flex;align-items:center;gap:10px;min-width:0;padding:8px 10px 8px 9px;border-radius:10px;border-left:4px solid var(--pc);background:color-mix(in srgb,var(--pc) 14%,var(--surface))}
.tc-row.none{border-left-style:dashed;background:color-mix(in srgb,var(--ink) 6%,transparent)}
.tc-row.late{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--neg) 75%,transparent)}
.tc-row.done .tt{text-decoration:line-through;opacity:.6}
.tc-row .tc-ck{width:18px;height:18px}
.tc-row .bd{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;padding:0;border:0;background:none;color:var(--ink);text-align:left;cursor:pointer}
.tc-row .tt{font-size:13.5px;line-height:1.3;overflow-wrap:anywhere}
.tc-row .sb{font-size:11.5px;color:var(--muted)}
.tc-row .sb i{font-style:normal;color:var(--neg);font-weight:600}
.tc-dlg-h{display:flex;align-items:center;gap:8px}
.tc-dlg-h h3{flex:1}
.tc-2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.tc-2 .tk-in,.tk-fl>.tk-in{width:100%;box-sizing:border-box}
.tc-list{display:flex;flex-direction:column;gap:16px}
.tc-ld{display:flex;flex-direction:column;gap:8px}
.tc-lh{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700}
.tc-lh .td{padding:1px 8px;border-radius:999px;background:var(--accent);color:var(--accentInk);font-size:11px}
@media (max-width:900px){.tc-title{min-width:0;flex:0 0 auto;font-size:17px;white-space:nowrap}.tc-lbl{display:none}.tc-kpi{flex-basis:calc(50% - 6px);min-width:0;padding:10px 12px}}
`;

function Check({ t, canEdit, onDone }) {
  return (
    <button type="button" className="tc-ck" disabled={!canEdit} onClick={() => onDone(t)}
      aria-label={t.isDone ? "Вернуть в работу" : "Отметить готовой"} title={canEdit ? (t.isDone ? "Вернуть в работу" : "Готово") : undefined}>
      {t.isDone && <Ic n="check" s={10} />}
    </button>
  );
}

// Плашка задачи в клетке дня: цвет — исполнитель.
function Pill({ t, m, late, tip, canEdit, dragging, onOpen, onDone, onDragStart, onDragEnd }) {
  return (
    <div className={"tc-pill" + (m ? "" : " none") + (t.isDone ? " done" : "") + (late ? " late" : "") + (dragging ? " drag" : "")}
      style={m ? { "--pc": m.color } : undefined} title={tip} draggable={canEdit}
      onDragStart={canEdit ? (e) => onDragStart(e, t) : undefined} onDragEnd={canEdit ? onDragEnd : undefined}>
      <Check t={t} canEdit={canEdit} onDone={onDone} />
      <button type="button" className="tc-pt" onClick={() => onOpen(t)}>{t.title}</button>
    </div>
  );
}

// Строка задачи в списке дня (окно «ещё N» и телефон): то же, но с именем, доской и колонкой.
function Row({ t, m, late, sub, canEdit, onOpen, onDone }) {
  return (
    <div className={"tc-row" + (m ? "" : " none") + (t.isDone ? " done" : "") + (late ? " late" : "")} style={m ? { "--pc": m.color } : undefined}>
      <Check t={t} canEdit={canEdit} onDone={onDone} />
      <button type="button" className="bd" onClick={() => onOpen(t)}>
        <span className="tt">{t.title}</span>
        <span className="sb">{late && <i>просрочено · </i>}{sub}</span>
      </button>
      {m ? <Ava m={m} /> : <span className="tk-ava none" title={NONE.name}><Ic n="user" s={12} /></span>}
    </div>
  );
}

function useEsc(onClose) {
  useEffect(() => {
    const kd = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", kd);
    return () => document.removeEventListener("keydown", kd);
  }, [onClose]);
}

function NewTaskDialog({ date, boards, members, me, who, onClose, onCreate }) {
  const [title, setTitle] = useState("");
  const [boardId, setBoardId] = useState(() => {
    let v = 0;
    try { v = Number(window.localStorage.getItem("tasks.board")); } catch (e) { console.error(e); }
    return boards.some((b) => b.id === v) ? v : boards[0].id;
  });
  // Выбран один человек в фильтре — задача ему; иначе — себе.
  const [assignee, setAssignee] = useState(() => (who.length === 1 ? (who[0] ? String(who[0]) : "") : String(me)));
  const [due, setDue] = useState(date);
  const [busy, setBusy] = useState(false);
  useEsc(onClose);
  const submit = async (e) => {
    e.preventDefault();
    if (!title.trim() || !due || busy) return;
    setBusy(true);
    const ok = await onCreate({ board_id: boardId, title, assignee_id: assignee === "" ? null : Number(assignee), due_date: due });
    if (!ok) setBusy(false);
  };
  return (
    <div className="tk-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="tk-dlg" onSubmit={submit}>
        <h3>Новая задача</h3>
        <label className="tk-fl">Что сделать
          <input className="tk-in" autoFocus value={title} maxLength={LIMITS.title} placeholder="Например: получить счёт от фабрики"
            onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="tk-fl">Доска
          <select className="tk-in" value={boardId} onChange={(e) => setBoardId(Number(e.target.value))}>
            {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <div className="tc-2">
          <label className="tk-fl">Исполнитель
            <select className="tk-in" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">Без исполнителя</option>
              {members.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === me ? " (я)" : ""}</option>)}
            </select>
          </label>
          <label className="tk-fl">Срок
            <input className="tk-in" type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
        </div>
        <div className="tk-row">
          <button type="button" className="tk-btn ghost" onClick={onClose}>Отмена</button>
          <button className="tk-btn pri" disabled={!title.trim() || !due || busy}>Создать</button>
        </div>
      </form>
    </div>
  );
}

function DayDialog({ date, isToday, canEdit, onClose, onAdd, children }) {
  useEsc(onClose);
  return (
    <div className="tk-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tk-dlg" role="dialog" aria-modal="true" aria-label={dayTitle(date)}>
        <div className="tc-dlg-h">
          <h3>{dayTitle(date)}{isToday ? " · сегодня" : ""}</h3>
          <button type="button" className="tk-ib" aria-label="Закрыть" onClick={onClose}><Ic n="x" /></button>
        </div>
        <div className="tc-rows">{children}</div>
        {canEdit && (
          <div className="tk-row">
            <button type="button" className="tk-btn" onClick={onAdd}><Ic n="plus" s={14} /> Задача на этот день</button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function TasksCalendarPage({ cabinetId }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const [month, setMonth] = useState(() => (MONTH_RE.test(sp.get("month") || "") ? sp.get("month") : null));
  const [who, setWho] = useState(() => [...new Set((sp.get("who") || "").split(",").filter((x) => /^\d{1,15}$/.test(x)).map(Number))]);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [sel, setSel] = useState(null);         // открытая задача: { id, boardId }
  const [dlg, setDlg] = useState(null);         // новая задача: { date }
  const [dayList, setDayList] = useState(null); // окно дня: 'YYYY-MM-DD'
  const [dragId, setDragId] = useState(null);
  const [over, setOver] = useState(null);
  const [mobile, setMobile] = useState(false);
  const seq = useRef(0);
  const busy = useRef(false);
  busy.current = !!dragId || !!dlg;

  const load = useCallback(async (silent) => {
    const n = ++seq.current;
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/tasks?calendar=${month || ""}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(d.error || `Ошибка ${r.status}`);
      if (n === seq.current) setData(d); // ответ на устаревший запрос (сменили месяц, шла запись) не показываем
    } catch (e) {
      console.error("tasks-calendar: загрузка", e);
      if (!silent) setError(String(e.message || e));
    }
  }, [cabinetId, month]);

  useEffect(() => { load(false); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (!busy.current && !document.hidden) load(true); }, 30000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { if (!error) return undefined; const t = setTimeout(() => setError(null), 8000); return () => clearTimeout(t); }, [error]);
  useEffect(() => {
    const fit = () => setMobile(window.innerWidth < 900);
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  // Месяц и фильтр живут в ссылке — её можно переслать коллеге.
  useEffect(() => {
    const q = new URLSearchParams();
    if (month) q.set("month", month);
    if (who.length) q.set("who", who.join(","));
    const s = q.toString();
    window.history.replaceState(null, "", s ? `${pathname}?${s}` : pathname);
  }, [month, who, pathname]);

  const shown = month || data?.month || "";
  const today = data?.today || "";
  const members = data?.members || EMPTY;
  const boards = data?.boards || EMPTY;
  const canEdit = !!data && data.role !== "viewer";
  const byId = useMemo(() => Object.fromEntries(members.map((m) => [m.id, m])), [members]);
  const boardById = useMemo(() => Object.fromEntries(boards.map((b) => [b.id, b])), [boards]);
  // Исполнитель, которого уже нет в кабинете, — как «без исполнителя» (иначе задача не попадёт ни под один фильтр).
  const all = useMemo(() => (data?.tasks || EMPTY).map((t) => (t.assigneeId != null && !byId[t.assigneeId] ? { ...t, assigneeId: null } : t)), [data, byId]);
  const tasks = useMemo(() => byPeople(all, who), [all, who]);
  const weeks = useMemo(() => (shown ? monthGrid(shown) : EMPTY), [shown]);
  const byDate = useMemo(() => {
    const m = {};
    for (const t of tasks) (m[t.dueDate] ||= []).push(t);
    return m;
  }, [tasks]);
  const sum = useMemo(() => calendarSummary(tasks, shown, today), [tasks, shown, today]);
  const counts = useMemo(() => {
    const c = {};
    for (const t of all) if (t.dueDate.slice(0, 7) === shown) c[t.assigneeId ?? 0] = (c[t.assigneeId ?? 0] || 0) + 1;
    return c;
  }, [all, shown]);
  // Открытые задачи без срока и все просроченные — по тем же людям, что в фильтре.
  const open = useMemo(() => {
    const set = new Set(who);
    let noDue = 0, late = 0, none = false;
    for (const r of data?.open || EMPTY) {
      const k = byId[r.who] ? r.who : 0;
      if (k === 0) none = true;
      if (set.size && !set.has(k)) continue;
      noDue += r.noDue; late += r.late;
    }
    return { noDue, late, none };
  }, [data, byId, who]);

  const act = useCallback(async (body, optimistic) => {
    seq.current++; // фоновый ответ, ушедший до записи, не должен откатить картинку
    if (optimistic) setData((d) => d && { ...d, tasks: d.tasks.map(optimistic) });
    try {
      const r = await api(cabinetId, body);
      await load(true);
      return r;
    } catch (e) {
      console.error("tasks-calendar: запись", e);
      setError(String(e.message || e));
      await load(true);
      return null;
    }
  }, [cabinetId, load]);

  const reload = useCallback(() => load(true), [load]);
  const closeTask = useCallback(() => setSel(null), []);
  const closeDlg = useCallback(() => setDlg(null), []);
  const closeDay = useCallback(() => setDayList(null), []);
  const onOpen = useCallback((t) => { setDayList(null); setSel({ id: t.id, boardId: t.boardId }); }, []);
  const toggleWho = (id) => setWho((w) => (w.includes(id) ? w.filter((x) => x !== id) : [...w, id]));

  // Кружок: в первую колонку «готово» своей доски, из неё — обратно в первую рабочую (как на доске).
  const onDone = useCallback((t) => {
    const cols = data?.columns?.[t.boardId] || EMPTY;
    const to = t.isDone ? cols.find((c) => !c.isDone) : cols.find((c) => c.isDone);
    if (!to) {
      setError(t.isDone ? "На доске нет рабочей колонки — вернуть задачу некуда"
        : `На доске «${boardById[t.boardId]?.name || ""}» нет колонки «готово» — отметьте такую колонку на доске`);
      return;
    }
    act({ action: "task_move", id: t.id, column_id: to.id, before_id: null },
      (x) => (x.id === t.id ? { ...x, columnId: to.id, isDone: to.isDone } : x));
  }, [data, boardById, act]);

  const onDragStart = useCallback((e, t) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(t.id));
    setDragId(t.id);
  }, []);
  const onDragEnd = useCallback(() => { setDragId(null); setOver(null); }, []);
  const dropOn = (date) => {
    const id = dragId;
    setDragId(null); setOver(null);
    const t = all.find((x) => x.id === id);
    if (!t || t.dueDate === date) return;
    act({ action: "task_update", id, due_date: date }, (x) => (x.id === id ? { ...x, dueDate: date } : x));
  };

  const create = async (v) => {
    const r = await act({ action: "task_create", ...v });
    if (!r) return false;
    setDlg(null);
    // Срок вне показанной сетки — переходим в его месяц, иначе новая задача «пропала» бы.
    if (weeks.length && (v.due_date < weeks[0][0].date || v.due_date > weeks[weeks.length - 1][6].date)) setMonth(v.due_date.slice(0, 7));
    return true;
  };

  const toast = error && (
    <div className="tk-toast" role="alert">{error}
      <button type="button" className="tk-ib sm" aria-label="Скрыть" onClick={() => setError(null)}><Ic n="x" s={13} /></button>
    </div>
  );
  const styles = <style dangerouslySetInnerHTML={{ __html: CSS + TC_CSS }} />;

  if (!data) return <div style={{ padding: 24, color: "var(--muted)" }}>{styles}{error ? toast : "Загрузка…"}</div>;

  const tasksHref = `/cabinets/${cabinetId}/tasks`;
  if (!boards.length) {
    return (
      <div className="tk tc">{styles}
        <div className="tk-empty">
          <b>Досок пока нет</b>
          <span>Календарь показывает задачи со сроком со всех досок. Сначала заведите доску и задачи.</span>
          <Link className="tk-btn pri" href={tasksHref}>Открыть «Задачи»</Link>
        </div>
        {toast}
      </div>
    );
  }

  const wait = data.month !== shown;
  const todayMonth = today.slice(0, 7);
  const isLate = (t) => !t.isDone && t.dueDate < today;
  const who1 = (t) => (t.assigneeId != null ? byId[t.assigneeId] : null);
  const sub = (t) => {
    const col = (data.columns[t.boardId] || EMPTY).find((c) => c.id === t.columnId);
    return [who1(t)?.name || NONE.name, boardById[t.boardId]?.name, col?.name].filter(Boolean).join(" · ");
  };
  const tip = (t) => `${t.title}\n${sub(t)}${isLate(t) ? " · просрочено" : ""}`;
  const pill = (t) => (
    <Pill key={t.id} t={t} m={who1(t)} late={isLate(t)} tip={tip(t)} canEdit={canEdit} dragging={dragId === t.id}
      onOpen={onOpen} onDone={onDone} onDragStart={onDragStart} onDragEnd={onDragEnd} />
  );
  const row = (t) => <Row key={t.id} t={t} m={who1(t)} late={isLate(t)} sub={sub(t)} canEdit={canEdit} onOpen={onOpen} onDone={onDone} />;
  const showNone = !!counts[0] || open.none || who.includes(0);
  const pct = sum.total ? Math.round((sum.done / sum.total) * 100) : 0;
  const monthDays = weeks.flat().filter((d) => d.inMonth);
  const listDays = monthDays.filter((d) => byDate[d.date]?.length);
  const dayItems = dayList ? byDate[dayList] || EMPTY : EMPTY;

  return (
    <div className="tk tc">{styles}
      <div className="tc-bar">
        <button type="button" className="tk-ib" aria-label="Предыдущий месяц" onClick={() => setMonth(shiftMonth(shown, -1))}><Ic n="left" /></button>
        <h1 className="tc-title">{monthTitle(shown)}</h1>
        <button type="button" className="tk-ib" aria-label="Следующий месяц" onClick={() => setMonth(shiftMonth(shown, 1))}><Ic n="right" /></button>
        <button type="button" className="tk-btn" disabled={shown === todayMonth} onClick={() => setMonth(todayMonth)}>Сегодня</button>
        <span className="tk-sp" />
        {canEdit && (
          <button type="button" className="tk-btn pri" aria-label="Новая задача" onClick={() => setDlg({ date: shown === todayMonth ? today : `${shown}-01` })}>
            <Ic n="plus" s={14} /><span className="tc-lbl">Задача</span>
          </button>
        )}
      </div>

      <div className={"tc-who" + (who.length ? " flt" : "")} role="group" aria-label="Фильтр по людям">
        <button type="button" className={"tc-chip all" + (who.length ? "" : " on")} aria-pressed={!who.length} onClick={() => setWho([])}>Все</button>
        {members.map((m) => (
          <button key={m.id} type="button" className={"tc-chip" + (who.includes(m.id) ? " on" : "")} style={{ "--pc": m.color }}
            aria-pressed={who.includes(m.id)} onClick={() => toggleWho(m.id)}
            title={`${m.name}: ${counts[m.id] || 0} ${plural(counts[m.id] || 0, "задача", "задачи", "задач")} в ${MONTHS_PRE[Number(shown.slice(5)) - 1]}`}>
            <Ava m={m} size="s" />{m.name}{m.id === data.me ? " (я)" : ""}
            {counts[m.id] ? <span className="n">{counts[m.id]}</span> : null}
          </button>
        ))}
        {showNone && (
          <button type="button" className={"tc-chip" + (who.includes(0) ? " on" : "")} style={{ "--pc": "var(--faint)" }}
            aria-pressed={who.includes(0)} onClick={() => toggleWho(0)}>
            <span className="tk-ava s none"><Ic n="user" s={11} /></span>{NONE.name}
            {counts[0] ? <span className="n">{counts[0]}</span> : null}
          </button>
        )}
      </div>

      <div className="tc-kpis">
        <div className="tc-kpi"><div className="l">Задач в месяце</div><div className="v">{sum.total}</div>
          <div className="s">{who.length ? "по выбранным людям" : "со сроком в этом месяце"}</div></div>
        <div className="tc-kpi"><div className="l">Готово</div><div className="v" style={sum.done ? { color: "var(--pos)" } : undefined}>{sum.done}</div>
          <div className="s">{sum.total ? `${pct}% от задач месяца` : ""}</div></div>
        <div className="tc-kpi"><div className="l">Осталось</div><div className="v">{sum.left}</div>
          <div className="s">{open.noDue ? `ещё ${open.noDue} без срока — не в календаре` : ""}</div></div>
        <div className="tc-kpi"><div className="l">Просрочено</div><div className="v" style={sum.late ? { color: "var(--neg)" } : undefined}>{sum.late}</div>
          <div className="s">{open.late > sum.late ? `всего по доскам: ${open.late}` : ""}</div></div>
      </div>

      {!wait && sum.total === 0 && (
        <div className="tc-note">
          <span>В {MONTHS_PRE[Number(shown.slice(5)) - 1]} задач со сроком {who.length ? "у выбранных людей " : ""}нет.
            {canEdit ? " Нажмите «+» в клетке дня или поставьте срок задаче на доске — она появится здесь." : " Задача появляется здесь, когда ей ставят срок."}</span>
          <Link href={tasksHref}>Открыть доски →</Link>
        </div>
      )}

      {mobile ? (
        <div className={"tc-list" + (wait ? " wait" : "")}>
          {listDays.map((d) => (
            <div key={d.date} className="tc-ld">
              <div className="tc-lh">{dayTitle(d.date)}{d.date === today && <span className="td">сегодня</span>}
                <span className="tk-sp" />
                {canEdit && <button type="button" className="tk-ib sm" aria-label={`Задача на ${dayTitle(d.date)}`} onClick={() => setDlg({ date: d.date })}><Ic n="plus" s={13} /></button>}
              </div>
              <div className="tc-rows">{byDate[d.date].map(row)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className={"tc-grid" + (wait ? " wait" : "")}>
          {DOW.map((d) => <div key={d} className="tc-dow">{d}</div>)}
          {weeks.map((w, wi) => w.map((day, di) => {
            const list = byDate[day.date] || EMPTY;
            const n = list.length <= MAX_PILLS + 1 ? list.length : MAX_PILLS; // «ещё 1» занимает столько же, сколько сама плашка
            const num = Number(day.date.slice(8));
            return (
              <div key={day.date}
                className={"tc-day" + (day.inMonth ? "" : " out") + (di > 4 ? " we" : "") + (day.date === today ? " today" : "")
                  + (over === day.date ? " over" : "") + (wi === weeks.length - 1 ? " last" : "")}
                onDragOver={dragId ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== day.date) setOver(day.date); } : undefined}
                onDrop={dragId ? (e) => { e.preventDefault(); dropOn(day.date); } : undefined}>
                <div className="tc-dh">
                  {list.length
                    ? <button type="button" className="tc-num" title="Все задачи дня" onClick={() => setDayList(day.date)}>{num}</button>
                    : <span className="tc-num">{num}</span>}
                  {canEdit && (
                    <button type="button" className="tk-ib sm tc-add" aria-label={`Задача на ${dayTitle(day.date)}`} title="Новая задача на этот день"
                      onClick={() => setDlg({ date: day.date })}><Ic n="plus" s={13} /></button>
                  )}
                </div>
                {list.slice(0, n).map(pill)}
                {list.length > n && <button type="button" className="tc-more" onClick={() => setDayList(day.date)}>ещё {list.length - n}</button>}
              </div>
            );
          }))}
        </div>
      )}

      {dayList && (
        <DayDialog date={dayList} isToday={dayList === today} canEdit={canEdit} onClose={closeDay}
          onAdd={() => { setDlg({ date: dayList }); setDayList(null); }}>
          {dayItems.length ? dayItems.map(row) : <span style={{ color: "var(--muted)", fontSize: 13 }}>На этот день задач нет.</span>}
        </DayDialog>
      )}
      {dlg && <NewTaskDialog date={dlg.date} boards={boards} members={members} me={data.me} who={who} onClose={closeDlg} onCreate={create} />}
      {sel && boardById[sel.boardId] && (
        <TaskPanel key={sel.id} cabinetId={cabinetId} taskId={sel.id} board={boardById[sel.boardId]} columns={data.columns[sel.boardId] || EMPTY}
          members={members} me={data.me} today={today} canEdit={canEdit} onClose={closeTask} onChanged={reload} setError={setError} />
      )}
      {toast}
    </div>
  );
}
