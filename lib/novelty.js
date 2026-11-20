// lib/novelty.js — новинки и круги образца (19.11.2026, миграция 087). Чистые функции без БД.
// Процесс владельца: пошив образца → доставка образца → решение «Заказ» (ok) / «Мелкие правки → заказ» (minor) /
// «Доработка» (rework — следующий круг: доработка = пошив исправленного образца → отправка → решение …).
// Новинка заканчивается первым заказом. Метка артикула считается, не хранится: «Боевой» (есть карточка WB/Ozon) →
// «Первый заказ» (разработка окончена либо артикул есть в живом заказе) → «Разработка» (dev_started_at).
// Спека docs/superpowers/specs/2026-11-19-novelty-development-stages-design.md. БД — lib/noveltyData.js.
import { isoOf, addDays } from "./purchaseItems.js";
import { bucketOf } from "./productionPlan.js";

export const SAMPLE_TRANSIT_DAYS = 10; // образец едет после пошива, если дата приезда не задана
export const DECISIONS = ["ok", "minor", "rework"];
export const DECISION_LABELS = { ok: "Заказ", minor: "Мелкие правки → заказ", rework: "Доработка" };
export const BADGES = { dev: "Разработка", first_order: "Первый заказ", live: "Боевой" };
export const STAGE_LABELS = {
  none: "нет образца", sewing: "пошив", transit: "образец в пути", decision: "ждёт решения", rework: "доработка — нужен новый круг",
  done: "разработка окончена",
};
const NOTE_MAX = 500;

// Даты круга для сетки: факт важнее плана; приезд по умолчанию — пошив + SAMPLE_TRANSIT_DAYS.
export function roundDates(r = {}) {
  const sewDt = isoOf(r.sew_done) || isoOf(r.sew_due);
  const ownArrive = isoOf(r.arrive_done) || isoOf(r.arrive_due);
  if (ownArrive) return { sewDt, arriveDt: ownArrive, arriveDefault: false };
  if (sewDt) return { sewDt, arriveDt: addDays(sewDt, SAMPLE_TRANSIT_DAYS), arriveDefault: true };
  return { sewDt: null, arriveDt: null, arriveDefault: false };
}

// Ввод круга: даты ГГГГ-ММ-ДД или пусто, комментарий ≤ 500. Круг без дат допустим.
export function validateRoundInput(raw = {}) {
  const value = {};
  for (const k of ["sew_due", "sew_done", "arrive_due", "arrive_done"]) {
    const v = raw?.[k];
    if (v == null || String(v).trim() === "") { value[k] = null; continue; }
    const iso = isoOf(String(v).trim());
    if (!iso || String(v).trim() !== iso || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) {
      return { ok: false, error: "дата — в виде ГГГГ-ММ-ДД" };
    }
    value[k] = iso;
  }
  const note = String(raw?.note ?? "").trim();
  if (note.length > NOTE_MAX) return { ok: false, error: `комментарий длиннее ${NOTE_MAX} символов` };
  value.note = note || null;
  return { ok: true, value };
}

const lastOf = (rounds) => rounds.reduce((a, r) => (!a || Number(r.round_no) > Number(a.round_no) ? r : a), null);

// Стадия новинки — по последнему кругу.
export function devStage(rounds = []) {
  const r = lastOf(rounds);
  if (!r) return { state: "none", roundNo: null };
  const roundNo = Number(r.round_no);
  if (r.decision === "ok" || r.decision === "minor") return { state: "done", roundNo };
  if (r.decision === "rework") return { state: "rework", roundNo };
  if (r.arrive_done) return { state: "decision", roundNo };
  if (r.sew_done) return { state: "transit", roundNo };
  return { state: "sewing", roundNo };
}

export function articleBadge({ devStarted = false, hasCard = false, ordered = false, stage = { state: "none" } } = {}) {
  if (hasCard) return "live";
  if (stage?.state === "done" || ordered) return "first_order";
  if (devStarted) return "dev";
  return null;
}

// Решение ставится (и снимается) только у последнего круга.
export function canDecide(rounds = [], id, decision) {
  const r = rounds.find((x) => Number(x.id) === Number(id));
  if (!r) return "круг не найден";
  if (decision != null && !DECISIONS.includes(decision)) return "неизвестное решение";
  if (lastOf(rounds) !== r) return "решение можно менять только у последнего круга";
  return null;
}

export function canDeleteRound(rounds = [], id) {
  const r = rounds.find((x) => Number(x.id) === Number(id));
  if (!r) return "круг не найден";
  if (lastOf(rounds) !== r) return "удалить можно только последний круг";
  return null;
}

// Метки этапов для сетки плана: { колонка: [{ kind: 'sew'|'arrive', roundNo, done, late, isDefault }] }. Это события,
// не штуки — в «Заказано / План / Всего» не входят. Решение по кругу считается приездом образца.
export function sampleMarks(rounds = [], { scale = "week", today, showDone = false } = {}) {
  const out = {};
  const sorted = [...rounds].sort((a, b) => Number(a.round_no) - Number(b.round_no));
  for (const r of sorted) {
    const d = roundDates(r);
    const ev = [
      { kind: "sew", date: d.sewDt, done: !!r.sew_done || !!r.arrive_done || !!r.decision, isDefault: false },
      { kind: "arrive", date: d.arriveDt, done: !!r.arrive_done || !!r.decision, isDefault: d.arriveDefault },
    ];
    for (const e of ev) {
      if (!e.date || (e.done && !showDone)) continue;
      const col = bucketOf(e.date, e.done, { today, scale });
      if (!col) continue;
      (out[col] || (out[col] = [])).push({ kind: e.kind, roundNo: Number(r.round_no), done: e.done, late: col === "late", isDefault: e.isDefault });
    }
  }
  return out;
}

// Для GET плана: метки всех моделей справочника ({ "a:<id>": badge }, без метки — ключа нет) и список новинок
// (модели с dev_started_at) с кругами и стадией. rows — строки buildItems: модель «в заказе», если её позиция есть в
// живом не-черновом заказе (groupKey a:<id> уже учитывает полное сопоставление справочника). Комментарии кругов — только
// владельцу (там бывает фабрика/контакты).
export function buildNovelties(directory = [], rounds = [], rows = [], { owner = false } = {}) {
  const ordered = new Set(rows.filter((r) => r.orderStatus !== "draft").map((r) => r.groupKey));
  const byArticle = new Map();
  for (const r of rounds) {
    const id = Number(r.article_id);
    if (!byArticle.has(id)) byArticle.set(id, []);
    byArticle.get(id).push(owner ? { ...r } : (({ note, ...rest }) => { void note; return rest; })(r));
  }
  const badges = {}, novelties = [];
  for (const a of directory) {
    const key = `a:${Number(a.id)}`;
    const devStarted = !!a.dev_started_at;
    const list = devStarted ? (byArticle.get(Number(a.id)) || []).sort((x, y) => x.round_no - y.round_no) : [];
    const stage = devStage(list);
    const badge = articleBadge({ devStarted, hasCard: (a.links || []).length > 0, ordered: ordered.has(key), stage });
    if (badge) badges[key] = badge;
    if (devStarted) novelties.push({ key, id: Number(a.id), label: a.code, stage, rounds: list });
  }
  return { badges, novelties };
}
