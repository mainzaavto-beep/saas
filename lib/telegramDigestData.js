// lib/telegramDigestData.js — цифры утренней сводки и её отправка. Вызывать ВНУТРИ withTenant (роут уже там).
// cabinet: { cabinet_id, marketplaces, shopTax } — как из withCabinet. Базу tenant.* только читает.
import { query, tenantQuery } from "./db.js";
import { loadKpiDashboard } from "./kpiDashboardData.js";
import { computeMetrics } from "./kpiDashboard.js";
import { loadDayForecast, mskToday } from "./dayForecastData.js";
import { addDays } from "./dayForecast.js";
import { buildTotals } from "./productsSummaryData.js";
import { statusMap } from "./finItems.js";
import { buildDigest, buildEvening, findSignals, monthStart, staleSources } from "./telegramDigest.js";
import { loadWbMeasurements } from "./wbMeasurements.js";
import { patchTelegram } from "./telegramConfig.js";
import { tgCall } from "./telegramSend.js";

export const digestDay = () => addDays(mskToday(), -1);

// Реклама (41) и хранение (46) Ozon за вчера появляются в начислениях позже ночного сбора 05:15 — без них прибыль завышена.
const OZON_LATE = "хранение Ozon за вчера ещё не пришло";
export async function missingData(cabinet) {
  const mps = cabinet.marketplaces || ["wb", "ozon"];
  const runs = await query(
    `SELECT DISTINCT ON (collector) collector, status FROM jobs.collector_runs
      WHERE cabinet_id = $1 AND run_kind = 'main' AND (started_at AT TIME ZONE 'Europe/Moscow')::date = $2::date
      ORDER BY collector, started_at DESC`, [cabinet.cabinet_id, mskToday()]);
  const out = staleSources(runs, mps);
  if (mps.includes("ozon")) {
    const [r] = await tenantQuery(`SELECT count(*)::int AS n FROM tenant.ozon_accruals WHERE date = $1::date AND type_id IN (41, 46)`, [digestDay()]);
    if (!r.n) out.push(OZON_LATE);
  }
  return out;
}
export const onlyOzonLate = (missing) => missing.length === 1 && missing[0] === OZON_LATE;

const wbFines = (from, to) => tenantQuery(
  `SELECT bonus_type_name AS reason, SUM(COALESCE(penalty, 0))::float AS rub FROM tenant.wb_finance_report
    WHERE supplier_oper_name = 'Штраф' AND substr(rr_dt, 1, 10) BETWEEN $1 AND $2 GROUP BY 1`, [from, to]);

export async function loadDigest(cabinet) {
  const day = digestDay();
  const mps = cabinet.marketplaces || ["wb", "ozon"];
  const fact = async (from) => {
    const d = await loadKpiDashboard(cabinet, { from, to: day, shops: [], brands: [], cats: [], skus: [] });
    if (d.errors.length) throw new Error(`цифры не посчитались: ${d.errors.join(", ")}`); // иначе ушли бы нули
    const side = (s) => Object.fromEntries(d.platforms.map((p) => [p, computeMetrics(d[s][p])]));
    const fines = {
      wb: mps.includes("wb") ? await wbFines(from, day) : [],
      ozon: (d.cur.ozon?.costLines || []).filter((c) => c.tile === "penalties").map((c) => ({ reason: c.label, rub: -c.amount })),
    };
    return { cur: side("cur"), prev: side("prev"), fines };
  };
  const yesterday = await fact(day);
  const month = await fact(monthStart(day));
  const week = await fact(addDays(day, -6));
  const stat = await statusMap();
  const items = async (from) => (await buildTotals(cabinet, "all", from, day, false, stat)).items.filter((i) => mps.includes(i.platform));
  const measures = mps.includes("wb") ? await loadWbMeasurements(cabinet.cabinet_id, monthStart(day)) : undefined;
  const signals = findSignals({ week, items30: await items(addDays(day, -29)), itemsDay: await items(day), weekFines: week.fines, measures, day });
  const { platforms: forecast } = await loadDayForecast({ shopTax: cabinet.shopTax, marketplaces: mps, save: false, day: "yesterday" });
  return { day, text: buildDigest({ day, yesterday: yesterday.cur, month: month.cur, forecast, signals, measures,
    fines: { day: yesterday.fines, month: month.fines }, stale: await missingData(cabinet) }) };
}

export async function loadEvening(cabinet) {
  const day = mskToday();
  const mps = cabinet.marketplaces || ["wb", "ozon"];
  const { platforms: forecast } = await loadDayForecast({ shopTax: cabinet.shopTax, marketplaces: mps, save: false, day: "today" });
  // время самых старых из последних удачных сборов заказов — по нему видно, на какой час цифры
  const [r] = await query(
    `SELECT to_char(min(t) AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS at, COALESCE(min(t) < now() - interval '2 hours', true) AS late FROM (
       SELECT max(started_at) AS t FROM jobs.collector_runs
        WHERE cabinet_id = $1 AND status = 'ok' AND collector = ANY($2) AND started_at > now() - interval '2 days' GROUP BY collector) x`,
    [cabinet.cabinet_id, mps.map((m) => `${m}_orders`)]);
  return { day, text: buildEvening({ day, forecast, ordersAt: r?.at, late: r?.late }) };
}

/** kind: 'morning' | 'evening'. Метка «отправлено» у каждой своя. */
export async function sendDigest(cabinet, { kind = "morning", token, chatId, threadId, tries }) {
  const { day, text } = await (kind === "evening" ? loadEvening : loadDigest)(cabinet);
  const m = await tgCall(token, "sendMessage", { chat_id: chatId, ...(threadId ? { message_thread_id: threadId } : {}), text, parse_mode: "HTML" }, { tries });
  // m.chat.id — новый номер, если группа стала супергруппой
  await patchTelegram(cabinet.cabinet_id, { chat_id: String(m.chat.id), [kind === "evening" ? "last_evening" : "last_day"]: day, last_sent_at: new Date().toISOString() });
  return day;
}
