// Новинки и круги образца: чистое ядро lib/novelty.js. Запуск: node --test lib/__tests__/novelty.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  SAMPLE_TRANSIT_DAYS, DECISIONS, roundDates, validateRoundInput, devStage, articleBadge, canDecide, canDeleteRound, sampleMarks,
} from "../novelty.js";

const TODAY = "2026-11-15"; // воскресенье; неделя — с 09.11
const R = (id, round_no, extra = {}) => ({ id, round_no, sew_due: null, sew_done: null, arrive_due: null, arrive_done: null,
  decision: null, note: null, ...extra });

test("константы", () => {
  assert.equal(SAMPLE_TRANSIT_DAYS, 10);
  assert.deepEqual(DECISIONS, ["ok", "minor", "rework"]);
});

test("roundDates: приезд по умолчанию — пошив + 10 дн", () => {
  assert.deepEqual(roundDates({ sew_due: "2026-11-25" }), { sewDt: "2026-11-25", arriveDt: "2026-12-05", arriveDefault: true });
  assert.deepEqual(roundDates({ sew_due: "2026-11-25", sew_done: "2026-11-20" }), { sewDt: "2026-11-20", arriveDt: "2026-11-30", arriveDefault: true });
  assert.deepEqual(roundDates({ sew_due: "2026-11-25", arrive_due: "2026-12-10" }), { sewDt: "2026-11-25", arriveDt: "2026-12-10", arriveDefault: false });
  assert.deepEqual(roundDates({ arrive_due: "2026-12-10", arrive_done: "2026-12-08" }), { sewDt: null, arriveDt: "2026-12-08", arriveDefault: false });
  assert.deepEqual(roundDates({}), { sewDt: null, arriveDt: null, arriveDefault: false });
});

test("validateRoundInput", () => {
  assert.deepEqual(validateRoundInput({}), { ok: true, value: { sew_due: null, sew_done: null, arrive_due: null, arrive_done: null, note: null } });
  assert.deepEqual(validateRoundInput({ sew_due: "2026-11-25", note: "  ткань тоньше  " }),
    { ok: true, value: { sew_due: "2026-11-25", sew_done: null, arrive_due: null, arrive_done: null, note: "ткань тоньше" } });
  assert.equal(validateRoundInput({ sew_due: "10.11.2026" }).ok, false);
  assert.equal(validateRoundInput({ arrive_done: "2026-02-30" }).ok, false);
  assert.equal(validateRoundInput({ note: "x".repeat(501) }).ok, false);
});

test("devStage — по последнему кругу", () => {
  assert.deepEqual(devStage([]), { state: "none", roundNo: null });
  assert.deepEqual(devStage([R(1, 1)]), { state: "sewing", roundNo: 1 });
  assert.deepEqual(devStage([R(1, 1, { sew_done: "2026-11-01" })]), { state: "transit", roundNo: 1 });
  assert.deepEqual(devStage([R(1, 1, { sew_done: "2026-11-01", arrive_done: "2026-11-09" })]), { state: "decision", roundNo: 1 });
  assert.deepEqual(devStage([R(2, 2, { decision: "minor" }), R(1, 1, { decision: "rework" })]), { state: "done", roundNo: 2 });
  assert.deepEqual(devStage([R(1, 1, { decision: "ok" })]), { state: "done", roundNo: 1 });
  assert.deepEqual(devStage([R(1, 1, { decision: "rework" })]), { state: "rework", roundNo: 1 });
});

test("articleBadge", () => {
  assert.equal(articleBadge({ devStarted: true, hasCard: true, ordered: false, stage: { state: "sewing" } }), "live");
  assert.equal(articleBadge({ devStarted: true, hasCard: false, ordered: false, stage: { state: "done" } }), "first_order");
  assert.equal(articleBadge({ devStarted: false, hasCard: false, ordered: true, stage: { state: "none" } }), "first_order");
  assert.equal(articleBadge({ devStarted: true, hasCard: false, ordered: false, stage: { state: "transit" } }), "dev");
  assert.equal(articleBadge({ devStarted: false, hasCard: false, ordered: false, stage: { state: "none" } }), null);
});

test("canDecide / canDeleteRound: только последний круг", () => {
  const rounds = [R(1, 1, { decision: "rework" }), R(2, 2)];
  assert.ok(canDecide(rounds, 1, "minor"), "не последний — ошибка");
  assert.ok(canDecide(rounds, 2, "maybe"), "неизвестное решение — ошибка");
  assert.ok(canDecide(rounds, 9, "ok"), "нет такого круга");
  assert.equal(canDecide(rounds, 2, "ok"), null);
  assert.equal(canDecide(rounds, 2, null), null);
  assert.ok(canDeleteRound(rounds, 1));
  assert.equal(canDeleteRound(rounds, 2), null);
});

test("sampleMarks: пошив и приезд на своих неделях, просрочка, сделанное скрыто", () => {
  const m = sampleMarks([R(1, 1, { sew_due: "2026-11-25" })], { scale: "week", today: TODAY });
  assert.deepEqual(m["2026-11-23"], [{ kind: "sew", roundNo: 1, done: false, late: false, isDefault: false }]);
  assert.deepEqual(m["2026-11-30"], [{ kind: "arrive", roundNo: 1, done: false, late: false, isDefault: true }]);
  const late = sampleMarks([R(1, 1, { sew_due: "2026-11-10" })], { scale: "week", today: TODAY });
  assert.equal(late.late[0].kind, "sew");
  assert.equal(late.late[0].late, true);
  const done = sampleMarks([R(1, 1, { sew_due: "2026-11-10", sew_done: "2026-11-12", arrive_due: "2026-11-20" })], { scale: "week", today: TODAY });
  assert.equal(done["2026-11-09"], undefined, "сделанный пошив без showDone не ставится");
  assert.equal(done["2026-11-16"][0].kind, "arrive");
  const shown = sampleMarks([R(1, 1, { sew_due: "2026-11-10", sew_done: "2026-11-12", arrive_due: "2026-11-20" })], { scale: "week", today: TODAY, showDone: true });
  assert.equal(shown["2026-11-09"][0].done, true);
  assert.deepEqual(sampleMarks([R(1, 1)], { scale: "week", today: TODAY }), {}, "без дат — пусто");
});

test("buildNovelties: метки всех моделей, новинки с кругами, комментарии — только владельцу", async () => {
  const { buildNovelties } = await import("../novelty.js");
  const directory = [
    { id: 1, code: "BK001", links: [{ platform: "wb", nm_id: 5 }], dev_started_at: null },
    { id: 2, code: "НОВ-1", links: [], dev_started_at: "2026-11-19" },
    { id: 3, code: "НОВ-2", links: [], dev_started_at: "2026-11-19" },
    { id: 4, code: "СТАРЫЙ", links: [], dev_started_at: null },
    { id: 5, code: "ЗАКАЗАН", links: [], dev_started_at: null },
  ];
  const rounds = [R(10, 1, { decision: "rework", note: "фабрика X" }), R(11, 2)].map((r) => ({ ...r, article_id: 2 }))
    .concat([{ ...R(12, 1, { decision: "ok" }), article_id: 3 }]);
  const rows = [{ groupKey: "a:5", orderStatus: "ordered" }, { groupKey: "a:4", orderStatus: "draft" }];
  const own = buildNovelties(directory, rounds, rows, { owner: true });
  assert.deepEqual(own.badges, { "a:1": "live", "a:2": "dev", "a:3": "first_order", "a:5": "first_order" }, "черновик не считается заказом");
  assert.deepEqual(own.novelties.map((n) => [n.key, n.label, n.stage.state, n.rounds.length]),
    [["a:2", "НОВ-1", "sewing", 2], ["a:3", "НОВ-2", "done", 1]]);
  assert.equal(own.novelties[0].rounds[0].note, "фабрика X");
  const staff = buildNovelties(directory, rounds, rows, { owner: false });
  assert.equal("note" in staff.novelties[0].rounds[0], false);
});
