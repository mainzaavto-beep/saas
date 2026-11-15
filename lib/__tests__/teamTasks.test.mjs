// lib/__tests__/teamTasks.test.mjs — правила «Команда → Задачи» (lib/teamTasks.js).
import test from "node:test";
import assert from "node:assert/strict";
import {
  BOARD_TEMPLATES, boardInput, columnInput, taskPatch, labelsInput, dueInput, dueState, reorder,
  changeNotes, memberName, messageInput, TaskInputError,
  MEMBER_COLORS, memberColors, monthInput, shiftMonth, monthGrid, calendarRange, byPeople, calendarSummary,
} from "../teamTasks.js";

test("шаблоны: у каждого есть колонки, «готово» — последняя и не больше одной", () => {
  for (const [k, t] of Object.entries(BOARD_TEMPLATES)) {
    assert.ok(t.columns.length >= 1, k);
    const done = t.columns.filter((c) => c[2] === true);
    assert.ok(done.length <= 1, k);
    if (done.length) assert.equal(t.columns.at(-1)[2], true, k);
  }
});

test("доска: имя обязательно, плохой цвет и шаблон — по умолчанию", () => {
  assert.throws(() => boardInput({ name: "  " }), TaskInputError);
  const b = boardInput({ name: " Закупки ", color: "red", template: "nope" });
  assert.deepEqual(b, { name: "Закупки", color: "#5B7BE0", template: "basic" });
  assert.equal(boardInput({ name: "x", color: "#AABBCC", template: "purchase" }).template, "purchase");
  assert.throws(() => boardInput({ name: "x".repeat(81) }), /80/);
});

test("колонка: is_done только при явном true", () => {
  assert.equal(columnInput({ name: "Готово", is_done: "true" }).is_done, false);
  assert.equal(columnInput({ name: "Готово", is_done: true }).is_done, true);
});

test("задача: частичная правка содержит только переданные поля", () => {
  assert.deepEqual(taskPatch({ due_date: "" }), { due_date: null });
  assert.deepEqual(taskPatch({ assignee_id: "7" }), { assignee_id: 7 });
  assert.deepEqual(taskPatch({ assignee_id: null }), { assignee_id: null });
  assert.throws(() => taskPatch({ assignee_id: "abc" }), TaskInputError);
  assert.throws(() => taskPatch({}, { creating: true }), /название задачи/);
  assert.equal(taskPatch({ description: "  " }).description, null);
});

test("метки: обрезка, без дублей без учёта регистра, лимиты", () => {
  assert.deepEqual(labelsInput([" WB ", "wb", "", "Ozon"]), ["WB", "Ozon"]);
  assert.throws(() => labelsInput("WB"), TaskInputError);
  assert.throws(() => labelsInput(Array.from({ length: 11 }, (_, i) => "m" + i)), /10/);
});

test("срок: только ГГГГ-ММ-ДД", () => {
  assert.equal(dueInput("2026-11-20"), "2026-11-20");
  assert.equal(dueInput(""), null);
  assert.throws(() => dueInput("20.11.2026"), TaskInputError);
  assert.throws(() => dueInput("2026-13-45"), TaskInputError);
});

test("состояние срока", () => {
  const t = "2026-11-12";
  assert.equal(dueState(null, t, false), "none");
  assert.equal(dueState("2026-11-11", t, false), "late");
  assert.equal(dueState("2026-11-12", t, false), "today");
  assert.equal(dueState("2026-11-13", t, false), "tomorrow");
  assert.equal(dueState("2026-11-20", t, false), "later");
  assert.equal(dueState("2026-11-01", t, true), "done");
});

test("порядок: перед указанной карточкой либо в конец", () => {
  assert.deepEqual(reorder([1, 2, 3], 3, 1), [3, 1, 2]);
  assert.deepEqual(reorder([1, 2, 3], 1, null), [2, 3, 1]);
  assert.deepEqual(reorder([1, 2], 9, 2), [1, 9, 2]);
  assert.deepEqual(reorder([1, 2], 9, 42), [1, 2, 9]);
});

test("системные строки чата", () => {
  const before = { assignee_id: 1, due_date: null, title: "A" };
  assert.deepEqual(changeNotes(before, { assignee_id: 2, due_date: "2026-11-20" }, { 2: "Анна" }),
    ["исполнитель: Анна", "срок: 20.11.2026"]);
  assert.deepEqual(changeNotes(before, { assignee_id: 1, title: "A" }), []);
  assert.deepEqual(changeNotes({ ...before, due_date: "2026-11-20" }, { due_date: null }), ["срок снят"]);
});

test("имя участника и сообщение", () => {
  assert.equal(memberName({ first_name: "Анна", last_name: "", email: "a@x" }), "Анна");
  assert.equal(memberName({ email: "wb@sysell", user_id: 3 }), "wb@sysell");
  assert.throws(() => messageInput("   "), TaskInputError);
});

test("календарь: цвета участников — по возрастанию id, без повторов в пределах набора", () => {
  const c = memberColors([{ id: 1815 }, { id: 1 }, { id: 1814 }]);
  assert.deepEqual(c, { 1: MEMBER_COLORS[0], 1814: MEMBER_COLORS[1], 1815: MEMBER_COLORS[2] });
  assert.equal(new Set(MEMBER_COLORS).size, MEMBER_COLORS.length);
  // новый сотрудник (id больше) прежних не перекрашивает
  const c2 = memberColors([{ id: 1 }, { id: 1814 }, { id: 1815 }, { id: 2000 }]);
  assert.equal(c2[1815], c[1815]);
  assert.equal(c2[2000], MEMBER_COLORS[3]);
  assert.equal(memberColors(Array.from({ length: 11 }, (_, i) => ({ id: i + 1 })))[11], MEMBER_COLORS[0]);
});

test("календарь: месяц из ссылки и сдвиг", () => {
  assert.equal(monthInput("2026-12", "2026-11-14"), "2026-12");
  assert.equal(monthInput("2026-13", "2026-11-14"), "2026-11");
  assert.equal(monthInput(null, "2026-11-14"), "2026-11");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
});

test("календарь: сетка месяца с понедельника", () => {
  const g = monthGrid("2026-11"); // 1 ноября 2026 — воскресенье
  assert.equal(g.length, 6);
  assert.deepEqual(g[0][0], { date: "2026-10-26", inMonth: false });
  assert.deepEqual(g[0][6], { date: "2026-11-01", inMonth: true });
  assert.deepEqual(g[5][0], { date: "2026-11-30", inMonth: true });
  assert.deepEqual(g[5][6], { date: "2026-12-06", inMonth: false });
  assert.ok(g.every((w) => w.length === 7));
  assert.equal(monthGrid("2027-02").length, 4); // февраль 2027: с пн 1-го по вс 28-е
  assert.deepEqual(calendarRange("2026-11"), { from: "2026-10-26", to: "2026-12-06" });
});

test("календарь: фильтр по людям и итоги месяца", () => {
  const tasks = [
    { id: 1, assigneeId: 1, dueDate: "2026-11-10", isDone: false },
    { id: 2, assigneeId: 1814, dueDate: "2026-11-20", isDone: false },
    { id: 3, assigneeId: null, dueDate: "2026-11-05", isDone: true },
    { id: 4, assigneeId: 1, dueDate: "2026-12-01", isDone: false }, // хвост сетки — не в итогах месяца
  ];
  assert.equal(byPeople(tasks, []).length, 4);
  assert.deepEqual(byPeople(tasks, [1814, 0]).map((t) => t.id), [2, 3]);
  assert.deepEqual(calendarSummary(tasks, "2026-11", "2026-11-14"), { total: 3, done: 1, left: 2, late: 1 });
  assert.deepEqual(calendarSummary(byPeople(tasks, [1]), "2026-11", "2026-11-14"), { total: 1, done: 0, left: 1, late: 1 });
});
