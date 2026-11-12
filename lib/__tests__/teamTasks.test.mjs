// lib/__tests__/teamTasks.test.mjs — правила «Команда → Задачи» (lib/teamTasks.js).
import test from "node:test";
import assert from "node:assert/strict";
import {
  BOARD_TEMPLATES, boardInput, columnInput, taskPatch, labelsInput, dueInput, dueState, reorder,
  changeNotes, memberName, messageInput, TaskInputError,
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
