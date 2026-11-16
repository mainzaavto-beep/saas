// lib/purchaseItems.js — «Товары в закупке»: позиции всех заказов одним списком, статус по товару и размеру,
// ориентировочные даты и сетка по неделям; справочник «артикул поставщика ↔ наши артикулы на площадках».
// Чистые функции без БД (данные — lib/purchaseOrdersData.js loadAllBundles + lib/purchaseItemsData.js).
// Даты по умолчанию считаются ЗДЕСЬ, на лету: в БД у позиции NULL, пока дату не поставили руками (миграция 078).
import { LINE_STAGES } from "./purchaseOrders.js";

export { LINE_STAGES };
export const PROD_DAYS_DEFAULT = 30;      // заказ → конец производства
export const DELIVERY_DAYS_DEFAULT = 25;  // конец производства → доставка
export const WEEKS_MIN = 8;
export const WEEKS_CAP = 26;

// Статус штук позиции, от самого раннего к самому позднему. Первые четыре — ещё не отправленные штуки
// (ручной этап позиции либо автоматически по статусу заказа), последние три — статус отправки.
export const ITEM_STATUSES = ["draft", "ordered", "production", "ready", "transit", "arrived", "accepted"];
export const ITEM_STATUS_LABELS = {
  draft: "Черновик", ordered: "Заказан", production: "В производстве", ready: "Готов к отправке",
  transit: "В пути", arrived: "Прибыл", accepted: "Принят",
};
export const ITEM_STATUS_TONE = {
  draft: "muted", ordered: "accent", production: "warn", ready: "pink", transit: "blue", arrived: "pos", accepted: "pos",
};
const DONE = new Set(["arrived", "accepted"]);
export const isDoneStatus = (s) => DONE.has(s);
const rank = (s) => { const i = ITEM_STATUSES.indexOf(s); return i < 0 ? 0 : i; };
const leastAdvanced = (statuses) => statuses.reduce((a, s) => (a == null || rank(s) < rank(a) ? s : a), null);

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isoOf = (v) => { const s = v == null ? "" : String(v).slice(0, 10); return ISO.test(s) ? s : null; };
export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function mondayOf(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return addDays(iso, -((d.getUTCDay() + 6) % 7));
}
export const todayMsk = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" });
export const normLabel = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

// Размеры: буквенные по росту, числовые по числу, остальное по алфавиту, пустой — в конце.
const SIZE_ORDER = ["xxs", "xs", "s", "m", "l", "xl", "xxl", "xxxl", "xxxxl", "xxxxxl"];
const SIZE_ALIAS = { "2xl": "xxl", "3xl": "xxxl", "4xl": "xxxxl", "5xl": "xxxxxl" };
export function sizeRank(variant) {
  const v = normLabel(variant);
  if (!v) return [3, 0, ""];
  const i = SIZE_ORDER.indexOf(SIZE_ALIAS[v] || v);
  if (i >= 0) return [0, i, v];
  const n = Number(v.replace(",", "."));
  if (Number.isFinite(n)) return [1, n, v];
  return [2, 0, v];
}
export function compareSizes(a, b) {
  const x = sizeRank(a), y = sizeRank(b);
  return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2], "ru");
}

// Ориентировочные даты позиции. Срок производства: свой либо дата заказа + 30 дней; доставка: своя либо
// срок производства + 25 дней (сдвинули производство — доставка по умолчанию едет следом).
export function lineDates(order, line) {
  const base = isoOf(order?.order_dt) || isoOf(order?.created_at);
  const ownProd = isoOf(line?.prod_dt), ownDelivery = isoOf(line?.delivery_dt);
  const prodDt = ownProd || (base ? addDays(base, PROD_DAYS_DEFAULT) : null);
  const deliveryDt = ownDelivery || (prodDt ? addDays(prodDt, DELIVERY_DAYS_DEFAULT) : null);
  return { prodDt, deliveryDt, prodDefault: !ownProd, deliveryDefault: !ownDelivery };
}

// Этап ещё не отправленных штук, если его не поставили руками. У закрытого заказа остатка «в работе» нет.
export function autoStage(orderStatus) {
  if (orderStatus === "draft") return "draft";
  if (orderStatus === "ordered") return "ordered";
  if (orderStatus === "closed") return null;
  return "production"; // production | shipping
}

// Позиция по частям: неотправленный остаток (первым) + по части на каждую отправку, где она есть.
// part = { status, qty, date, late, week, rest?, shipmentId?, shipmentNo?, accepted? }; week — понедельник
// недели ожидаемой даты, 'late' для просроченного, null для прибывшего/принятого.
export function lineParts({ order, line, shipments = [], shipmentLines = [], today = null }) {
  const { deliveryDt } = lineDates(order, line);
  const shipBy = new Map(shipments.map((s) => [Number(s.id), s]));
  const parts = [];
  let shipped = 0;
  for (const sl of shipmentLines) {
    if (Number(sl.line_id) !== Number(line.id)) continue;
    const s = shipBy.get(Number(sl.shipment_id));
    const qty = Number(sl.qty_shipped) || 0;
    if (!s || qty <= 0) continue;
    shipped += qty;
    const status = ["transit", "arrived", "accepted"].includes(s.status) ? s.status : "transit";
    const date = DONE.has(status) ? isoOf(s.arrived_dt) || isoOf(s.eta) || deliveryDt : isoOf(s.eta) || deliveryDt;
    parts.push({ status, qty, date, shipmentId: Number(s.id), shipmentNo: s.shipment_no || null,
      accepted: sl.qty_accepted == null ? null : Number(sl.qty_accepted) });
  }
  const rest = Math.max(0, (Number(line.qty) || 0) - shipped);
  const auto = autoStage(order?.status);
  if (rest > 0 && auto) {
    parts.unshift({ status: LINE_STAGES.includes(line.stage) ? line.stage : auto, qty: rest, date: deliveryDt, rest: true });
  }
  for (const p of parts) {
    const done = DONE.has(p.status);
    p.late = !done && !!p.date && !!today && p.date < today;
    p.week = done || !p.date ? null : p.late ? "late" : mondayOf(p.date);
  }
  return parts;
}

// Справочник моделей (внутренний артикул продавца, 16.11.2026) → «к какой модели относится позиция».
// Порядок: выбранная из списка модель (article_id, если она ещё жива) → текст позиции = внутренний артикул →
// = название модели (только если такое название у одной модели) → = название/артикул у поставщика (aliases) →
// привязанная карточка WB/Ozon. Ничего не подошло → null (позиция живёт своей строкой по названию).
const skuOf = (platform, nm_id, product_id) => `${platform}:${Number(platform === "wb" ? nm_id : product_id)}`;
function directoryIndex(directory = []) {
  const byId = new Map(), byCode = new Map(), byAlias = new Map(), byName = new Map(), byLink = new Map();
  for (const a of directory) {
    byId.set(Number(a.id), a);
    byCode.set(normLabel(a.code), a);
    for (const al of a.aliases || []) byAlias.set(normLabel(al.code), a);
    const n = normLabel(a.name);
    if (n) byName.set(n, byName.has(n) ? null : a); // null = название неоднозначно
    for (const k of a.links || []) byLink.set(skuOf(k.platform, k.nm_id, k.product_id), a);
  }
  const byText = ({ article_id, label }) => {
    const id = Number(article_id);
    if (id && byId.has(id)) return byId.get(id);
    const t = normLabel(label);
    if (!t) return null;
    return byCode.get(t) || byName.get(t) || byAlias.get(t) || null;
  };
  return { byText, byLink };
}

export function articleMatcher(directory = []) {
  const { byText, byLink } = directoryIndex(directory);
  return ({ article_id, label, platform, nm_id, product_id }) => byText({ article_id, label })
    || (platform ? byLink.get(skuOf(platform, nm_id, product_id)) : null) || null;
}

// Текстовая позиция заказа (без артикула площадки) → артикулы площадок по справочнику — для «с учётом
// заказанного» на «Потребности» (решение владельца 15.11.2026). Модель — по article_id / тексту (как
// articleMatcher, без шага карточки). Размер позиции задан → привязки с этим размером плюс привязки без
// размера (карточка WB — все размеры сразу); размер не задан → все привязки. Нет модели / привязок → targets пуст.
export function linkTargets(directory = []) {
  const { byText } = directoryIndex(directory);
  return ({ article_id, label, variant }) => {
    const article = byText({ article_id, label });
    if (!article) return { article: null, targets: [] };
    const v = normLabel(variant);
    const seen = new Set(), targets = [];
    for (const k of article.links || []) {
      const kv = normLabel(k.variant);
      if (v && kv && kv !== v) continue;
      const key = k.platform === "wb" ? k.nm_id : k.product_id;
      if (key == null || seen.has(`${k.platform}:${Number(key)}`)) continue;
      seen.add(`${k.platform}:${Number(key)}`);
      targets.push({ platform: k.platform, sku_key: Number(key) });
    }
    return { article, targets };
  };
}

// Код модели и названия у поставщиков — одно пространство: текст должен вести ровно к одной модели.
// Возвращает текст ошибки, если code/aliasCode уже занят ДРУГОЙ моделью (exceptId — своя модель), иначе null.
export function directoryConflict(directory = [], { code, aliasCode } = {}, exceptId = null) {
  const owner = new Map();
  for (const a of directory) {
    if (exceptId != null && Number(a.id) === Number(exceptId)) continue;
    owner.set(normLabel(a.code), a);
    for (const al of a.aliases || []) owner.set(normLabel(al.code), a);
  }
  for (const t of [code, aliasCode]) {
    const n = normLabel(t);
    if (!n || !owner.has(n)) continue;
    return `«${String(t).trim()}» уже относится к модели «${owner.get(n).code}»`;
  }
  return null;
}

const ddmm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const byStatusOf = (parts) => {
  const m = {};
  for (const p of parts) m[p.status] = (m[p.status] || 0) + p.qty;
  return m;
};
function summarize(rows) {
  const parts = rows.flatMap((r) => r.parts);
  const open = parts.filter((p) => !DONE.has(p.status));
  const dates = open.map((p) => p.date).filter(Boolean).sort();
  return {
    qty: rows.reduce((s, r) => s + r.qty, 0),
    openQty: open.reduce((s, p) => s + p.qty, 0),
    lateQty: open.filter((p) => p.late).reduce((s, p) => s + p.qty, 0),
    status: leastAdvanced(parts.map((p) => p.status)) || "accepted",
    byStatus: byStatusOf(parts),
    nextDate: dates[0] || null,
    late: open.some((p) => p.late),
  };
}

// Ячейки сетки для набора строк: { [неделя]: { qty, status } } — только то, что ещё не приехало.
export function gridCells(rows) {
  const cells = {};
  for (const r of rows) {
    for (const p of r.parts) {
      if (!p.week) continue;
      const c = cells[p.week] || (cells[p.week] = { qty: 0, status: null });
      c.qty += p.qty;
      c.status = leastAdvanced([c.status, p.status].filter(Boolean));
    }
  }
  return cells;
}

// Группировка строк (после фильтров — на клиенте): товар → размеры → позиции заказов.
// Товар = артикул поставщика из справочника, если позиция с ним сопоставлена, иначе текст позиции.
export function groupRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    let g = groups.get(r.groupKey);
    if (!g) {
      g = { key: r.groupKey, label: r.groupLabel, article: r.supplierArticle || null, photo: null, suppliers: [], rows: [] };
      groups.set(r.groupKey, g);
    }
    g.rows.push(r);
    if (!g.photo && r.photo) g.photo = r.photo;
    if (r.supplier && !g.suppliers.includes(r.supplier)) g.suppliers.push(r.supplier);
  }
  const out = [...groups.values()].map((g) => {
    const sizes = new Map();
    for (const r of g.rows) {
      const k = normLabel(r.variant);
      if (!sizes.has(k)) sizes.set(k, { key: k, variant: String(r.variant ?? "").trim(), lines: [] });
      sizes.get(k).lines.push(r);
    }
    const sizeList = [...sizes.values()]
      .map((s) => ({ ...s, ...summarize(s.lines),
        lines: s.lines.sort((a, b) => String(a.deliveryDt || "").localeCompare(String(b.deliveryDt || "")) || a.lineId - b.lineId) }))
      .sort((a, b) => compareSizes(a.variant, b.variant));
    const { rows: all, ...head } = g;
    return { ...head, ...summarize(all), sizes: sizeList };
  });
  return out.sort((a, b) => Number(b.late) - Number(a.late)
    || String(a.nextDate || "9999").localeCompare(String(b.nextDate || "9999"))
    || a.label.localeCompare(b.label, "ru"));
}

// Все живые заказы → плоские строки позиций + колонки недель. bundles — как из loadAllBundles.
export function buildItems(bundles, { today = todayMsk(), directory = [] } = {}) {
  const match = articleMatcher(directory);
  const rows = [];
  for (const { order, lines = [], shipments = [], shipmentLines = [] } of bundles || []) {
    for (const line of lines) {
      const d = lineDates(order, line);
      const parts = lineParts({ order, line, shipments, shipmentLines, today });
      const art = match(line);
      const label = String(line.label || "").trim() || "Без названия";
      rows.push({
        lineId: Number(line.id), orderId: Number(order.id), orderNo: order.order_no || null, supplier: order.supplier || null,
        orderDt: isoOf(order.order_dt) || isoOf(order.created_at), orderStatus: order.status,
        label, variant: line.variant || "", qty: Number(line.qty) || 0, photo: art?.photo || line.photo || null,
        platform: line.platform || null, nm_id: line.nm_id == null ? null : Number(line.nm_id),
        product_id: line.product_id == null ? null : Number(line.product_id), article: line.article || null,
        ...d, stage: LINE_STAGES.includes(line.stage) ? line.stage : null,
        status: leastAdvanced(parts.map((p) => p.status)) || "accepted",
        late: parts.some((p) => p.late), parts,
        groupKey: art ? `a:${Number(art.id)}` : `l:${normLabel(label)}`,
        groupLabel: art ? art.code : label,
        supplierArticle: art ? { id: Number(art.id), code: art.code, name: art.name || null, photo: art.photo || null,
          links: (art.links || []).map((k) => ({ platform: k.platform, nm_id: k.nm_id == null ? null : Number(k.nm_id),
            product_id: k.product_id == null ? null : Number(k.product_id), variant: k.variant || null, article: k.article || null })) } : null,
      });
    }
  }
  // Горизонт сетки: от текущей недели до последней недели с ожидаемым товаром (не меньше 8, не больше 26 недель);
  // всё, что дальше, уходит в колонку «Позже».
  const start = mondayOf(today);
  const mondays = rows.flatMap((r) => r.parts.map((p) => p.week)).filter((w) => w && w !== "late");
  const maxWeek = mondays.sort().at(-1) || start;
  const span = Math.round((Date.parse(maxWeek) - Date.parse(start)) / (7 * 86400000)) + 1;
  const n = Math.min(WEEKS_CAP, Math.max(WEEKS_MIN, span));
  const last = addDays(start, 7 * (n - 1));
  let hasLate = false, hasLater = false;
  for (const r of rows) {
    for (const p of r.parts) {
      if (p.week === "late") hasLate = true;
      else if (p.week && p.week > last) { p.week = "later"; hasLater = true; }
    }
  }
  const weeks = [];
  if (hasLate) weeks.push({ key: "late", label: "Просрочено" });
  for (let i = 0; i < n; i++) {
    const from = addDays(start, 7 * i), to = addDays(from, 6);
    weeks.push({ key: from, from, to, label: `${ddmm(from)}–${ddmm(to)}`, current: i === 0 });
  }
  if (hasLater) weeks.push({ key: "later", label: "Позже" });
  return { rows, weeks, totals: summarize(rows), today };
}

// ---- справочник артикулов ----
const txt = (v, max) => { const s = String(v ?? "").trim(); return s ? s.slice(0, max) : null; };

export function validateArticleInput(raw) {
  const code = txt(raw?.code, 120);
  if (!code) return { ok: false, error: "укажите внутренний артикул" };
  return { ok: true, value: { code, name: txt(raw?.name, 200), note: txt(raw?.note, 500) } };
}

// Название/артикул модели у поставщика (как пишут в заказе) + поставщик — справочная пометка.
export function validateAliasInput(raw) {
  const code = txt(raw?.code, 200);
  if (!code) return { ok: false, error: "укажите название или артикул у поставщика" };
  return { ok: true, value: { code, supplier: txt(raw?.supplier, 200) } };
}

export function validateLinkInput(raw) {
  const platform = raw?.platform === "wb" || raw?.platform === "ozon" ? raw.platform : null;
  if (!platform) return { ok: false, error: "площадка — wb или ozon" };
  const id = Number(platform === "wb" ? raw.nm_id : raw.product_id);
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, error: "выберите артикул площадки" };
  return { ok: true, value: { platform, nm_id: platform === "wb" ? id : null, product_id: platform === "ozon" ? id : null,
    variant: txt(raw?.variant, 60) } };
}

// Где артикулы справочника встречаются в заказах + тексты позиций незакрытых заказов, которых в справочнике нет.
export function directoryUsage(directory, bundles) {
  const match = articleMatcher(directory);
  const usage = new Map(), unbound = new Map();
  for (const { order, lines = [] } of bundles || []) {
    for (const line of lines) {
      const a = match(line), qty = Number(line.qty) || 0;
      if (a) {
        const u = usage.get(Number(a.id)) || { lines: 0, qty: 0, orders: new Set() };
        u.lines += 1; u.qty += qty; u.orders.add(Number(order.id));
        usage.set(Number(a.id), u);
      } else if (order.status !== "closed") {
        const label = String(line.label || "").trim();
        if (!label) continue;
        const k = normLabel(label);
        const u = unbound.get(k) || { label, lines: 0, qty: 0, bySupplier: new Map() };
        u.lines += 1; u.qty += qty;
        if (order.supplier) u.bySupplier.set(order.supplier, (u.bySupplier.get(order.supplier) || 0) + 1);
        unbound.set(k, u);
      }
    }
  }
  return {
    usage: new Map([...usage].map(([id, u]) => [id, { lines: u.lines, qty: u.qty, orders: u.orders.size }])),
    // suppliers — по числу позиций, самый частый первым (его подставляет «Создать модель»).
    unbound: [...unbound.values()].map(({ bySupplier, ...u }) => ({ ...u,
      suppliers: [...bySupplier].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ru")).map(([s]) => s) }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru")),
  };
}
