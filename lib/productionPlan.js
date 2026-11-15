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
export const PLAN_MODES = ["production", "delivery", "all"];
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
        orderId: r.orderId, orderNo: r.orderNo || null, lineId: r.lineId, shipmentNo: p.shipmentNo || null,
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
      orderId: null, orderNo: null, lineId: null, shipmentNo: null, planId: Number(it.id), note: it.note || null,
    };
  });
}

const rank = (s) => (s === PLANNED ? -1 : ITEM_STATUSES.indexOf(s));
const earlier = (a, b) => (a == null ? b : b == null ? a : rank(b) < rank(a) ? b : a);
const newCell = () => ({ qty: 0, ordered: 0, planned: 0, done: 0, late: false, status: null, kinds: {}, entries: [] });
const newKind = () => ({ qty: 0, ordered: 0, planned: 0, done: 0, status: null });
// marks — события записи, попавшие в эту колонку ([{ kind, done }]): запись входит в ячейку один раз (qty,
// entries), а по каждому событию — в свой разрез c.kinds[kind].
function addTo(cells, key, e, marks, keep) {
  const c = cells[key] || (cells[key] = newCell());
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
  if (key === "late") c.late = true;
  if (keep) c.entries.push(e);
}
const bump = (o, e) => { o.total += e.qty; if (e.source === "plan") o.planned += e.qty; else o.ordered += e.qty; };

// Сетка: записи (после фильтров — на клиенте) → колонки дат + строки «товар → размеры» + итоги.
// mode — какая дата записи кладётся в сетку: 'production' (конец производства) | 'delivery' (приезд) | 'all'
// (обе: запись стоит и на дате производства, и на дате приезда; разрез по событию — cell.kinds). «Всего» строки
// и итоги считают запись ОДИН раз в любом виде (в «Общем» сумма ячеек строки больше «Всего» — это два события
// одних и тех же штук). Сделанное (произведено / приехало) по умолчанию скрыто; с showDone — стоит в колонке
// своей даты. hidden.done — записи, скрытые целиком; hidden.byKind — сколько скрыто по каждому событию.
export function buildPlanGrid(entries = [], { mode = "production", scale = "week", today = todayMsk(), showDone = false } = {}) {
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
    if (!byCol.size) { if (anyDone) hidden.done += e.qty; continue; }
    if (byCol.has("late")) hasLate = true;
    if (byCol.has("later")) hasLater = true;
    let g = groups.get(e.groupKey);
    if (!g) {
      g = { key: e.groupKey, label: e.groupLabel, photo: null, labels: [], suppliers: [], total: 0, ordered: 0, planned: 0,
        cells: {}, sizes: new Map() };
      groups.set(e.groupKey, g);
    }
    if (!g.photo && e.photo) g.photo = e.photo;
    const nl = normLabel(e.label);
    if (!g.labels.includes(nl)) g.labels.push(nl);
    if (e.supplier && !g.suppliers.includes(e.supplier)) g.suppliers.push(e.supplier);
    const sk = normLabel(e.variant);
    let s = g.sizes.get(sk);
    if (!s) { s = { key: sk, variant: String(e.variant ?? "").trim(), total: 0, ordered: 0, planned: 0, cells: {} }; g.sizes.set(sk, s); }
    bump(g, e); bump(s, e); bump(totals, e);
    if (byCol.has("late")) totals.late += e.qty;
    for (const [col, marks] of byCol) {
      addTo(g.cells, col, e, marks, true);
      addTo(s.cells, col, e, marks, true);
      addTo(totals.cells, col, e, marks, false);
    }
  }
  const columns = planColumns(today, scale);
  if (hasLate) columns.unshift({ key: "late", label: "Просрочено" });
  if (hasLater) columns.push({ key: "later", label: "Позже" });
  const list = [...groups.values()]
    .map((g) => ({ ...g, sizes: [...g.sizes.values()].sort((a, b) => compareSizes(a.variant, b.variant)) }))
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
