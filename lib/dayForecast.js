// lib/dayForecast.js — «Прогноз прибыли сегодня» по заказам (25.12.2026). Чистое ядро, без БД.
//
// Каждый заказ дня → ожидаемая прибыль:
//   E = p × (цена × доля выплаты − себестоимость − логистика продажи) + (1 − p) × средний итог невыкупа,
// где p, доля выплаты, логистика и итог невыкупа — из фактической судьбы ПРОШЛЫХ заказов (их строки
// прибыли: wb_order_costs по srid, ozon_order_costs по отправлению). Своих формул денег нет: «выплата»
// заказа = profit + cost + logistics его строк, т.е. ровно то, что канон (`wbRawProfit*`/`ozRawProfit*`)
// потом кладёт в прибыль. Налог — calcTotalTax (lib/tax.js) на ожидаемую базу (Σ cost_value_retail, как
// в каноне обеих площадок), расходы налога = база − сырая прибыль + реклама (то же тождество, что wbTax/
// ozDayProfit). Реклама — факт дня.
// Маржа (27.12.2026) = прибыль ÷ ожидаемая ВЫРУЧКА выкупленных (p × цена × доля выручки в цене прошлых продаж;
// выручка — канон площадки: WB cost_value_withdisc, Ozon cost_value_retail), как «Маржа» Главной. НЕ ÷ сумма заказов.
//
// Окна (решения 25.12.2026, бэктест окт–ноя: WB +7 %, Ozon +9 %, день ±20–30 % — шум выкупа):
//   выкуп — заказы [сегодня − BUYOUT_DAYS, сегодня − MATURE_DAYS]; деньги (доля выплаты, логистика,
//   невыкуп) — короче, [сегодня − MONEY_DAYS, сегодня − MATURE_DAYS]: смена удержаний площадки
//   (Ozon: комиссия 35 % → 50 % в авг–сент) ловится быстрее.
// Уровни (первый, где хватает истории): размер → товар → модель (карточка) → категория → кабинет.
// Модель/категория/кабинет — только если цена заказа в пределах ×PRICE_BAND от средней цены уровня
// («Инструкция видеорегистратор» за 60 ₽ в карточке регистраторов за 7–10 тыс ₽ давала выкуп 97 % вместо 52 %).
// Уже отменённый заказ — 0. Самовыкупы — вне расчёта.
import { calcTotalTax } from "./tax.js";

export const MATURE_DAYS = 14;
export const BUYOUT_DAYS = 60;
export const MONEY_DAYS = 30;
export const MIN_ORDERS = 20; // заказов уровня для выкупа
export const MIN_SOLD = 8; // продаж уровня для доли выплаты/логистики
export const MIN_UNSOLD = 8; // невыкупов уровня для их среднего итога
export const PRICE_BAND = 3; // модель/категория/кабинет — цена заказа в [avg/3, avg×3]
export const MATURE_CHECK_DAYS = 21; // снимок прогноза сверяется с фактом, когда заказам ≥ 21 дня

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const num = (x) => (x == null || x === "" ? 0 : Number(x) || 0);

/** Судьба заказа по его строкам прибыли. rows: [{isReturn, selfBuyout, profit, cost, logistics, retail, revenue}].
 *  null — самовыкуп (вне расчёта). sold — есть продажа и нет возврата. */
export function orderFate(rows) {
  rows = rows || [];
  if (rows.some((x) => num(x.selfBuyout) === 1)) return null;
  const sold = rows.some((x) => num(x.isReturn) === 0) && !rows.some((x) => num(x.isReturn) === 1);
  const val = rows.reduce((s, x) => s + num(x.profit), 0);
  if (!sold) return { sold: false, val };
  const sale = rows.filter((x) => num(x.isReturn) === 0);
  const log = rows.reduce((s, x) => s + num(x.logistics), 0);
  const cost = sale.reduce((s, x) => s + num(x.cost), 0);
  const base = sale.reduce((s, x) => s + num(x.retail), 0);
  const rev = sale.reduce((s, x) => s + num(x.revenue), 0);
  return { sold: true, val, net: val + cost + log, log, base, rev };
}

/** Ключи уровней заказа, от узкого к широкому. */
export function levelKeys(o) {
  return [
    ["size", `s|${o.sku}|${o.size || ""}`],
    ["sku", `k|${o.sku}`],
    ["model", o.model ? `m|${o.model}` : null],
    ["cat", o.cat ? `c|${o.cat}` : null],
    ["cab", "all"],
  ].filter(([, k]) => k);
}

const BANDED = new Set(["model", "cat", "cab"]);

/** Параметры по уровням из прошлых заказов. cohort: [{sku,size,model,cat,date,price,qty,rows}].
 *  today — 'YYYY-MM-DD'. Возвращает Map key → агрегаты. */
export function buildParams(cohort, today, opts = {}) {
  const mature = opts.matureDays ?? MATURE_DAYS;
  const bFrom = addDays(today, -(opts.buyoutDays ?? BUYOUT_DAYS));
  const mFrom = addDays(today, -(opts.moneyDays ?? MONEY_DAYS));
  const to = addDays(today, -mature);
  const P = new Map();
  const get = (k) => {
    let a = P.get(k);
    if (!a) P.set(k, (a = { n: 0, s: 0, pSum: 0, qSum: 0, mS: 0, mNet: 0, mPrice: 0, mLog: 0, mBase: 0, mRev: 0, mU: 0, mUn: 0 }));
    return a;
  };
  for (const o of cohort) {
    if (!o.date || o.date < bFrom || o.date > to) continue;
    const f = orderFate(o.rows);
    if (!f) continue;
    const money = o.date >= mFrom;
    for (const [, k] of levelKeys(o)) {
      const a = get(k);
      a.n += 1; a.pSum += num(o.price); a.qSum += Math.max(1, num(o.qty));
      if (f.sold) a.s += 1;
      if (!money) continue;
      if (f.sold) { a.mS += 1; a.mNet += f.net; a.mPrice += num(o.price); a.mLog += f.log; a.mBase += f.base; a.mRev += f.rev; }
      else { a.mUn += 1; a.mU += f.val; }
    }
  }
  return P;
}

function pick(o, P, kinds, enough) {
  const unit = num(o.price) / Math.max(1, num(o.qty));
  for (const [kind, k] of levelKeys(o)) {
    if (!kinds.includes(kind)) continue;
    const a = P.get(k);
    if (!a || !enough(a)) continue;
    if (BANDED.has(kind) && kind !== "cab") {
      const avg = a.pSum / a.qSum;
      if (!(avg > 0) || unit < avg / PRICE_BAND || unit > avg * PRICE_BAND) continue;
    }
    return { kind, a };
  }
  return null;
}

/** Прогноз одного заказа. o: {sku,size,model,cat,price,qty,cost,cancelled}. cost — себестоимость штуки на сегодня.
 *  null — для заказа нет истории даже на уровне кабинета. */
export function forecastOrder(o, P) {
  if (o.cancelled) return { cancelled: true, p: 0, expected: 0, variance: 0, base: 0, revenue: 0, level: null };
  const ALL = ["size", "sku", "model", "cat", "cab"];
  const pb = pick(o, P, ALL, (a) => a.n >= MIN_ORDERS);
  const pm = pick(o, P, ALL.slice(1), (a) => a.mS >= MIN_SOLD);
  const pu = pick(o, P, ALL.slice(1), (a) => a.mUn >= MIN_UNSOLD);
  if (!pb || !pm || !pu) return null;
  const p = pb.a.s / pb.a.n;
  const rate = pm.a.mPrice > 0 ? pm.a.mNet / pm.a.mPrice : 0;
  const baseRate = pm.a.mPrice > 0 ? pm.a.mBase / pm.a.mPrice : 0;
  const revRate = pm.a.mPrice > 0 ? pm.a.mRev / pm.a.mPrice : 0;
  const F = pm.a.mLog / pm.a.mS;
  const U = pu.a.mU / pu.a.mUn;
  const price = num(o.price);
  const cost = num(o.cost) * Math.max(1, num(o.qty));
  const ifSold = price * rate - cost - F;
  return {
    cancelled: false,
    p,
    ifSold: r2(ifSold),
    ifUnsold: r2(U),
    expected: p * ifSold + (1 - p) * U,
    variance: p * (1 - p) * (ifSold - U) ** 2,
    base: p * price * baseRate, // ожидаемая налоговая база (Σ cost_value_retail)
    revenue: p * price * revRate, // ожидаемая выручка (канон площадки)
    level: { buyout: pb.kind, money: pm.kind, unsold: pu.kind },
    noCost: !(num(o.cost) > 0),
  };
}

/** Маржа, % (как на Главной: прибыль ÷ выручка × 100). Выручки нет → null. */
export function marginPct(profit, revenue) {
  return revenue > 0 ? r2((100 * profit) / revenue) : null;
}

/** Прогноз дня по площадке. orders — заказы сегодня, P — buildParams, ads — реклама дня, taxMode — режим магазина. */
export function forecastPlatform({ orders, P, ads = 0, taxMode = null }) {
  let raw = 0, variance = 0, base = 0, revenue = 0, n = 0, cancelled = 0, sum = 0, cancelledSum = 0, noHistory = 0;
  const items = [];
  for (const o of orders) {
    const f = forecastOrder(o, P);
    n += 1;
    // сумма заказов — без отменённых, как «Заказы, ₽» на Главной (wbOrderRubByDay); отменённые — отдельно
    if (o.cancelled) cancelledSum += num(o.price); else sum += num(o.price);
    if (!f) { noHistory += 1; items.push({ ...o, forecast: null }); continue; }
    if (f.cancelled) cancelled += 1;
    raw += f.expected; variance += f.variance; base += f.base; revenue += f.revenue;
    items.push({ ...o, forecast: { ...f, expected: r2(f.expected) } });
  }
  const adsN = num(ads);
  const tax = base > 0 ? calcTotalTax(taxMode, base, Math.max(0, base - raw) + adsN).total : 0;
  const profit = r2(raw - tax - adsN);
  return {
    orders: n, cancelled, noHistory, ordersRub: r2(sum), cancelledRub: r2(cancelledSum),
    raw: r2(raw), tax: r2(tax), ads: r2(adsN), profit, revenue: r2(revenue), margin: marginPct(profit, revenue),
    sd: r2(Math.sqrt(variance)), items,
  };
}

/** Самопроверка по снимкам: snaps [{date, raw}] и факт facts {date: Σ итог тех же заказов}.
 *  Только снимки, чьим заказам ≥ MATURE_CHECK_DAYS. bias = Σпрогноз/Σфакт − 1 (null — мало дней). */
export function calibration(snaps, facts, today, minDays = 7) {
  const lim = addDays(today, -MATURE_CHECK_DAYS);
  const ok = snaps.filter((s) => s.date <= lim && facts[s.date] != null);
  const f = ok.reduce((s, x) => s + num(x.raw), 0);
  const a = ok.reduce((s, x) => s + num(facts[x.date]), 0);
  return { days: ok.length, need: minDays, forecast: r2(f), fact: r2(a), bias: ok.length >= minDays && a > 0 ? f / a - 1 : null };
}

/** День расчёта из ?day=: 'yesterday' — вчера, всё остальное — сегодня. today — 'YYYY-MM-DD' по Москве. */
export function forecastDay(param, today) {
  return param === "yesterday" ? addDays(today, -1) : today;
}

export function addDays(d, n) {
  const t = new Date(d + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
