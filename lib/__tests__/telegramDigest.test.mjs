import test from "node:test";
import assert from "node:assert/strict";
import { parseTopicLink, buildEvening, fineReasons, summarizeMeasurements, buildDigest, findSignals, fmtInt, fmtPct, monthStart, staleSources, groupsFromUpdates, TOKEN_RE, REQUIRED } from "../telegramDigest.js";
import { tgCall } from "../telegramSend.js";

const m = (o) => ({ ordered: 0, orderRub: 0, sold: 0, revenue: 0, ads: 0, profit: 0, ...o });
const base = {
  day: "2026-12-28",
  yesterday: { wb: m({ ordered: 23, orderRub: 57442, sold: 9, revenue: 24220, ads: 2158.72, profit: 1400.51 }),
    ozon: m({ ordered: 43, orderRub: 208341, sold: 8, revenue: 30107, ads: 5978.51, profit: -2400.36 }) },
  month: { wb: m({ ordered: 745, orderRub: 1762768.83, sold: 316, revenue: 766170.76, profit: 53254 }) },
  forecast: { wb: { orders: 24, cancelled: 0, revenue: 25944.89, profit: 3531.21, ads: 2158.72 },
    ozon: { orders: 43, cancelled: 2, revenue: 70947.63, profit: 9836.27, ads: 5978.51 } },
};

test("три блока по порядку, в каждом обе площадки и реклама отдельно, итог сложен", () => {
  const t = buildDigest(base);
  assert.ok(t.startsWith("📊 <b>Сводка за 28 декабря, понедельник</b>"));
  const parts = t.split("<b>━ ");
  assert.equal(parts.length, 4);
  assert.match(parts[1], /^1\. ВЧЕРА[^]*WB: прибыль 1 401 ₽[^]*реклама 2 159 ₽ · ДРР 3,8 %[^]*Ozon: прибыль −2 400 ₽[^]*реклама 5 979 ₽ · ДРР 2,9 %[^]*Всего: прибыль −1 000 ₽<\/b> · маржа −1,8 %/);
  assert.match(parts[2], /^2\. ПРОГНОЗ[^]*WB: прибыль ≈ 3 531 ₽[^]*заказов 43, уже отменено 2[^]*Всего: прибыль ≈ 13 367 ₽/);
  assert.match(parts[3], /^3\. ДЕКАБРЬ, 1–28[^]*WB: прибыль 53 254 ₽/);
  assert.doesNotMatch(parts[3], /Всего/); // одна площадка — итог не дублируем
  assert.match(t, /Тревожных сигналов нет/);
  assert.doesNotMatch(t, /логистика/); // решение владельца 29.12
  assert.doesNotMatch(t, /неполные/);
});
test("нет заказов и нулевой знаменатель — без NaN", () => {
  const t = buildDigest({ ...base, yesterday: { wb: m() }, forecast: {}, stale: ["финансы WB"] });
  assert.match(t, /Заказов не было/);
  assert.match(t, /ДРР —/);
  assert.match(t, /Данные неполные: финансы WB/);
  assert.doesNotMatch(t, /NaN|undefined|null/);
});
test("сигналы: падение прибыли с причиной, убыточный товар, реклама без заказов; дорогой первым", () => {
  const it = (o) => ({ platform: "wb", sa: "a<b", sold: 0, ordered: 0, adSpend: 0, profit: 0, ...o });
  const s = findSignals({
    week: { cur: { wb: m({ ordered: 100, profit: 9000 }), ozon: m({ ordered: 135, ads: 24161, profit: -10007 }) },
      prev: { wb: m({ ordered: 100, profit: 10000 }), ozon: m({ ordered: 30, ads: 1201, profit: 18675 }) } },
    items30: [it({ sold: 8, profit: -5500, adSpend: 10293 }), it({ sold: 0, profit: -9000 }), it({ sold: 9, profit: -500 })],
    itemsDay: [it({ adSpend: 555 }), it({ platform: "ozon", adSpend: 400 }), it({ ordered: 3, adSpend: 9000 })],
  }).map((x) => x.text);
  assert.equal(s.length, 3); // WB −10 %, товар без продаж, −500 ₽ и Ozon 400 ₽ — ниже порогов
  assert.match(s[0], /Ozon<\/b>: за 7 дней убыток 10 007 ₽, неделей раньше прибыль 18 675 ₽; реклама 24 161 ₽ против 1 201 ₽; заказов 135 против 30, часть ещё не выкуплена$/);
  assert.match(s[1], /WB<\/b>, a&lt;b: за 30 дней убыток 5 500 ₽ \(продано 8, реклама 10 293 ₽\)/);
  assert.match(s[2], /вчера 555 ₽ рекламы/);
  assert.match(findSignals({ week: { cur: { wb: m({ ordered: 40 }) }, prev: { wb: m({ ordered: 60 }) } } })[0].text, /заказов за 7 дней 40, неделей раньше 60/);
  assert.deepEqual(findSignals({ week: { cur: {}, prev: {} } }), []);
});
test("1-го числа — прошлый месяц целиком; форматы", () => {
  assert.equal(monthStart("2026-12-31"), "2026-12-01");
  assert.equal(fmtInt(-1234567.4), "−1 234 567");
  assert.equal(fmtPct(1, 0), "—");
});
test("неполные данные: не ok и отсутствующие прогоны", () => {
  const all = Object.keys(REQUIRED).map((collector) => ({ collector, status: "ok" }));
  assert.deepEqual(staleSources(all), []);
  assert.deepEqual(staleSources(all.slice(1)), ["заказы WB"]);
  assert.deepEqual(staleSources(all.map((r) => (r.collector === "wb_ads" ? { ...r, status: "partial" } : r))), ["реклама WB"]);
  assert.deepEqual(staleSources(all.filter((r) => r.collector.startsWith("wb")), ["wb"]), []);
});
test("группы из getUpdates: добавили — видна, выгнали/переехала — нет, личка не в счёт", () => {
  const g = (id, type = "group") => ({ id, type, title: `Г${id}` });
  const st = (chat, status) => ({ my_chat_member: { chat, new_chat_member: { status } } });
  assert.deepEqual(groupsFromUpdates([
    st(g(-1), "member"), st(g(-2), "member"), st(g(-2), "kicked"), { message: { chat: { id: 5, type: "private" } } },
    { message: { chat: g(-3), migrate_to_chat_id: -100 } }, { message: { chat: g(-100, "supergroup") } }]),
  [{ id: "-1", title: "Г-1", topics: [] }, { id: "-100", title: "Г-100", topics: [] }]);
  assert.deepEqual(groupsFromUpdates(undefined), []);
  assert.ok(TOKEN_RE.test("123456789:" + "A".repeat(35)));
  assert.ok(!TOKEN_RE.test("просто текст"));
});

const resp = (status, j) => ({ ok: status < 300, status, json: async () => j });
const seq = (...rs) => { const calls = []; return { calls, f: async (u, o) => { calls.push(JSON.parse(o.body)); const r = rs.shift(); if (r instanceof Error) throw r; return r; } }; };
test("отправка: повтор при 500, новый номер группы, стоп при 401, токена нет в ошибке", async () => {
  const wait = async () => {};
  let s = seq(resp(500, {}), resp(200, { ok: true, result: 7 }));
  assert.equal(await tgCall("T0K", "sendMessage", { chat_id: 1 }, { fetchImpl: s.f, wait }), 7);
  s = seq(resp(400, { description: "upgraded", parameters: { migrate_to_chat_id: -100 } }), resp(200, { ok: true, result: 8 }));
  assert.equal(await tgCall("T0K", "sendMessage", { chat_id: 1 }, { fetchImpl: s.f, wait }), 8);
  assert.equal(s.calls[1].chat_id, -100);
  s = seq(resp(401, { description: "Unauthorized" }));
  await assert.rejects(tgCall("T0K", "x", {}, { fetchImpl: s.f, wait }), /401 Unauthorized/);
  assert.equal(s.calls.length, 1);
  s = seq(new Error("bad url /botT0K/x"));
  await assert.rejects(tgCall("T0K", "x", {}, { fetchImpl: s.f, wait, tries: 1 }), (e) => !e.message.includes("T0K"));
});

test("штрафы с причинами и перезамеры: вчера и месяц отдельно, WB не ответил — сказано прямо", () => {
  const f = [{ reason: "Штраф за недовоз по поставке, поставка 42501192", rub: 4220 }, { reason: "Штраф за недовоз по поставке, поставка 42345434", rub: 915 }, { reason: "Платное хранение возвратов на ПВЗ более 3 дней", rub: 230 }];
  assert.deepEqual(fineReasons(f), ["недовоз по поставке 5 135 ₽", "платное хранение возвратов на ПВЗ более 3 дней 230 ₽"]);
  const measures = summarizeMeasurements(
    [{ nmId: 1, volume: 1.52, dt: "2026-12-28T21:30:00Z" }, { nmId: 2, subjectName: "Пледы", volume: 5, dt: "2026-12-05T10:00:00Z" }],
    [{ nmId: 1, penaltyAmount: 300, reversalAmount: 100, dtBonus: "2026-12-20T10:00:00Z", isValid: true }, { nmId: 1, penaltyAmount: 900, dtBonus: "2026-12-20T10:00:00Z", isValid: false }],
    new Map([[1, { sa: "шоколад", dims: { width: 19, height: 3, length: 25 } }]]));
  assert.equal(measures.items[0].date, "2026-12-29"); // 21:30Z — уже 29-е по Москве
  const wb = { wb: m({ penalties: 5365 }) };
  const t = buildDigest({ ...base, yesterday: { wb: m({ penalties: 0 }) }, month: wb, measures, fines: { day: { wb: [] }, month: { wb: f } } }).split("<b>━ ");
  assert.match(t[1], /• штрафы 0 ₽\n• перезамеры: нет/);
  assert.match(t[3], /• штрафы 5 365 ₽: недовоз по поставке 5 135 ₽[^]*• перезамеры: 1 — Пледы 2 5 л\n• удержания за габариты: 200 ₽ — шоколад/);
  assert.match(buildDigest({ ...base, measures: null }), /перезамеры: WB не ответил/);
  const s = findSignals({ week: { cur: {}, prev: {} }, weekFines: { wb: f }, measures, day: "2026-12-28" }).map((x) => x.text);
  assert.match(s[0], /штрафы за 7 дней 5 365 ₽ — недовоз/);
  assert.match(s[1], /перезамер больше карточки — шоколад 1,52 л \(в карточке 1,43 л\)/);
  assert.equal(s.length, 2);
});
test("вечер: только прогноз на сегодня, со временем заказов", () => {
  const t = buildEvening({ day: "2026-12-29", ordersAt: "16:40", forecast: { wb: { orders: 24, ordersRub: 60163, cancelled: 1, revenue: 25945, profit: 3531, ads: 2159 } } });
  assert.match(t, /^🌆 <b>Прогноз на сегодня, 29 декабря, вторник<\/b>\nПо заказам на 16:40/);
  assert.match(t, /заказов 24 на 60 163 ₽, уже отменено 1/);
  assert.doesNotMatch(t, /факт|ФАКТ|Обратить/);
  assert.match(buildEvening({ day: "2026-12-29", forecast: {}, late: true }), /давно не обновлялись[^]*Заказов не было/);
});

test("разделы группы: имя из сообщения о создании, повтор без имени его не затирает; ссылка на раздел", () => {
  const chat = { id: -100, type: "supergroup", title: "Партнёры" };
  const msg = (id, extra) => ({ message: { chat, message_thread_id: id, is_topic_message: true, ...extra } });
  const [g] = groupsFromUpdates([msg(12, { reply_to_message: { forum_topic_created: { name: "Краткая сводка" } } }), msg(12, {}), msg(7, {}),
    { message: { chat, message_thread_id: 99 } }]); // 99 — обычная ветка ответов, не раздел
  assert.deepEqual(g.topics, [{ id: 12, title: "Краткая сводка" }, { id: 7, title: "раздел №7" }]);
  assert.deepEqual(parseTopicLink("https://t.me/c/1234567890/12/345"), { chat: "-1001234567890", thread: 12 });
  assert.deepEqual(parseTopicLink("t.me/c/1234567890/12"), { chat: "-1001234567890", thread: 12 });
  assert.deepEqual(parseTopicLink("https://t.me/partners/12"), { chat: "@partners", thread: 12 });
  for (const x of ["https://t.me/partners", "https://evil.ru/c/1/2", ""]) assert.equal(parseTopicLink(x), null);
});
