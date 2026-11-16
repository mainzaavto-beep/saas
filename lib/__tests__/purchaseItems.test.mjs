// «Товары в закупке»: даты по умолчанию, статус по частям позиции, группировка, сетка недель, справочник.
import test from "node:test";
import assert from "node:assert/strict";
import { PROD_DAYS_DEFAULT, DELIVERY_DAYS_DEFAULT, addDays, mondayOf, lineDates, lineParts, autoStage, buildItems,
  groupRows, gridCells, compareSizes, articleMatcher, linkTargets, directoryUsage, validateArticleInput, validateLinkInput,
  validateAliasInput, directoryConflict,
  ITEM_STATUSES, ITEM_STATUS_LABELS, ITEM_STATUS_TONE } from "../purchaseItems.js";

const order = (o = {}) => ({ id: 1, order_no: "№1", supplier: "Фабрика", order_dt: "2026-10-12", status: "ordered", ...o });
const line = (l = {}) => ({ id: 10, order_id: 1, label: "K-101", variant: "M", qty: 100, ...l });

test("умолчания владельца: 30 дней производство, 25 дней доставка", () => {
  assert.equal(PROD_DAYS_DEFAULT, 30);
  assert.equal(DELIVERY_DAYS_DEFAULT, 25);
});

test("addDays / mondayOf — без сдвига по часовому поясу и через границу месяца", () => {
  assert.equal(addDays("2026-10-12", 30), "2026-11-11");
  assert.equal(addDays("2026-12-25", 25), "2027-01-19");
  assert.equal(mondayOf("2026-11-15"), "2026-11-09"); // воскресенье → понедельник той же недели
  assert.equal(mondayOf("2026-11-09"), "2026-11-09");
});

test("lineDates: пусто в БД → дата заказа + 30 и ещё + 25, с пометкой «по умолчанию»", () => {
  assert.deepEqual(lineDates(order(), line()),
    { prodDt: "2026-11-11", deliveryDt: "2026-12-06", prodDefault: true, deliveryDefault: true });
});

test("lineDates: свой срок производства двигает доставку по умолчанию; своя доставка не пересчитывается", () => {
  assert.deepEqual(lineDates(order(), line({ prod_dt: "2026-12-01" })),
    { prodDt: "2026-12-01", deliveryDt: "2026-12-26", prodDefault: false, deliveryDefault: true });
  assert.deepEqual(lineDates(order(), line({ prod_dt: "2026-12-01", delivery_dt: "2026-12-10" })),
    { prodDt: "2026-12-01", deliveryDt: "2026-12-10", prodDefault: false, deliveryDefault: false });
});

test("lineDates: нет даты заказа → от даты создания; нет ничего → null, а не исключение", () => {
  assert.equal(lineDates(order({ order_dt: null, created_at: "2026-11-01 10:00:00+03" }), line()).prodDt, "2026-12-01");
  assert.deepEqual(lineDates({}, line()), { prodDt: null, deliveryDt: null, prodDefault: true, deliveryDefault: true });
});

test("autoStage: статус неотправленных штук по статусу заказа", () => {
  assert.equal(autoStage("draft"), "draft");
  assert.equal(autoStage("ordered"), "ordered");
  assert.equal(autoStage("production"), "production");
  assert.equal(autoStage("shipping"), "production");
  assert.equal(autoStage("closed"), null);
});

test("lineParts: без отправок — одна часть на всё количество, статус по заказу, ручной этап важнее", () => {
  const p = lineParts({ order: order(), line: line(), today: "2026-11-15" });
  assert.equal(p.length, 1);
  assert.deepEqual([p[0].status, p[0].qty, p[0].date, p[0].late, p[0].week], ["ordered", 100, "2026-12-06", false, "2026-11-30"]);
  assert.equal(lineParts({ order: order(), line: line({ stage: "ready" }), today: "2026-11-15" })[0].status, "ready");
  assert.equal(lineParts({ order: order(), line: line({ stage: "мусор" }), today: "2026-11-15" })[0].status, "ordered");
});

test("lineParts: часть отправлена — остаток и отправки отдельно, дата отправки = её ETA", () => {
  const p = lineParts({
    order: order({ status: "shipping" }), line: line(), today: "2026-11-15",
    shipments: [{ id: 7, status: "transit", eta: "2026-11-20", shipment_no: "A1" }, { id: 8, status: "accepted", arrived_dt: "2026-11-10" }],
    shipmentLines: [{ shipment_id: 7, line_id: 10, qty_shipped: 30 }, { shipment_id: 8, line_id: 10, qty_shipped: 20, qty_accepted: 19 },
      { shipment_id: 7, line_id: 99, qty_shipped: 500 }],
  });
  assert.deepEqual(p.map((x) => [x.status, x.qty, x.date, x.week]), [
    ["production", 50, "2026-12-06", "2026-11-30"],
    ["transit", 30, "2026-11-20", "2026-11-16"],
    ["accepted", 20, "2026-11-10", null], // приехало — в сетку ожидания не идёт
  ]);
  assert.equal(p[2].accepted, 19);
});

test("lineParts: ожидаемая дата в прошлом — просрочено; прибывшее просроченным не бывает", () => {
  const late = lineParts({ order: order(), line: line({ delivery_dt: "2026-11-01" }), today: "2026-11-15" })[0];
  assert.deepEqual([late.late, late.week], [true, "late"]);
  const done = lineParts({ order: order({ status: "shipping" }), line: line(), today: "2026-12-30",
    shipments: [{ id: 7, status: "arrived", eta: "2026-11-01" }], shipmentLines: [{ shipment_id: 7, line_id: 10, qty_shipped: 100 }] });
  assert.deepEqual(done.map((x) => [x.status, x.late, x.week]), [["arrived", false, null]]);
});

test("lineParts: у закрытого заказа неотправленный остаток не показывается", () => {
  const p = lineParts({ order: order({ status: "closed" }), line: line(), today: "2026-11-15",
    shipments: [{ id: 7, status: "accepted", arrived_dt: "2026-11-01" }], shipmentLines: [{ shipment_id: 7, line_id: 10, qty_shipped: 90 }] });
  assert.deepEqual(p.map((x) => [x.status, x.qty]), [["accepted", 90]]);
});

test("compareSizes: буквенные по росту, числовые по числу, пустой в конце", () => {
  const xs = ["XL", "", "S", "44", "XS", "2XL", "M", "42", "L", "синий"].sort(compareSizes);
  assert.deepEqual(xs, ["XS", "S", "M", "L", "XL", "2XL", "42", "44", "синий", ""]);
});

const bundles = () => [
  { order: order(), lines: [line({ id: 10, variant: "M", qty: 100 }), line({ id: 11, variant: "S", qty: 50 }),
      line({ id: 12, label: "  k-101 ", variant: "M", qty: 10, delivery_dt: "2026-11-05" }), line({ id: 13, label: "Z-9", variant: "", qty: 5 })],
    shipments: [], shipmentLines: [] },
  { order: order({ id: 2, supplier: "Другая", order_dt: "2026-11-02", status: "production" }),
    lines: [line({ id: 20, order_id: 2, variant: "m", qty: 40 })], shipments: [], shipmentLines: [] },
];

test("buildItems + groupRows: товар → размеры → позиции; регистр и пробелы в названии не дробят товар", () => {
  const { rows, totals } = buildItems(bundles(), { today: "2026-11-15" });
  assert.equal(rows.length, 5);
  assert.equal(totals.qty, 205);
  const groups = groupRows(rows);
  assert.deepEqual(groups.map((g) => g.label), ["K-101", "Z-9"]); // просроченный товар первым
  const k = groups[0];
  assert.equal(k.qty, 200);
  assert.deepEqual(k.suppliers, ["Фабрика", "Другая"]);
  assert.deepEqual(k.sizes.map((s) => [s.variant, s.qty, s.lines.length]), [["S", 50, 1], ["M", 150, 3]]);
  assert.equal(k.late, true);
  assert.equal(k.lateQty, 10);
  assert.equal(k.nextDate, "2026-11-05");
  assert.equal(k.status, "ordered"); // самый ранний статус среди частей
  assert.deepEqual(k.byStatus, { ordered: 160, production: 40 });
});

test("buildItems: Σ по размерам = товар, Σ по товарам = итог (ничего не теряется и не двоится)", () => {
  const { rows, totals } = buildItems(bundles(), { today: "2026-11-15" });
  const groups = groupRows(rows);
  assert.equal(groups.reduce((s, g) => s + g.qty, 0), totals.qty);
  for (const g of groups) assert.equal(g.sizes.reduce((s, x) => s + x.qty, 0), g.qty);
});

test("buildItems: недели — от текущей, не меньше 8; «Просрочено» только когда есть просроченное", () => {
  const { weeks, rows } = buildItems(bundles(), { today: "2026-11-15" });
  assert.equal(weeks[0].key, "late");
  assert.deepEqual([weeks[1].key, weeks[1].current, weeks[1].label], ["2026-11-09", true, "09.11–15.11"]);
  assert.equal(weeks.filter((w) => w.from).length, 8);
  const keys = new Set(weeks.map((w) => w.key));
  for (const r of rows) for (const p of r.parts) assert.ok(keys.has(p.week), `неделя ${p.week} есть в колонках`);
  const clean = buildItems([bundles()[1]], { today: "2026-11-15" });
  assert.equal(clean.weeks[0].key, "2026-11-09");
});

test("buildItems: дальше 26 недель — колонка «Позже», сетка не растёт без конца", () => {
  const far = [{ order: order(), lines: [line({ delivery_dt: "2028-01-10" })], shipments: [], shipmentLines: [] }];
  const { weeks, rows } = buildItems(far, { today: "2026-11-15" });
  assert.equal(weeks.filter((w) => w.from).length, 26);
  assert.equal(weeks.at(-1).key, "later");
  assert.equal(rows[0].parts[0].week, "later");
});

test("gridCells: сумма ячеек = всё, что ещё не приехало", () => {
  const { rows, totals } = buildItems(bundles(), { today: "2026-11-15" });
  const cells = gridCells(rows);
  assert.equal(Object.values(cells).reduce((s, c) => s + c.qty, 0), totals.openQty);
  assert.deepEqual(cells.late, { qty: 10, status: "ordered" });
});

const directory = () => [
  { id: 3, code: "K-101", supplier: "Фабрика", name: "Комплект", links: [{ platform: "wb", nm_id: 555, variant: "M" }, { platform: "ozon", product_id: 777 }] },
];

test("справочник: позиция находит артикул поставщика по тексту либо по привязанному артикулу площадки", () => {
  const m = articleMatcher(directory());
  assert.equal(m({ label: " k-101 " })?.id, 3);
  assert.equal(m({ label: "Комплект белья", platform: "wb", nm_id: "555" })?.id, 3);
  assert.equal(m({ label: "Комплект белья", platform: "ozon", product_id: 777 })?.id, 3);
  assert.equal(m({ label: "Комплект белья", platform: "wb", nm_id: 777 }), null); // id другой площадки не совпадает
  assert.equal(m({ label: "Z-9" }), null);
});

test("buildItems со справочником: разные названия одного артикула поставщика — один товар", () => {
  const b = bundles();
  b[1].lines.push(line({ id: 21, order_id: 2, label: "Комплект белья чёрный", platform: "wb", nm_id: 555, variant: "L", qty: 7 }));
  const groups = groupRows(buildItems(b, { today: "2026-11-15", directory: directory() }).rows);
  const k = groups.find((g) => g.key === "a:3");
  assert.equal(k.label, "K-101");
  assert.equal(k.qty, 207);
  assert.equal(k.article.links.length, 2);
  assert.equal(groups.length, 2);
});

test("directoryUsage: сколько заказано по артикулу и какие названия ещё не в справочнике", () => {
  const b = bundles();
  b.push({ order: order({ id: 3, status: "closed" }), lines: [line({ id: 30, order_id: 3, label: "Старое", qty: 1 })] });
  const { usage, unbound } = directoryUsage(directory(), b);
  assert.deepEqual(usage.get(3), { lines: 4, qty: 200, orders: 2 });
  assert.deepEqual(unbound, [{ label: "Z-9", lines: 1, qty: 5, suppliers: ["Фабрика"] }]); // закрытый заказ не предлагаем
});

test("validateArticleInput / validateLinkInput", () => {
  assert.equal(validateArticleInput({ code: "  " }).ok, false);
  assert.match(validateArticleInput({ code: "" }).error, /внутренний артикул/);
  assert.deepEqual(validateArticleInput({ code: " K-1 ", supplier: "Ф", name: " Плед " }).value,
    { code: "K-1", name: "Плед", note: null });
  assert.equal(validateLinkInput({ platform: "ali", nm_id: 1 }).ok, false);
  assert.equal(validateLinkInput({ platform: "wb", nm_id: "abc" }).ok, false);
  assert.equal(validateLinkInput({ platform: "ozon", nm_id: 5 }).ok, false); // у Ozon нужен product_id
  assert.deepEqual(validateLinkInput({ platform: "wb", nm_id: "555", product_id: 9, variant: " M " }).value,
    { platform: "wb", nm_id: 555, product_id: null, variant: "M" });
  assert.deepEqual(validateLinkInput({ platform: "ozon", product_id: 777 }).value,
    { platform: "ozon", nm_id: null, product_id: 777, variant: null });
});

test("у каждого статуса есть подпись и цвет", () => {
  for (const s of ITEM_STATUSES) { assert.ok(ITEM_STATUS_LABELS[s]); assert.ok(ITEM_STATUS_TONE[s]); }
});

test("linkTargets: текстовая позиция → артикулы площадок по справочнику (для «Потребности»)", () => {
  const t = linkTargets([
    { id: 1, code: "K-101", links: [
      { platform: "wb", nm_id: 500 },                                  // карточка WB — все размеры
      { platform: "ozon", product_id: 71, variant: "M" },
      { platform: "ozon", product_id: 72, variant: "L" },
      { platform: "ozon", product_id: 71, variant: "m" },              // дубль той же карточки
    ] },
    { id: 2, code: "Пустой", links: [] },
  ]);
  const keys = (r) => r.targets.map((x) => `${x.platform}:${x.sku_key}`);
  assert.deepEqual(keys(t({ label: " k-101 ", variant: "M" })), ["wb:500", "ozon:71"]);
  assert.deepEqual(keys(t({ label: "K-101", variant: "L" })), ["wb:500", "ozon:72"]);
  assert.deepEqual(keys(t({ label: "K-101", variant: "" })), ["wb:500", "ozon:71", "ozon:72"]);
  assert.deepEqual(keys(t({ label: "K-101", variant: "XL" })), ["wb:500"]);    // своего размера нет — только общая карточка
  const empty = t({ label: "Пустой", variant: "M" });
  assert.equal(empty.article.id, 2);
  assert.deepEqual(empty.targets, []);
  const none = t({ label: "Нет такого", variant: "M" });
  assert.equal(none.article, null);
  assert.deepEqual(none.targets, []);
});

// ---- внутренний артикул (модель) + названия у поставщиков, 16.11.2026 ----
const models = () => [
  { id: 1, code: "BRA-001", name: "Бра гладкое", photo: "data:image/png;base64,AA",
    aliases: [{ id: 11, supplier: "Фабрика А", code: "A-77" }, { id: 12, supplier: "Фабрика Б", code: "Бюст гладкий" }],
    links: [{ platform: "wb", nm_id: 555 }, { platform: "wb", nm_id: 556 }, { platform: "ozon", product_id: 777, variant: "M" }] },
  { id: 2, code: "BRA-002", name: "Бра кружево", aliases: [{ id: 21, supplier: null, code: "C-1" }], links: [{ platform: "ozon", product_id: 900 }] },
  { id: 3, code: "PL-1", name: "Плед", aliases: [], links: [] },
  { id: 4, code: "PL-2", name: "Плед", aliases: [], links: [] },
];

test("модель: порядок сопоставления article_id → код → название модели → поставщик → карточка", () => {
  const m = articleMatcher(models());
  assert.equal(m({ article_id: 2, label: "BRA-001", platform: "wb", nm_id: 555 })?.id, 2); // выбор из списка важнее всего
  assert.equal(m({ label: "bra-001" })?.id, 1);
  assert.equal(m({ label: " бра  кружево " })?.id, 2);
  assert.equal(m({ label: "A-77" })?.id, 1);
  assert.equal(m({ label: "Бюст гладкий", platform: "ozon", product_id: 900 })?.id, 1); // текст раньше карточки
  assert.equal(m({ label: "что-то", platform: "wb", nm_id: 556 })?.id, 1);
});

test("alias normalization: регистр и пробелы в названии поставщика не мешают", () => {
  assert.equal(articleMatcher(models())({ label: "  бюст   ГЛАДКИЙ " })?.id, 1);
});

test("dead article_id: модель удалена (нет в справочнике) — позиция идёт по тексту", () => {
  const m = articleMatcher(models());
  assert.equal(m({ article_id: 99, label: "C-1" })?.id, 2);
  assert.equal(m({ article_id: 99, label: "нет такого" }), null);
});

test("ambiguous name: одинаковое название у двух моделей — по названию не сопоставляется", () => {
  const m = articleMatcher(models());
  assert.equal(m({ label: "Плед" }), null);
  assert.equal(m({ label: "PL-2" })?.id, 4);
});

test("linkTargets: через название поставщика и через article_id", () => {
  const t = linkTargets(models());
  const keys = (r) => r.targets.map((x) => `${x.platform}:${x.sku_key}`);
  assert.deepEqual(keys(t({ label: "A-77", variant: "M" })), ["wb:555", "wb:556", "ozon:777"]);
  assert.deepEqual(keys(t({ article_id: 2, label: "A-77", variant: "" })), ["ozon:900"]);
});

test("buildItems: фото модели, позиции разных поставщиков — один товар", () => {
  const b = [{ order: order({ id: 1, supplier: "Фабрика А" }), lines: [line({ id: 1, label: "A-77", qty: 10 })] },
    { order: order({ id: 2, supplier: "Фабрика Б" }), lines: [line({ id: 2, order_id: 2, label: "Бюст гладкий", qty: 5, photo: "x" }),
      line({ id: 3, order_id: 2, label: "без модели", qty: 1, article_id: 1 })] }];
  const groups = groupRows(buildItems(b, { today: "2026-11-15", directory: models() }).rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, "a:1");
  assert.equal(groups[0].label, "BRA-001");
  assert.equal(groups[0].qty, 16);
  assert.equal(groups[0].photo, "data:image/png;base64,AA");
});

test("validateAliasInput", () => {
  assert.equal(validateAliasInput({ code: " " }).ok, false);
  assert.deepEqual(validateAliasInput({ code: " A-77 ", supplier: " Фабрика " }).value, { code: "A-77", supplier: "Фабрика" });
  assert.deepEqual(validateAliasInput({ code: "x", supplier: "" }).value, { code: "x", supplier: null });
});

test("alias conflict: код или название поставщика другой модели — ошибка; своё — можно", () => {
  const d = models();
  assert.match(directoryConflict(d, { aliasCode: "bra-002" }, 1), /BRA-002/);    // код другой модели
  assert.match(directoryConflict(d, { aliasCode: " c-1 " }, 1), /BRA-002/);      // название поставщика другой модели
  assert.match(directoryConflict(d, { code: "A-77" }, 2), /BRA-001/);            // новый код = чужое название поставщика
  assert.match(directoryConflict(d, { code: "bra-001" }, null), /BRA-001/);      // код занят
  assert.equal(directoryConflict(d, { aliasCode: "BRA-001" }, 1), null);         // своё совпадение допустимо
  assert.equal(directoryConflict(d, { code: "BRA-001", aliasCode: "A-77" }, 1), null);
  assert.equal(directoryConflict(d, { aliasCode: "новое" }, 1), null);
});
