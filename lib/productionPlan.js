// lib/productionPlan.js — «Производственный план» (15.11.2026, миграция 079): сетка на 6 месяцев «товар × даты»
// в трёх видах — когда заканчивается производство, когда товар приезжает и «Общий» (оба события разом, разными
// цветами); масштаб — дни, недели или месяцы. В сетку идут позиции существующих
// заказов (части позиции из lib/purchaseItems.js buildItems — тот же расчёт дат и статусов, что на «Товарах в
// закупке») и будущие партии, вписанные руками (tenant.production_plan_items — ещё не заказаны).
// Чистые функции без БД; данные — lib/productionPlanData.js.
import {
  DELIVERY_DAYS_DEFAULT, ITEM_STATUSES, ITEM_STATUS_LABELS, ITEM_STATUS_TONE, isDoneStatus, isoOf, addDays, mondayOf,
  todayMsk, normLabel, compareSizes, articleMatcher,
} from "./purchaseItems.js";

export const PLAN_MONTHS = 6;
export const PLAN_MODES = ["all", "production", "delivery"]; // «Общий» первым и по умолчанию (20.11.2026)
export const PLAN_MODE_LABELS = { production: "Производство", delivery: "Поставки", all: "Общий" };
// Событие записи в сетке: конец производства или приезд на склад. В виде «Общий» в сетке оба, цвет — по событию.
export const PLAN_KINDS = ["production", "delivery"];
export const PLAN_KIND_LABELS = { production: "Производство", delivery: "Поставка" };
export const PLAN_KIND_TONE = { production: "warn", delivery: "pos" };
export const PLAN_SCALES = ["day", "week", "month"];
export const PLAN_SCALE_LABELS = { day: "Дни", week: "Недели", month: "Месяцы" };
export const PLANNED = "planned"; // статус партии плана: ещё не заказана
export const PLAN_STATUS_LABELS = { ...ITEM_STATUS_LABELS, [PLANNED]: "В плане" };
export const PLAN_STATUS_TONE = { ...ITEM_STATUS_TONE, [PLANNED]: "accent2" };
export const PHOTO_MAX_CHARS = 120000; // data-URL уменьшенной картинки (~90 КБ) — больше не принимаем
export const PLAN_ROWS_MAX = 60;       // размеров в одном добавлении

const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
const ddmm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
export const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

export const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
// Первый день месяца через n месяцев от месяца даты.
export function addMonths(iso, n) {
  return new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);
}
export const monthEnd = (iso) => addDays(addMonths(iso, 1), -1);

// Горизонт сетки: текущий месяц + 5 следующих. Недельная сетка начинается с понедельника текущей недели,
// дневная — с сегодняшнего дня.
export function planHorizon(today = todayMsk()) {
  return { today, start: monthStart(today), weekStart: mondayOf(today), end: monthEnd(addMonths(today, PLAN_MONTHS - 1)) };
}

// Колонки дат без «Просрочено»/«Позже» (их добавляет buildPlanGrid, когда в них что-то есть).
export function planColumns(today = todayMsk(), scale = "week") {
  const h = planHorizon(today);
  const cols = [];
  if (scale === "month") {
    for (let i = 0; i < PLAN_MONTHS; i++) {
      const from = addMonths(today, i), key = from.slice(0, 7);
      cols.push({ key, from, to: monthEnd(from), label: monthLabel(key), month: key, current: i === 0 });
    }
    return cols;
  }
  if (scale === "day") {
    for (let d = today; d <= h.end; d = addDays(d, 1)) {
      const dow = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 — понедельник
      cols.push({ key: d, from: d, to: d, label: String(Number(d.slice(8, 10))), month: d.slice(0, 7), current: d === today,
        dow, weekend: dow >= 5 });
    }
    return cols;
  }
  for (let from = h.weekStart; from <= h.end; from = addDays(from, 7)) {
    const first = from < today ? today : from; // первая неделя может начаться в прошлом месяце
    cols.push({ key: from, from, to: addDays(from, 6), label: ddmm(from), month: first.slice(0, 7), current: from === h.weekStart });
  }
  return cols;
}

// В какую колонку попадает дата. Не сделанное с датой в прошлом — «Просрочено»; всё, что дальше горизонта, —
// «Позже» (одинаково в днях, неделях и месяцах); сделанное раньше начала сетки не показывается (null):
// начало — первый день месяца / понедельник текущей недели / сегодня.
export function bucketOf(date, done, { today = todayMsk(), scale = "week" } = {}) {
  if (!date) return null;
  const h = planHorizon(today);
  if (!done && date < today) return "late";
  if (date > h.end) return "later";
  if (date < (scale === "month" ? h.start : scale === "day" ? today : h.weekStart)) return null;
  return scale === "month" ? date.slice(0, 7) : scale === "day" ? date : mondayOf(date);
}

// Даты партии плана: задана одна — вторая считается на лету (производство → +25 дн доставка и обратно).
export function planItemDates(item) {
  const ownProd = isoOf(item?.prod_dt), ownDelivery = isoOf(item?.delivery_dt);
  const prodDt = ownProd || (ownDelivery ? addDays(ownDelivery, -DELIVERY_DAYS_DEFAULT) : null);
  const deliveryDt = ownDelivery || (ownProd ? addDays(ownProd, DELIVERY_DAYS_DEFAULT) : null);
  return { prodDt, deliveryDt, prodDefault: !ownProd, deliveryDefault: !ownDelivery };
}

const txt = (v, max) => { const s = String(v ?? "").trim(); return s ? s.slice(0, max) : null; };
// null — дата не задана; undefined — задана, но не дата.
function dateOf(v) {
  if (v == null || v === "") return null;
  const s = isoOf(v);
  if (!s || String(v).trim().length !== 10) return undefined;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? undefined : s;
}

export function validatePlanInput(raw) {
  const label = txt(raw?.label, 200);
  if (!label) return { ok: false, error: "укажите товар" };
  const qty = Number(raw?.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 1000000) return { ok: false, error: "количество — целое число от 1" };
  const prod_dt = dateOf(raw?.prod_dt), delivery_dt = dateOf(raw?.delivery_dt);
  if (prod_dt === undefined || delivery_dt === undefined) return { ok: false, error: "дата — в виде ГГГГ-ММ-ДД" };
  if (!prod_dt && !delivery_dt) return { ok: false, error: "укажите дату производства или доставки" };
  if (prod_dt && delivery_dt && delivery_dt < prod_dt) return { ok: false, error: "доставка не может быть раньше производства" };
  return { ok: true, value: { label, variant: txt(raw?.variant, 60), qty, supplier: txt(raw?.supplier, 200),
    note: txt(raw?.note, 500), prod_dt, delivery_dt } };
}

// Ключ фото — ключ товара в сетке; сама картинка — небольшой data-URL (уменьшает страница перед отправкой).
export function validatePhotoInput(raw) {
  const key = String(raw?.key ?? "");
  if (!/^(a:\d{1,18}|l:.{1,200})$/.test(key)) return { ok: false, error: "неверный ключ товара" };
  if (raw?.photo === undefined) return { ok: true, value: { key } };
  const photo = String(raw.photo ?? "");
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(photo)) return { ok: false, error: "фото — картинка JPEG, PNG или WebP" };
  if (photo.length > PHOTO_MAX_CHARS) return { ok: false, error: "фото слишком большое" };
  return { ok: true, value: { key, photo } };
}

// Крупное фото модели для просмотра по клику (21.12.2026, миграция 095): тот же формат, предел — PHOTO_FULL_MAX_CHARS.
export const PHOTO_FULL_MAX_CHARS = 2_000_000; // data-URL JPEG до 1600 px (~1,5 МБ)
export function validateFullPhoto(raw) {
  if (raw == null || raw === "") return { ok: true, value: null };
  const photo = String(raw);
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(photo)) return { ok: false, error: "фото — картинка JPEG, PNG или WebP" };
  if (photo.length > PHOTO_FULL_MAX_CHARS) return { ok: false, error: "крупное фото слишком большое" };
  return { ok: true, value: photo };
}

// Строки «Товаров в закупке» (buildItems.rows) → записи плана: одна на каждую часть позиции. Неотправленный
// остаток: производство сделано, когда этап «Готов к отправке»; отправленная часть: производство сделано,
// доставка — по статусу отправки. Даты те же, что на «Товарах в закупке».
export function orderEntries(rows = []) {
  const out = [];
  for (const r of rows) {
    for (const p of r.parts || []) {
      const shipped = !p.rest;
      out.push({
        id: `o:${r.lineId}:${shipped ? p.shipmentId : "rest"}`, source: "order",
        groupKey: r.groupKey, groupLabel: r.groupLabel, label: r.label, variant: r.variant || "", qty: Number(p.qty) || 0,
        supplier: r.supplier || null, photo: r.photo || null,
        prodDt: r.prodDt || null, deliveryDt: p.date || r.deliveryDt || null,
        prodDefault: !!r.prodDefault, deliveryDefault: shipped ? false : !!r.deliveryDefault,
        prodDone: shipped || p.status === "ready", deliveryDone: isDoneStatus(p.status), status: p.status,
        orderId: r.orderId, orderNo: r.orderNo || null, orderDt: r.orderDt || null, lineId: r.lineId, shipmentNo: p.shipmentNo || null,
        planId: null, note: null,
      });
    }
  }
  return out;
}

// Партии плана → записи. Товар — тот же ключ, что у позиций заказов: артикул поставщика из справочника
// (название = код), иначе нормализованное название — так план встаёт в одну строку с заказанным.
export function planEntries(items = [], directory = []) {
  const match = articleMatcher(directory);
  return items.map((it) => {
    const label = String(it.label || "").trim() || "Без названия";
    const art = match({ label });
    return {
      id: `p:${Number(it.id)}`, source: "plan",
      groupKey: art ? `a:${Number(art.id)}` : `l:${normLabel(label)}`, groupLabel: art ? art.code : label,
      label, variant: it.variant || "", qty: Number(it.qty) || 0, supplier: it.supplier || null, photo: null,
      ...planItemDates(it), ownProdDt: isoOf(it.prod_dt), ownDeliveryDt: isoOf(it.delivery_dt),
      prodDone: false, deliveryDone: false, status: PLANNED,
      orderId: null, orderNo: null, orderDt: null, lineId: null, shipmentNo: null, planId: Number(it.id), note: it.note || null,
    };
  });
}

const rank = (s) => (s === PLANNED ? -1 : ITEM_STATUSES.indexOf(s));
const earlier = (a, b) => (a == null ? b : b == null ? a : rank(b) < rank(a) ? b : a);

// Цвет заказа внутри товара (19.11.2026, решение владельца): у каждого заказа товара — свой цвет, раздаются по порядку
// заказов (дата заказа, затем id). Фиксированные hex — читаются в обеих темах. План цвета не имеет (пунктир без заливки).
export const LOT_COLORS = ["#5B7BE0", "#3FB37F", "#D9A44A", "#9B6BD6", "#3BA7B8", "#D9609F", "#8FA83A", "#E0795A", "#7A86A8", "#A8785A"];
// Лот — заказ товара (все части позиций одного заказа) либо запланированная партия: партии плана с одинаковыми своими
// датами, поставщиком и заметкой (форма «+ Партия» пишет по строке на размер — они собираются обратно в одну партию).
// Считается по уже замаскированным полям (поставщик для сотрудника — «Поставщик N»), сырое имя в ключ не попадает.
export function lotKeyOf(e) {
  if (e.source === "plan") return `p:${e.ownProdDt || ""}|${e.ownDeliveryDt || ""}|${e.supplier || ""}|${e.note || ""}`;
  return `o:${e.orderId}`;
}

const newAgg = () => ({ qty: 0, ordered: 0, planned: 0, done: 0, late: false, status: null, kinds: {} });
const newCell = () => ({ ...newAgg(), entries: [], byLot: {} });
const newKind = () => ({ qty: 0, ordered: 0, planned: 0, done: 0, status: null });
// marks — события записи, попавшие в эту колонку ([{ kind, done }]): запись входит в ячейку один раз (qty,
// entries), а по каждому событию — в свой разрез c.kinds[kind]. byLot — тот же счёт по каждому лоту (цифра своего цвета).
function applyMarks(c, e, marks, late) {
  const plan = e.source === "plan";
  c.qty += e.qty;
  if (plan) c.planned += e.qty; else c.ordered += e.qty;
  if (marks.every((m) => m.done)) c.done += e.qty; else if (!plan) c.status = earlier(c.status, e.status);
  for (const m of marks) {
    const k = c.kinds[m.kind] || (c.kinds[m.kind] = newKind());
    k.qty += e.qty;
    if (plan) k.planned += e.qty; else k.ordered += e.qty;
    if (m.done) k.done += e.qty; else if (!plan) k.status = earlier(k.status, e.status);
  }
  if (late) c.late = true;
}
function addTo(cells, key, e, marks, keep) {
  const c = cells[key] || (cells[key] = newCell());
  applyMarks(c, e, marks, key === "late");
  const lk = lotKeyOf(e);
  applyMarks(c.byLot[lk] || (c.byLot[lk] = newAgg()), e, marks, key === "late");
  if (keep) c.entries.push(e);
}
const bump = (o, e) => { o.total += e.qty; if (e.source === "plan") o.planned += e.qty; else o.ordered += e.qty; };
// Ближайший невыполненный приезд (дата и расчётная ли); если всё приехало — последний приезд с done.
function noteArrival(o, e) {
  if (!e.deliveryDt) return;
  if (!e.deliveryDone) {
    if (!o.arrival || o.arrivalDone || e.deliveryDt < o.arrival) {
      o.arrival = e.deliveryDt; o.arrivalDefault = !!e.deliveryDefault; o.arrivalDone = false;
    }
  } else if (!o.arrival || (o.arrivalDone && e.deliveryDt > o.arrival)) {
    o.arrival = e.deliveryDt; o.arrivalDefault = false; o.arrivalDone = true;
  }
}
const newSize = (e, sk) => ({ key: sk, variant: String(e.variant ?? "").trim(), total: 0, ordered: 0, planned: 0, away: 0, cells: {},
  arrival: null, arrivalDefault: false, arrivalDone: false });
const lotOrder = (a, b) => {
  if (a.source !== b.source) return a.source === "order" ? -1 : 1;
  if (a.source === "order") return String(a.orderDt || "").localeCompare(String(b.orderDt || "")) || a.orderId - b.orderId;
  return String(a.arrival || "").localeCompare(String(b.arrival || "")) || a.key.localeCompare(b.key);
};

// Сетка: записи (после фильтров — на клиенте) → колонки дат + строки «товар → лоты (заказы и партии плана) → размеры»
// + итоги. mode — какая дата записи кладётся в сетку: 'production' (конец производства) | 'delivery' (приезд) | 'all'
// (обе: запись стоит и на дате производства, и на дате приезда; разрез по событию — cell.kinds). «Всего» строки
// и итоги считают запись ОДИН раз в любом виде (в «Общем» сумма ячеек строки больше «Всего» — это два события
// одних и тех же штук). Сделанное (произведено / приехало) по умолчанию скрыто; с showDone — стоит в колонке
// своей даты. hidden.done — записи, скрытые целиком; hidden.byKind — сколько скрыто по каждому событию.
// g.lots — заказы товара (с цветом g.lots[i].color) и партии плана; cell.byLot — штуки ячейки по лотам.
// g.sizes — размеры товара по всем лотам (сводно).
// Строка товара, его размер, лот и размер лота для записи — создаются при первой встрече.
function place(groups, e) {
  let g = groups.get(e.groupKey);
  if (!g) {
    g = { key: e.groupKey, label: e.groupLabel, photo: null, labels: [], suppliers: [], total: 0, ordered: 0, planned: 0,
      cells: {}, sizes: new Map(), lots: new Map(), arrival: null, arrivalDefault: false, arrivalDone: false };
    groups.set(e.groupKey, g);
  }
  if (!g.photo && e.photo) g.photo = e.photo;
  const nl = normLabel(e.label);
  if (!g.labels.includes(nl)) g.labels.push(nl);
  if (e.supplier && !g.suppliers.includes(e.supplier)) g.suppliers.push(e.supplier);
  const sk = normLabel(e.variant);
  let s = g.sizes.get(sk);
  if (!s) { s = newSize(e, sk); g.sizes.set(sk, s); }
  const lk = lotKeyOf(e);
  let lot = g.lots.get(lk);
  if (!lot) {
    lot = { key: lk, source: e.source, orderId: e.orderId ?? null, orderNo: e.orderNo || null, orderDt: e.orderDt || null,
      supplier: e.supplier || null, note: e.note || null, total: 0, ordered: 0, planned: 0, away: 0, cells: {}, sizes: new Map(),
      arrival: null, arrivalDefault: false, arrivalDone: false, color: null };
    g.lots.set(lk, lot);
  }
  let ls = lot.sizes.get(sk);
  if (!ls) { ls = newSize(e, sk); lot.sizes.set(sk, ls); }
  return { g, s, lot, ls };
}

export function buildPlanGrid(entries = [], { mode = "production", scale = "week", today = todayMsk(), showDone = false, novelties = [], extraCols = {} } = {}) {
  const kinds = mode === "all" ? PLAN_KINDS : [mode === "production" ? "production" : "delivery"];
  const groups = new Map();
  const totals = { total: 0, ordered: 0, planned: 0, late: 0, cells: {} };
  const hidden = { done: 0, byKind: { production: 0, delivery: 0 } };
  let hasLate = false, hasLater = false;
  for (const e of entries) {
    if (!(e.qty > 0)) continue;
    const byCol = new Map(); // колонка → события записи в ней
    let anyDone = false;
    for (const kind of kinds) {
      const date = kind === "production" ? e.prodDt : e.deliveryDt;
      const done = kind === "production" ? !!e.prodDone : !!e.deliveryDone;
      if (done) anyDone = true;
      const col = done && !showDone ? null : bucketOf(date, done, { today, scale });
      if (!col) { if (done) hidden.byKind[kind] += e.qty; continue; }
      if (!byCol.has(col)) byCol.set(col, []);
      byCol.get(col).push({ kind, done });
    }
    if (!byCol.size) {
      if (anyDone) hidden.done += e.qty;
      // 20.11.2026: скрытое в этом виде, но ещё не приехавшее (произведено и едет) — лот остаётся в строке товара,
      // без цифр в ячейках: иначе в «Производстве» заказ, который уже в пути, пропадал и казалось, что заказ один.
      if (e.deliveryDone || e.source !== "order") continue;
      const { g, s, lot, ls } = place(groups, e);
      for (const o of [s, lot, ls]) o.away += e.qty;
      for (const o of [g, s, lot, ls]) noteArrival(o, e);
      continue;
    }
    if (byCol.has("late")) hasLate = true;
    if (byCol.has("later")) hasLater = true;
    const { g, s, lot, ls } = place(groups, e);
    bump(g, e); bump(s, e); bump(lot, e); bump(ls, e); bump(totals, e);
    for (const o of [g, s, lot, ls]) noteArrival(o, e);
    if (byCol.has("late")) totals.late += e.qty;
    for (const [col, marks] of byCol) {
      for (const cells of [g.cells, s.cells, lot.cells, ls.cells]) addTo(cells, col, e, marks, true);
      addTo(totals.cells, col, e, marks, false);
    }
  }
  // Новинки (19.11.2026) — строка есть, даже если у новинки ещё нет ни заказов, ни партий плана: в ней круги образца.
  for (const n of novelties) {
    if (groups.has(n.key)) continue;
    groups.set(n.key, { key: n.key, label: n.label, photo: null, labels: [normLabel(n.label)], suppliers: [], total: 0, ordered: 0, planned: 0,
      cells: {}, sizes: new Map(), lots: new Map(), arrival: null, arrivalDefault: false, arrivalDone: false });
  }
  // Этапы образца новинок стоят в «Просрочено»/«Позже», даже когда у штук таких дат нет (extraCols — от sampleMarks).
  if (extraCols.late) hasLate = true;
  if (extraCols.later) hasLater = true;
  const columns = planColumns(today, scale);
  if (hasLate) columns.unshift({ key: "late", label: "Просрочено" });
  if (hasLater) columns.push({ key: "later", label: "Позже" });
  const bySize = (m) => [...m.values()].sort((a, b) => compareSizes(a.variant, b.variant));
  const list = [...groups.values()]
    .map((g) => {
      const lots = [...g.lots.values()].sort(lotOrder);
      let i = 0;
      for (const l of lots) if (l.source === "order") l.color = LOT_COLORS[i++ % LOT_COLORS.length];
      return { ...g, sizes: bySize(g.sizes), lots: lots.map((l) => ({ ...l, sizes: bySize(l.sizes) })) };
    })
    .sort((a, b) => a.label.localeCompare(b.label, "ru") || a.key.localeCompare(b.key));
  return { columns, groups: list, totals, hidden, mode, scale, today };
}

// Фото товара: своё (загруженное на странице плана) по ключу товара → своё по названию позиции (товар мог
// позже попасть в справочник и сменить ключ) → фото позиции из каталога площадки → фото привязки справочника.
export function photoFor(group, photos = {}, catalogPhotos = {}) {
  if (!group) return null;
  if (photos[group.key]) return photos[group.key];
  for (const l of [normLabel(group.label), ...(group.labels || [])]) if (photos[`l:${l}`]) return photos[`l:${l}`];
  return group.photo || catalogPhotos[group.key] || null;
}

// Товары и их размеры из всех записей — подсказки формы «добавить в план».
export function knownProducts(entries = []) {
  const m = new Map();
  for (const e of entries) {
    let p = m.get(e.groupKey);
    if (!p) { p = { key: e.groupKey, label: e.groupLabel, supplier: null, sizes: [] }; m.set(e.groupKey, p); }
    if (!p.supplier && e.supplier) p.supplier = e.supplier;
    const v = String(e.variant ?? "").trim();
    if (v && !p.sizes.some((x) => normLabel(x) === normLabel(v))) p.sizes.push(v);
  }
  return [...m.values()].map((p) => ({ ...p, sizes: p.sizes.sort(compareSizes) }))
    .sort((a, b) => a.label.localeCompare(b.label, "ru"));
}
