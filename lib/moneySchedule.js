// lib/moneySchedule.js — «График» денег по товарам (16.11.2026, Финансы → Деньги → «График»): сетка на 6 месяцев
// «товар × даты», как «Производственный план», но в рублях — когда платим за товар и когда за него вернутся деньги.
// Чистые функции без БД; данные — lib/moneyScheduleData.js, роут money-schedule.
//
// ПЛАТЕЖИ (уходят):
//  1. Оплаты и логистика заказов из платёжного календаря — строки tenant.dds_movements с source_ref
//     order:<id>:pay:<pid> и order:<id>:ship:<sid>:cargo|ff (planned и paid) — СУММА ТА ЖЕ, что в календаре, она
//     только раскладывается по позициям заказа: предоплата/доплата — по сумме позиции в ¥ (qty × цена), «прочее» и
//     логистика отправки — по весу, иначе по штукам (как lib/purchaseOrders.js calcOrder). Σ по сетке = Σ календаря;
//     не на что разложить — строка «не разнесено» заказа, сумма не теряется.
//  2. Доплата, ещё не внесённая в оплаты заказа: (сумма заказа ¥ − все оплаты товара ¥) × плановый курс, по позициям
//     на дату конца производства позиции (расчёт «Товаров в закупке»). Оценка — в календаре её нет.
//  3. Партии производственного плана (ещё не заказаны): шт × средняя цена товара в прошлых заказах (товар + прочее,
//     без логистики), на дату производства. Оценка; товара нет в заказах — партия без денег (missing).
// ПОСТУПЛЕНИЯ (приходят) — прогноз: каждая партия (часть позиции заказа или партия плана) после приезда продаётся
// равномерно за «дней продажи» товара, деньги за проданное приходят через PAYOUT_LAG_DAYS; ₽ к получению за штуку и
// дни продажи задаются по товару (tenant.money_schedule_products). Уже прошедшие дни выплат не показываются
// (считаются полученными). Партии продаются параллельно, текущий остаток на площадках не учитывается.
import { allocate } from "./purchaseOrders.js";
import { addDays, todayMsk, normLabel, compareSizes, isoOf } from "./purchaseItems.js";
import { planColumns, bucketOf } from "./productionPlan.js";

export const MONEY_MODES = ["out", "in", "all"];
export const MONEY_MODE_LABELS = { out: "Платежи", in: "Поступления", all: "Общий" };
export const PAYOUT_LAG_DAYS = 14;    // продажа → деньги на счёте (выплаты WB раз в неделю, Ozon два раза в месяц)
export const SELL_DAYS_DEFAULT = 60;  // за сколько дней распродаётся партия, если не задано
export const SELL_DAYS_MAX = 365;
export const UNIT_PAYOUT_MAX = 10000000;

const PAY_WHAT = { prepay: "Предоплата поставщику", balance: "Доплата поставщику", other: "Прочие расходы заказа" };
const SHIP_WHAT = { cargo: "Логистика до МСК", ff: "Логистика МСК→ФФ" };
export const REMAINING_WHAT = "Доплата поставщику — ещё не внесена в оплаты заказа";
export const PLAN_PAY_WHAT = "Оплата партии плана (по цене прошлых заказов)";
export const INFLOW_WHAT = "Деньги с площадок за проданное (прогноз)";

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const PAY_RE = /^order:(\d+):pay:(\d+)$/;
const SHIP_RE = /^order:(\d+):ship:(\d+):(cargo|ff)$/;

export const sellDaysOf = (s) => {
  const n = Math.round(num(s?.sell_days));
  return n >= 1 ? Math.min(SELL_DAYS_MAX, n) : SELL_DAYS_DEFAULT;
};

// Запись сетки: товар (тот же ключ, что в производственном плане) + размер + сумма + дата.
function moneyEntry(meta, extra) {
  return {
    groupKey: meta.groupKey, groupLabel: meta.groupLabel, label: meta.label, variant: meta.variant || "",
    supplier: meta.supplier || null, orderId: meta.orderId ?? null, orderNo: meta.orderNo ?? null, source: meta.source || "order",
    ...extra,
  };
}

// Строки, которые не на что разложить (заказ удалён / у отправки нет строк) — отдельный «товар» заказа.
function unallocatedMeta(orderId, b) {
  const no = b?.order?.order_no;
  return { groupKey: `x:order:${orderId}`, groupLabel: `Заказ ${no ? `№${no}` : `#${orderId}`}${b ? "" : " (удалён)"} — не разнесено по товарам`,
    label: "не разнесено", variant: "", supplier: b?.order?.supplier || null, orderId, orderNo: no || null, source: "order" };
}

const byCny = (amount, lines) =>
  allocate(amount, lines.map((l) => ({ key: Number(l.id), qty: l.qty, weight: l.price_cny }))).byKey;

// Платежи по заказам: строки календаря (раскладка по позициям) + не внесённая доплата (оценка).
// bundles — loadAllBundles (с calc), rows — buildItems(bundles).rows, movements — строки dds_movements заказов.
export function orderOutflows({ bundles = [], rows = [], movements = [] } = {}) {
  const meta = new Map(rows.map((r) => [Number(r.lineId), { ...r, source: "order" }]));
  const byOrder = new Map(bundles.map((b) => [Number(b.order.id), b]));
  const out = [];
  for (const m of movements) {
    const ref = String(m.source_ref || "");
    const pm = ref.match(PAY_RE), sm = pm ? null : ref.match(SHIP_RE);
    if (!pm && !sm) continue;
    const orderId = Number((pm || sm)[1]);
    const b = byOrder.get(orderId);
    const amount = num(m.amount);
    const base = { flow: "out", date: isoOf(m.date), done: m.status === "paid", estimate: false, ref };
    let shares = null, what;
    if (pm) {
      const pay = b?.payments?.find((p) => Number(p.id) === Number(pm[2]));
      what = PAY_WHAT[pay?.kind] || "Оплата по заказу";
      if (b && pay) {
        shares = pay.kind === "other"
          ? allocate(amount, b.lines.map((l) => ({ key: Number(l.id), qty: l.qty, weight: l.weight_kg }))).byKey
          : byCny(amount, b.lines);
      }
    } else {
      what = SHIP_WHAT[sm[3]];
      if (b) {
        const lineById = new Map(b.lines.map((l) => [Number(l.id), l]));
        const sl = (b.shipmentLines || []).filter((x) => Number(x.shipment_id) === Number(sm[2]) && lineById.has(Number(x.line_id)));
        shares = allocate(amount, sl.map((x) => ({ key: Number(x.line_id), qty: x.qty_shipped, weight: lineById.get(Number(x.line_id)).weight_kg }))).byKey;
      }
    }
    const parts = shares ? [...shares].filter(([id]) => meta.has(id)) : [];
    if (!parts.length) {
      out.push(moneyEntry(unallocatedMeta(orderId, b), { ...base, id: `${ref}:x`, amount, what }));
      continue;
    }
    for (const [lineId, a] of parts) out.push(moneyEntry(meta.get(lineId), { ...base, id: `${ref}:${lineId}`, amount: a, what, lineId }));
  }
  for (const b of bundles) {
    if (b.order.status === "closed") continue;
    const rate = num(b.order.rate_cny), rest = num(b.calc?.remainingCny);
    if (!(rest > 0) || !(rate > 0)) continue;
    for (const [lineId, a] of byCny(rest * rate, b.lines)) {
      const r = meta.get(lineId);
      if (!r || !(a > 0)) continue;
      out.push(moneyEntry(r, { flow: "out", id: `rest:${b.order.id}:${lineId}`, amount: a, date: r.prodDt || null, done: false,
        estimate: true, what: REMAINING_WHAT, lineId }));
    }
  }
  return out;
}

// Средняя цена товара в заказах, ₽/шт: товар по эффективному курсу + прочие расходы заказа (без логистики — она
// известна только у отправленного). Ключ — товар (groupKey).
export function unitCostByGroup(bundles = [], rows = []) {
  const meta = new Map(rows.map((r) => [Number(r.lineId), r]));
  const acc = new Map();
  for (const b of bundles) {
    for (const l of b.calc?.lines || []) {
      const g = meta.get(Number(l.id))?.groupKey;
      const unit = num(l.goodsUnit) + num(l.otherUnit);
      if (!g || !(l.qty > 0) || !(unit > 0)) continue;
      const a = acc.get(g) || { sum: 0, qty: 0 };
      a.sum += unit * l.qty; a.qty += l.qty;
      acc.set(g, a);
    }
  }
  return new Map([...acc].map(([g, a]) => [g, a.sum / a.qty]));
}

// Платежи за партии производственного плана (planEntries из lib/productionPlan.js) — оценка по цене прошлых заказов.
export function planOutflows(planEntries = [], unitCost = new Map()) {
  const out = [], missing = [];
  for (const e of planEntries) {
    if (!(e.qty > 0)) continue;
    const u = unitCost.get(e.groupKey);
    if (!(u > 0)) { missing.push({ id: e.id, label: e.label, variant: e.variant || "", qty: e.qty }); continue; }
    out.push(moneyEntry({ ...e, source: "plan" }, { flow: "out", id: `plan:${e.planId ?? e.id}`, amount: e.qty * u, unitCost: u,
      date: e.prodDt || null, done: false, estimate: true, what: PLAN_PAY_WHAT, planId: e.planId ?? null }));
  }
  return { entries: out, missing };
}

// Прогноз поступлений: qtyEntries — записи производственного плана (orderEntries + planEntries: товар, размер, шт,
// дата приезда), settings — { [groupKey]: { unit_payout, sell_days } }. Партия продаётся равномерно sell_days дней с
// даты приезда, деньги за день продаж приходят через PAYOUT_LAG_DAYS. Записи — по дню выплаты; уже прошедшие
// дни не попадают (деньги считаются полученными). noPrice — товары с партиями, но без ₽/шт.
export function inflowEntries(qtyEntries = [], settings = {}, { today = todayMsk(), lag = PAYOUT_LAG_DAYS } = {}) {
  const out = [];
  const noPrice = new Map();
  for (const e of qtyEntries) {
    if (!(e.qty > 0) || !e.deliveryDt) continue;
    const s = settings[e.groupKey];
    const unit = num(s?.unit_payout);
    if (!(unit > 0)) {
      const n = noPrice.get(e.groupKey) || { key: e.groupKey, label: e.groupLabel, qty: 0 };
      n.qty += e.qty; noPrice.set(e.groupKey, n);
      continue;
    }
    const days = sellDaysOf(s);
    const perDay = (e.qty * unit) / days;
    for (let i = 0; i < days; i++) {
      const pay = addDays(e.deliveryDt, i + lag);
      if (pay < today) continue;
      out.push(moneyEntry(e, { flow: "in", id: `in:${e.id}:${i}`, parent: e.id, amount: perDay, date: pay, done: false, estimate: true,
        what: INFLOW_WHAT, qty: e.qty / days, deliveryDt: e.deliveryDt, status: e.status }));
    }
  }
  return { entries: out, noPrice: [...noPrice.values()] };
}

const newCell = () => ({ out: 0, outPaid: 0, outEst: 0, in: 0, entries: [] });
const newSum = () => ({ out: 0, outPaid: 0, outEst: 0, in: 0, net: 0 });
function addCell(cells, key, e, keep) {
  const c = cells[key] || (cells[key] = newCell());
  if (e.flow === "in") c.in += e.amount;
  else { c.out += e.amount; if (e.done) c.outPaid += e.amount; if (e.estimate) c.outEst += e.amount; }
  if (keep) c.entries.push(e);
}
function bump(o, e) {
  if (e.flow === "in") { o.in += e.amount; o.net += e.amount; }
  else { o.out += e.amount; o.net -= e.amount; if (e.done) o.outPaid += e.amount; if (e.estimate) o.outEst += e.amount; }
}

// Сетка: записи (платежи и поступления, после фильтров — на клиенте) → колонки дат (как в производственном плане:
// дни / недели / месяцы, «Просрочено» — неоплаченное с датой в прошлом, «Позже» — дальше горизонта) + строки
// «товар → размеры» + итоги + сальдо нарастающим по колонкам. mode: 'out' | 'in' | 'all'. Оплаченное раньше начала
// сетки не показывается (hidden.before); showDone=false скрывает и оплаченное в сетке (hidden.paid).
export function buildMoneyGrid(entries = [], { mode = "all", scale = "week", today = todayMsk(), showDone = true } = {}) {
  const flows = mode === "all" ? ["out", "in"] : [mode];
  const groups = new Map();
  const totals = { ...newSum(), late: 0, cells: {} };
  const hidden = { paid: 0, before: 0, noDate: 0 };
  let hasLate = false, hasLater = false;
  for (const e of entries) {
    if (!flows.includes(e.flow) || !(e.amount > 0)) continue;
    if (!e.date) { hidden.noDate += e.amount; continue; }
    if (e.done && !showDone) { hidden.paid += e.amount; continue; }
    const col = bucketOf(e.date, e.done, { today, scale });
    if (!col) { hidden.before += e.amount; continue; }
    if (col === "late") { hasLate = true; totals.late += e.amount; }
    if (col === "later") hasLater = true;
    let g = groups.get(e.groupKey);
    if (!g) {
      g = { key: e.groupKey, label: e.groupLabel, labels: [], suppliers: [], ...newSum(), cells: {}, sizes: new Map() };
      groups.set(e.groupKey, g);
    }
    const nl = normLabel(e.label);
    if (!g.labels.includes(nl)) g.labels.push(nl);
    if (e.supplier && !g.suppliers.includes(e.supplier)) g.suppliers.push(e.supplier);
    const sk = normLabel(e.variant);
    let s = g.sizes.get(sk);
    if (!s) { s = { key: sk, variant: String(e.variant ?? "").trim(), ...newSum(), cells: {} }; g.sizes.set(sk, s); }
    bump(g, e); bump(s, e); bump(totals, e);
    addCell(g.cells, col, e, true);
    addCell(s.cells, col, e, true);
    addCell(totals.cells, col, e, false);
  }
  const columns = planColumns(today, scale);
  if (hasLate) columns.unshift({ key: "late", label: "Просрочено" });
  if (hasLater) columns.push({ key: "later", label: "Позже" });
  // Сальдо нарастающим: поступления − платежи с первой колонки по текущую (без начального остатка счетов).
  const running = {};
  let acc = 0;
  for (const c of columns) {
    const x = totals.cells[c.key];
    if (x) acc += x.in - x.out;
    running[c.key] = acc;
  }
  const list = [...groups.values()]
    .map((g) => ({ ...g, sizes: [...g.sizes.values()].sort((a, b) => compareSizes(a.variant, b.variant)) }))
    .sort((a, b) => Number(a.key.startsWith("x:")) - Number(b.key.startsWith("x:")) || a.label.localeCompare(b.label, "ru") || a.key.localeCompare(b.key));
  return { columns, groups: list, totals, running, hidden, mode, scale, today };
}

// Настройки товара: ₽ к получению за штуку (null — сбросить) и дни продажи партии.
export function validateProductInput(raw) {
  const key = String(raw?.key ?? "");
  if (!/^(a:\d{1,18}|l:.{1,200})$/.test(key)) return { ok: false, error: "неверный ключ товара" };
  let unit = raw?.unit_payout;
  if (unit === "" || unit == null) unit = null;
  else {
    unit = Number(String(unit).replace(/\s/g, "").replace(",", "."));
    if (!Number.isFinite(unit) || unit < 0 || unit > UNIT_PAYOUT_MAX) return { ok: false, error: "₽ за штуку — число от 0" };
    unit = Math.round(unit * 100) / 100;
  }
  let days = raw?.sell_days;
  if (days === "" || days == null) days = null;
  else {
    days = Number(days);
    if (!Number.isInteger(days) || days < 1 || days > SELL_DAYS_MAX) return { ok: false, error: `дни продажи — целое от 1 до ${SELL_DAYS_MAX}` };
  }
  return { ok: true, value: { key, unit_payout: unit, sell_days: days } };
}
