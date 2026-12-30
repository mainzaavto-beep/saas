// lib/telegramDigest.js — текст утренней сводки для Telegram (29.12.2026). Чистые функции, без БД и сети.
// Спека docs/superpowers/specs/2026-12-29-telegram-digest-design.md. Цифры приходят готовыми из канона
// (loadKpiDashboard/computeMetrics, loadDayForecast) — здесь только сложение площадок и вид.
const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const DAYS = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
const NAMES = { wb: "WB", ozon: "Ozon" };

const num = (x) => Number(x) || 0;
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function fmtInt(x) {
  const n = Math.round(num(x));
  return (n < 0 ? "−" : "") + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}
const rub = (x) => `${fmtInt(x)} ₽`;
export function fmtPct(part, whole) {
  if (!(num(whole) > 0)) return "—";
  const v = Math.round((1000 * num(part)) / num(whole)) / 10;
  return `${v < 0 ? "−" : ""}${String(Math.abs(v)).replace(".", ",")} %`;
}

/** Период блока «месяц» по вчерашнему дню: 1-го числа вчера — конец прошлого месяца, он и показывается целиком. */
export const monthStart = (yesterday) => `${yesterday.slice(0, 7)}-01`;

const ORDER = ["wb", "ozon"];
const present = (m) => ORDER.filter((k) => m?.[k]);
const sum = (list, k) => list.reduce((s, x) => s + num(x[k]), 0);

const vol = (x) => `${String(Math.round(num(x) * 100) / 100).replace(".", ",")} л`;
const mskDate = (iso) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" });

/** Ответы WB → [{ date (МСК), label, volume, cardVolume }] и удержания [{ date, label, rub, over }]. cards: nmId → { sa, dims }. */
export function summarizeMeasurements(measured, penalties, cards = new Map()) {
  const name = (x) => cards.get(x.nmId)?.sa || `${x.subjectName || "товар"} ${x.nmId}`;
  return {
    items: measured.map((x) => {
      const d = cards.get(x.nmId)?.dims;
      return { date: mskDate(x.dt), label: name(x), volume: num(x.volume), cardVolume: d ? (num(d.width) * num(d.height) * num(d.length)) / 1000 : null };
    }),
    penalties: penalties.filter((x) => x.isValid !== false && x.dtBonus) // false — WB отменил замер
      .map((x) => ({ date: mskDate(x.dtBonus), label: name(x), rub: num(x.penaltyAmount) - num(x.reversalAmount), over: num(x.prcOver) })),
  };
}
const measureText = (i) => `${esc(i.label)} ${vol(i.volume)}${i.cardVolume ? ` (в карточке ${vol(i.cardVolume)})` : ""}`;
function measureLines(ms, from, to) {
  if (!ms) return ["• перезамеры: WB не ответил"];
  const inside = (x) => x.date >= from && x.date <= to;
  const items = ms.items.filter(inside), pen = ms.penalties.filter(inside);
  const more = (n) => (n > 3 ? ` и ещё ${n - 3}` : "");
  const out = [`• перезамеры: ${items.length ? `${items.length} — ${items.slice(0, 3).map(measureText).join(", ")}${more(items.length)}` : "нет"}`];
  if (pen.length) out.push(`• удержания за габариты: ${rub(sum(pen, "rub"))} — ${pen.slice(0, 3).map((x) => esc(x.label)).join(", ")}${more(pen.length)}`);
  return out;
}

/** Штрафы по причинам: строки [{ reason, rub }] → «недовоз по поставке 5 135 ₽, …»; номер поставки в сводке месяца не нужен. */
export function fineReasons(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const k = String(r.reason || "без причины").replace(/^Сторно\. /, "").replace(/^Штраф( МП\.| за)? /, "").replace(/, поставка \d+$/, "");
    by.set(k, (by.get(k) || 0) + num(r.rub));
  }
  return [...by].filter(([, v]) => Math.abs(v) >= 0.5).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${esc(k.charAt(0).toLowerCase() + k.slice(1))} ${rub(v)}`);
}

/** fines: { wb: [{reason, rub}], ozon: [...] } за тот же период; measures — summarizeMeasurements() либо null; from/to — период. */
function factBlock(m, { fines = {}, measures, from, to } = {}) {
  const row = (name, p, k) => [
    `<b>${name}: прибыль ${rub(p.profit)}</b> · маржа ${fmtPct(p.profit, p.revenue)}`,
    `• заказы ${fmtInt(p.ordered)} шт · ${rub(p.orderRub)}`,
    `• продажи ${fmtInt(p.sold)} шт · ${rub(p.revenue)}`,
    `• реклама ${rub(p.ads)} · ДРР ${fmtPct(p.ads, p.orderRub)}`,
    `• штрафы ${rub(p.penalties)}${num(p.penalties) && fineReasons(fines[k]).length ? `: ${fineReasons(fines[k]).join(", ")}` : ""}`,
    ...(k === "wb" && measures !== undefined ? measureLines(measures, from, to) : []),
  ];
  const ks = present(m), list = ks.map((k) => m[k]);
  const out = ks.flatMap((k) => row(NAMES[k], m[k], k));
  if (ks.length > 1) out.push(`<b>Всего: прибыль ${rub(sum(list, "profit"))}</b> · маржа ${fmtPct(sum(list, "profit"), sum(list, "revenue"))}`,
    `• заказы ${rub(sum(list, "orderRub"))} · продажи ${rub(sum(list, "revenue"))} · реклама ${rub(sum(list, "ads"))} · штрафы ${rub(sum(list, "penalties"))}`);
  return out;
}

function forecastBlock(f, withRub = false) {
  const ks = present(f), list = ks.map((k) => f[k]);
  if (!sum(list, "orders")) return ["Заказов не было"];
  const out = ks.flatMap((k) => {
    const p = f[k];
    return [`<b>${NAMES[k]}: прибыль ≈ ${rub(p.profit)}</b> · маржа ${fmtPct(p.profit, p.revenue)}`,
      `• заказов ${fmtInt(p.orders)}${withRub ? ` на ${rub(p.ordersRub)}` : ""}${p.cancelled ? `, уже отменено ${fmtInt(p.cancelled)}` : ""} · выкупят ≈ на ${rub(p.revenue)}`,
      `• реклама ${rub(p.ads)}`];
  });
  if (ks.length > 1) out.push(`<b>Всего: прибыль ≈ ${rub(sum(list, "profit"))}</b> · маржа ${fmtPct(sum(list, "profit"), sum(list, "revenue"))}`);
  return out;
}

// Пороги раздела «Обратить внимание». Неделя — 7 дней по вчера против 7 дней до них; товары — 30 дней по вчера.
export const RULES = { profitDrop: 3000, profitShare: 0.3, adsGrowth: 1.5, adsMin: 2000, ordersDrop: 0.2, ordersMin: 20, itemLoss: 1000, itemSold: 5, itemsTop: 3, idleAds: 500, fines: 500, volumeOver: 1.05 };

/** Сигналы: [{ rub, text }] от самого дорогого.
 *  week: { cur: {wb,ozon}, prev: {wb,ozon} } — computeMetrics; items30/itemsDay — строки «Сводки по товарам».
 *  Убыточный товар берётся только с ≥ itemSold продажами: у свежего товара заказы ещё не выкуплены, минус там ничего не значит. */
export function findSignals({ week, items30 = [], itemsDay = [], weekFines = {}, measures = null, day = "" }) {
  const out = [];
  for (const k of ORDER) {
    const total = sum(weekFines[k] || [], "rub");
    if (total >= RULES.fines) out.push({ rub: total, text: `<b>${NAMES[k]}</b>: штрафы за 7 дней ${rub(total)} — ${fineReasons(weekFines[k]).join(", ")}` });
  }
  for (const i of measures?.items || []) if (i.date >= day && i.cardVolume && i.volume >= RULES.volumeOver * i.cardVolume)
    out.push({ rub: 0, text: `<b>WB</b>: перезамер больше карточки — ${measureText(i)}, проверьте габариты` });
  for (const k of present(week?.cur)) {
    const c = week.cur[k], p = week.prev?.[k];
    if (!p) continue;
    const drop = num(p.profit) - num(c.profit);
    const fell = drop >= RULES.profitDrop && drop >= RULES.profitShare * Math.abs(num(p.profit));
    if (fell || num(c.profit) <= -RULES.profitDrop) {
      const why = num(c.ads) >= RULES.adsMin && num(c.ads) >= RULES.adsGrowth * num(p.ads) ? `; реклама ${rub(c.ads)} против ${rub(p.ads)}` : "";
      // заказы резко выросли — реклама уже списана, а выкупов по ним ещё нет: минус частично временный
      const lag = num(c.ordered) >= RULES.ordersMin && num(c.ordered) >= RULES.adsGrowth * num(p.ordered) ? `; заказов ${fmtInt(c.ordered)} против ${fmtInt(p.ordered)}, часть ещё не выкуплена` : "";
      out.push({ rub: Math.max(drop, -num(c.profit)), text: `<b>${NAMES[k]}</b>: за 7 дней ${num(c.profit) < 0 ? "убыток" : "прибыль"} ${rub(Math.abs(num(c.profit)))}, неделей раньше ${num(p.profit) < 0 ? "убыток" : "прибыль"} ${rub(Math.abs(num(p.profit)))}${why}${lag}` });
    }
    if (num(p.ordered) >= RULES.ordersMin && num(c.ordered) <= (1 - RULES.ordersDrop) * num(p.ordered))
      out.push({ rub: num(p.orderRub) - num(c.orderRub), text: `<b>${NAMES[k]}</b>: заказов за 7 дней ${fmtInt(c.ordered)}, неделей раньше ${fmtInt(p.ordered)}` });
  }
  const label = (it) => esc(it.sa || it.name || it.nm);
  const losers = items30.filter((i) => num(i.sold) >= RULES.itemSold && num(i.profit) <= -RULES.itemLoss)
    .sort((a, b) => num(a.profit) - num(b.profit)).slice(0, RULES.itemsTop);
  for (const i of losers) out.push({ rub: -num(i.profit), text: `<b>${NAMES[i.platform]}</b>, ${label(i)}: за 30 дней убыток ${rub(-num(i.profit))} (продано ${fmtInt(i.sold)}, реклама ${rub(i.adSpend)})` });
  for (const k of ORDER) {
    const idle = itemsDay.filter((i) => i.platform === k && !num(i.ordered) && num(i.adSpend) > 0).sort((a, b) => num(b.adSpend) - num(a.adSpend));
    const total = sum(idle, "adSpend");
    if (total >= RULES.idleAds) out.push({ rub: total, text: `<b>${NAMES[k]}</b>: вчера ${rub(total)} рекламы на товары без единого заказа — ${idle.slice(0, 2).map((i) => `${label(i)} ${rub(i.adSpend)}`).join(", ")}${idle.length > 2 ? ` и ещё ${idle.length - 2}` : ""}` });
  }
  return out.sort((a, b) => b.rub - a.rub);
}

/** day — вчера 'YYYY-MM-DD'; yesterday/month — computeMetrics по площадкам; forecast — loadDayForecast().platforms; signals — findSignals(). */
export function buildDigest({ day, yesterday, forecast, month, signals = [], stale = [], fines = {}, measures }) {
  const d = new Date(`${day}T00:00:00Z`);
  const dd = d.getUTCDate(), mm = d.getUTCMonth();
  const out = [`📊 <b>Сводка за ${dd} ${MONTHS_GEN[mm]}, ${DAYS[d.getUTCDay()]}</b>`];
  if (stale.length) out.push(`⚠️ Данные неполные: ${esc(stale.join(", "))}`);
  out.push("", "❗️ <b>Обратить внимание</b>", ...(signals.length ? signals.map((s, i) => `${i + 1}) ${s.text}`) : ["Тревожных сигналов нет"]));
  out.push("", "<b>━ 1. ВЧЕРА, ФАКТ</b>", ...factBlock(yesterday, { fines: fines.day, measures, from: day, to: day }));
  out.push("", "<b>━ 2. ПРОГНОЗ ПО ВЧЕРАШНИМ ЗАКАЗАМ</b>", ...forecastBlock(forecast));
  out.push("", `<b>━ 3. ${MONTHS[mm].toUpperCase()}, ${dd === 1 ? "1" : `1–${dd}`}</b>`, ...factBlock(month, { fines: fines.month, measures, from: monthStart(day), to: day }));
  return out.join("\n");
}

/** Вечер: только прогноз по заказам текущего дня. ordersAt — «ЧЧ:ММ» последнего сбора заказов, late — он старше 2 часов. */
export function buildEvening({ day, forecast, ordersAt, late = false }) {
  const d = new Date(`${day}T00:00:00Z`);
  return [`🌆 <b>Прогноз на сегодня, ${d.getUTCDate()} ${MONTHS_GEN[d.getUTCMonth()]}, ${DAYS[d.getUTCDay()]}</b>`,
    `${late ? "⚠️ Заказы давно не обновлялись, данные" : "По заказам"} на ${ordersAt || "—"}`, "", ...forecastBlock(forecast, true)].join("\n");
}

// Сборщики, без которых цифры сводки неполны (последний прогон main за сегодня обязан быть ok).
export const REQUIRED = {
  wb_orders: "заказы WB", wb_finance: "финансы WB", wb_order_costs: "прибыль WB", wb_ads: "реклама WB",
  ozon_orders: "заказы Ozon", ozon_accruals: "начисления Ozon", ozon_order_costs: "прибыль Ozon", ozon_efficiency: "реклама Ozon",
};
/** rows: [{ collector, status }] — последний прогон каждого сборщика за сегодня. */
export function staleSources(rows, marketplaces = ["wb", "ozon"]) {
  const st = new Map(rows.map((r) => [r.collector, r.status]));
  return Object.entries(REQUIRED).filter(([k]) => marketplaces.includes(k.split("_")[0]) && st.get(k) !== "ok").map(([, v]) => v);
}

/** Куда может писать бот, из ответа getUpdates: группы/каналы, где он состоит, и увиденные разделы (темы) групп.
 *  [{ id, title, topics: [{ id, title }] }]. Списка разделов у Bot API нет: раздел виден, только если в нём написали боту. */
export function groupsFromUpdates(updates) {
  const out = new Map();
  for (const u of updates || []) {
    const msg = u.message || u.channel_post, c = (u.my_chat_member || msg)?.chat;
    if (!c || !["group", "supergroup", "channel"].includes(c.type)) continue;
    const id = String(c.id);
    if (["left", "kicked"].includes(u.my_chat_member?.new_chat_member?.status) || msg?.migrate_to_chat_id) { out.delete(id); continue; }
    if (!out.has(id)) out.set(id, { id, title: c.title || id, topics: new Map() });
    const g = out.get(id), t = msg?.message_thread_id;
    if (c.title) g.title = c.title;
    if (t && (msg.is_topic_message || msg.forum_topic_created)) {
      const name = msg.forum_topic_edited?.name || msg.forum_topic_created?.name || msg.reply_to_message?.forum_topic_created?.name;
      if (name || !g.topics.has(t)) g.topics.set(t, name || `раздел №${t}`);
    }
  }
  return [...out.values()].map((g) => ({ id: g.id, title: g.title, topics: [...g.topics].map(([id, title]) => ({ id, title })) }));
}
/** Ссылка на раздел или сообщение в нём → { chat, thread }: t.me/c/<группа>/<раздел>[/<сообщение>] либо t.me/<имя>/<раздел>[/…]. */
export function parseTopicLink(link) {
  const m = String(link || "").trim().match(/^(?:https?:\/\/)?t\.me\/(?:c\/(\d+)|([A-Za-z]\w{3,}))\/(\d+)(?:\/\d+)?(?:\?.*)?$/);
  return m ? { chat: m[1] ? `-100${m[1]}` : `@${m[2]}`, thread: Number(m[3]) } : null;
}
export const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
