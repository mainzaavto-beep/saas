// /api/cabinets/[id]/tasks — «Команда → Задачи» (12.11.2026, миграция 077).
// GET                → { boards, members, role, me, today }  (+ board, columns, tasks при ?board=ID)
// GET ?task=ID       → { task, checklist, messages }
// GET ?calendar=YYYY-MM → { month, tasks, columns{boardId:[…]}, open[{who,noDue,late}], boards, members, role, me, today }
//                      (календарь задач /tasks-calendar: задачи со сроком в сетке месяца, все неархивные доски)
// POST (manager) { action, ... }:
//   board_create {name,color,template} · board_update {id,name,color} · board_archive {id}
//   column_create {board_id,name,color,is_done} · column_update {id,…} · column_delete {id} · column_move {id,dir}
//   task_create {board_id,column_id?,title,…} · task_update {id,…} · task_move {id,column_id,before_id?} · task_delete {id}
//   check_add {task_id,text} · check_toggle {id,done} · check_delete {id} · message_add {task_id,body}
// Видят все члены кабинета, пишут owner/manager. Автор действий (user_id) — только из сессии.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import {
  TaskInputError, boardInput, columnInput, taskPatch, messageInput, checklistInput, monthInput, calendarRange,
} from "@/lib/teamTasks.js";
import * as D from "@/lib/teamTasksData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const mskToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" });
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new TaskInputError("Неверный id"); return n; };

function errorResponse(e, where) {
  if (e instanceof TaskInputError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error(`tasks ${where}:`, e);
  return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
}

export const GET = withCabinet(async (req, { cabinet, session }) => {
  try {
    const qp = new URL(req.url).searchParams;
    if (qp.get("task")) return NextResponse.json(await D.loadTask(id(qp.get("task"))));
    const boards = await D.loadBoards();
    const members = await D.loadMembers(cabinet.cabinet_id);
    const out = { boards, members, role: cabinet.role, me: Number(session.user_id), today: mskToday() };
    if (qp.has("calendar")) {
      const month = monthInput(qp.get("calendar"), out.today);
      const { from, to } = calendarRange(month);
      return NextResponse.json({ ...out, month, ...(await D.loadCalendar(from, to, out.today)) });
    }
    const want = qp.get("board") ? Number(qp.get("board")) : boards[0]?.id;
    const board = boards.find((b) => b.id === want) || boards[0];
    if (board) Object.assign(out, { board }, await D.loadBoard(board.id));
    return NextResponse.json(out);
  } catch (e) {
    return errorResponse(e, "GET");
  }
});

export const POST = withCabinet(async (req, { cabinet, session }) => {
  let b;
  try { b = await req.json(); } catch { return NextResponse.json({ error: "Пустой запрос" }, { status: 400 }); }
  const uid = session.user_id;
  try {
    switch (b?.action) {
      case "board_create": return NextResponse.json({ ok: true, id: await D.createBoard(boardInput(b), uid) });
      case "board_update": { const x = boardInput(b); await D.updateBoard(id(b.id), x); break; }
      case "board_archive": await D.archiveBoard(id(b.id)); break;
      case "column_create": return NextResponse.json({ ok: true, id: await D.addColumn(id(b.board_id), columnInput(b)) });
      case "column_update": await D.updateColumn(id(b.id), columnInput(b)); break;
      case "column_delete": await D.deleteColumn(id(b.id)); break;
      case "column_move": await D.moveColumn(id(b.id), Number(b.dir) < 0 ? -1 : 1); break;
      case "task_create": {
        const members = await D.loadMembers(cabinet.cabinet_id);
        const tid = await D.createTask(id(b.board_id), b.column_id == null ? null : id(b.column_id), taskPatch(b, { creating: true }), uid, members);
        return NextResponse.json({ ok: true, id: tid });
      }
      case "task_update": {
        const members = await D.loadMembers(cabinet.cabinet_id);
        await D.updateTask(id(b.id), taskPatch(b), uid, members);
        break;
      }
      case "task_move": await D.moveTask(id(b.id), id(b.column_id), b.before_id == null ? null : id(b.before_id), uid); break;
      case "task_delete": await D.deleteTask(id(b.id)); break;
      case "check_add": await D.addChecklist(id(b.task_id), checklistInput(b.text)); break;
      case "check_toggle": await D.toggleChecklist(id(b.id), b.done === true); break;
      case "check_delete": await D.deleteChecklist(id(b.id)); break;
      case "message_add": await D.addMessage(id(b.task_id), uid, messageInput(b.body)); break;
      default: return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e, `POST ${b?.action}`);
  }
}, { requireRole: "manager" });
