// lib/wbMeasurements.js — перезамеры габаритов на складе WB для сводки (29.12.2026). Живой API, только чтение, в базу не пишет.
//   GET seller-analytics-api /api/analytics/v1/warehouse-measurements — замеры (проверено живьём 29.12)
//   GET …/measurement-penalties — удержания за занижение габаритов; у каб. #1 их не было, поля — по описанию
//       стороннего SDK (документация WB закрыта от автоматики), при первом удержании сверить с ЛК.
//   POST content-api /content/v2/get/cards/list — габариты карточки, чтобы видеть, больше ли замер.
// Лимит — 1 запрос в минуту на метод, поэтому удачный ответ держим 10 минут. У Ozon такого отчёта в Seller API нет.
import { getShopCredsForCabinet } from "./mpBalance.js";
import { summarizeMeasurements } from "./telegramDigest.js";

const HOST = "https://seller-analytics-api.wildberries.ru/api/analytics/v1";
const cache = new Map(); // cabinetId|from → { ts, data }

async function call(url, token, body) {
  const r = await fetch(url, {
    method: body ? "POST" : "GET", signal: AbortSignal.timeout(20000),
    headers: { Authorization: token, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`WB ${new URL(url).pathname}: HTTP ${r.status}`);
  return r.json();
}

/** Замеры и удержания с from ('YYYY-MM-DD', МСК) по сейчас; null — WB не ответил (сводка уходит с пометкой). */
export async function loadWbMeasurements(cabinetId, from) {
  const key = `${cabinetId}|${from}`, hit = cache.get(key);
  if (hit && Date.now() - hit.ts < 600000) return hit.data;
  try {
    const token = (await getShopCredsForCabinet(cabinetId)).find((s) => s.mp_code === "wb" && s.creds.token)?.creds.token;
    if (!token) throw new Error("нет ключа WB");
    const q = new URLSearchParams({ dateFrom: `${from}T00:00:00+03:00`, dateTo: new Date().toISOString(), limit: "100", offset: "0" });
    const [m, p] = await Promise.all(["warehouse-measurements", "measurement-penalties"].map((x) => call(`${HOST}/${x}?${q}`, token)));
    const measured = m.data?.reports || [], penalties = p.data?.reports || [];
    if ((m.data?.total || 0) > measured.length) console.error(`[wb-measurements] замеров ${m.data.total}, получено ${measured.length}`);
    const cards = new Map();
    for (const nm of [...new Set(measured.map((x) => x.nmId))].slice(0, 10)) {
      const c = await call("https://content-api.wildberries.ru/content/v2/get/cards/list", token,
        { settings: { filter: { textSearch: String(nm), withPhoto: -1 }, cursor: { limit: 1 } } });
      const card = (c.cards || []).find((x) => x.nmID === nm);
      if (card) cards.set(nm, { sa: card.vendorCode, dims: card.dimensions });
    }
    const data = summarizeMeasurements(measured, penalties, cards);
    cache.set(key, { ts: Date.now(), data });
    return data;
  } catch (e) {
    console.error("[wb-measurements]", e.message);
    return null;
  }
}
