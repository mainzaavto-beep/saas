// «Производственный план»: чистое ядро lib/productionPlan.js. Запуск: node --test lib/__tests__/productionPlan.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  PLAN_MONTHS, PLANNED, PHOTO_MAX_CHARS, addMonths, monthEnd, planHorizon, planColumns, bucketOf, planItemDates,
  validatePlanInput, validatePhotoInput, orderEntries, planEntries, buildPlanGrid, photoFor, knownProducts,
} from "../productionPlan.js";
import { buildItems } from "../purchaseItems.js";

const TODAY = "2026-11-15"; // воскресенье; понедельник недели — 09.11

test("горизонт: текущий месяц + 5 следующих", () => {
  assert.equal(addMonths("2026-11-15", 2), "2027-01-01");
  assert.equal(monthEnd("2027-02-10"), "2027-02-28");
  assert.deepEqual(planHorizon(TODAY), { today: TODAY, start: "2026-11-01", weekStart: "2026-11-09", end: "2027-04-30" });
});

test("колонки-месяцы: шесть, первая — текущая", () => {
  const cols = planColumns(TODAY, "month");
  assert.equal(cols.length, PLAN_MONTHS);
  assert.deepEqual(cols.map((c) => c.key), ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04"]);
  assert.equal(cols[0].current, true);
  assert.equal(cols[0].label, "ноябрь 2026");
  assert.equal(cols[5].to, "2027-04-30");
});

test("колонки-недели: с понедельника текущей недели до конца горизонта, без дыр", () => {
  const cols = planColumns(TODAY, "week");
  assert.equal(cols[0].key, "2026-11-09");
  assert.equal(cols[0].current, true);
  assert.equal(cols[0].label, "09.11");
  const last = cols[cols.length - 1];
  assert.ok(last.from <= "2027-04-30" && last.to >= "2027-04-30");
  for (let i = 1; i < cols.length; i++) assert.equal(new Date(cols[i].from) - new Date(cols[i - 1].from), 7 * 86400000);
  // неделя 30.11–06.12 начинается в ноябре → месяц шапки ноябрь; первая неделя месяца считается по своему началу
  assert.equal(cols.find((c) => c.key === "2026-11-30").month, "2026-11");
  assert.equal(cols.find((c) => c.key === "2026-12-07").month, "2026-12");
});

test("первая неделя, начавшаяся в прошлом месяце, идёт в шапку текущего", () => {
  const cols = planColumns("2026-12-02", "week"); // понедельник — 30.11
  assert.equal(cols[0].key, "2026-11-30");
  assert.equal(cols[0].month, "2026-12");
});

test("bucketOf: просрочено / позже / своя колонка одинаково в неделях и месяцах", () => {
  for (const scale of ["week", "month"]) {
    assert.equal(bucketOf("2026-11-14", false, { today: TODAY, scale }), "late");
    assert.equal(bucketOf("2027-05-01", false, { today: TODAY, scale }), "later");
    assert.equal(bucketOf("2027-05-01", true, { today: TODAY, scale }), "later");
    assert.equal(bucketOf(null, false, { today: TODAY, scale }), null);
  }
  assert.equal(bucketOf(TODAY, false, { today: TODAY, scale: "week" }), "2026-11-09");
  assert.equal(bucketOf(TODAY, false, { today: TODAY, scale: "month" }), "2026-11");
  assert.equal(bucketOf("2027-04-30", false, { today: TODAY, scale: "week" }), "2027-04-26");
  assert.equal(bucketOf("2027-04-30", false, { today: TODAY, scale: "month" }), "2027-04");
  // сделанное: в прошлом — в своей колонке, раньше начала сетки — не показывается
  assert.equal(bucketOf("2026-11-10", true, { today: TODAY, scale: "week" }), "2026-11-09");
  assert.equal(bucketOf("2026-11-05", true, { today: TODAY, scale: "week" }), null);
  assert.equal(bucketOf("2026-11-05", true, { today: TODAY, scale: "month" }), "2026-11");
  assert.equal(bucketOf("2026-10-31", true, { today: TODAY, scale: "month" }), null);
});

test("planItemDates: вторая дата считается на лету (±25 дн)", () => {
  assert.deepEqual(planItemDates({ prod_dt: "2027-01-10" }),
    { prodDt: "2027-01-10", deliveryDt: "2027-02-04", prodDefault: false, deliveryDefault: true });
  assert.deepEqual(planItemDates({ delivery_dt: "2027-02-04" }),
    { prodDt: "2027-01-10", deliveryDt: "2027-02-04", prodDefault: true, deliveryDefault: false });
  assert.deepEqual(planItemDates({ prod_dt: "2027-01-10", delivery_dt: "2027-03-01" }),
    { prodDt: "2027-01-10", deliveryDt: "2027-03-01", prodDefault: false, deliveryDefault: false });
});

test("validatePlanInput", () => {
  const ok = validatePlanInput({ label: "  Плед  ", variant: " XL ", qty: "120", prod_dt: "2027-01-10", supplier: "", note: " x " });
  assert.deepEqual(ok, { ok: true, value: { label: "Плед", variant: "XL", qty: 120, supplier: null, note: "x",
    prod_dt: "2027-01-10", delivery_dt: null } });
  assert.equal(validatePlanInput({ label: "", qty: 1, prod_dt: "2027-01-10" }).ok, false);
  assert.equal(validatePlanInput({ label: "a", qty: 0, prod_dt: "2027-01-10" }).ok, false);
  assert.equal(validatePlanInput({ label: "a", qty: 1.5, prod_dt: "2027-01-10" }).ok, false);
  assert.equal(validatePlanInput({ label: "a", qty: 1 }).ok, false, "нужна хотя бы одна дата");
  assert.equal(validatePlanInput({ label: "a", qty: 1, prod_dt: "10.01.2027" }).ok, false);
  assert.equal(validatePlanInput({ label: "a", qty: 1, prod_dt: "2027-02-30" }).ok, false, "несуществующая дата");
  assert.equal(validatePlanInput({ label: "a", qty: 1, prod_dt: "2027-02-10", delivery_dt: "2027-02-01" }).ok, false);
  assert.equal(validatePlanInput({ label: "a", qty: 1, delivery_dt: "2027-02-01" }).ok, true);
});

test("validatePhotoInput", () => {
  const img = "data:image/jpeg;base64,AAAA";
  assert.deepEqual(validatePhotoInput({ key: "l:плед", photo: img }), { ok: true, value: { key: "l:плед", photo: img } });
  assert.deepEqual(validatePhotoInput({ key: "a:12" }), { ok: true, value: { key: "a:12" } });
  assert.equal(validatePhotoInput({ key: "x:1", photo: img }).ok, false);
  assert.equal(validatePhotoInput({ key: "a:1x", photo: img }).ok, false);
  assert.equal(validatePhotoInput({ key: "l:плед", photo: "data:image/svg+xml;base64,AAAA" }).ok, false);
  assert.equal(validatePhotoInput({ key: "l:плед", photo: "https://example.com/a.jpg" }).ok, false);
  assert.equal(validatePhotoInput({ key: "l:плед", photo: `data:image/png;base64,${"A".repeat(PHOTO_MAX_CHARS)}` }).ok, false);
});

// Заказ от 01.11: позиция 100 шт, 40 отправлено (в пути, eta 20.12) → остаток 60 (производство 01.12, доставка 26.12).
function bundle() {
  return {
    order: { id: 7, order_no: "7", supplier: "Фабрика", order_dt: "2026-11-01", status: "production" },
    lines: [{ id: 70, order_id: 7, label: "Плед Узор", variant: "M", qty: 100, photo: "http://x/p.jpg" },
      { id: 71, order_id: 7, label: "Плед Узор", variant: "L", qty: 30, stage: "ready" }],
    shipments: [{ id: 5, order_id: 7, shipment_no: "S1", status: "transit", eta: "2026-12-20" }],
    shipmentLines: [{ shipment_id: 5, line_id: 70, qty_shipped: 40 }],
    payments: [], calc: null,
  };
}

test("orderEntries: одна запись на часть позиции, количество сохраняется", () => {
  const { rows } = buildItems([bundle()], { today: TODAY, directory: [] });
  const entries = orderEntries(rows);
  const sumParts = rows.flatMap((r) => r.parts).reduce((s, p) => s + p.qty, 0);
  assert.equal(entries.reduce((s, e) => s + e.qty, 0), sumParts);
  assert.equal(sumParts, 130);
  const rest = entries.find((e) => e.id === "o:70:rest");
  assert.equal(rest.qty, 60);
  assert.equal(rest.prodDt, "2026-12-01");
  assert.equal(rest.deliveryDt, "2026-12-26");
  assert.equal(rest.prodDone, false);
  assert.equal(rest.deliveryDone, false);
  assert.equal(rest.groupKey, "l:плед узор");
  const shipped = entries.find((e) => e.id === "o:70:5");
  assert.equal(shipped.qty, 40);
  assert.equal(shipped.prodDone, true);
  assert.equal(shipped.deliveryDt, "2026-12-20");
  assert.equal(shipped.deliveryDone, false);
  const ready = entries.find((e) => e.id === "o:71:rest");
  assert.equal(ready.prodDone, true, "этап «готов к отправке» — производство сделано");
});

test("planEntries: ключ товара — справочник по коду, иначе название", () => {
  const directory = [{ id: 3, code: "NG-1", links: [] }];
  const [a, b] = planEntries([
    { id: 1, label: " ng-1 ", variant: "M", qty: 10, prod_dt: "2027-01-10" },
    { id: 2, label: "Плед  Узор", qty: 5, delivery_dt: "2027-03-01", supplier: "Фабрика", note: "к сезону" },
  ], directory);
  assert.equal(a.groupKey, "a:3");
  assert.equal(a.groupLabel, "NG-1");
  assert.equal(a.status, PLANNED);
  assert.equal(a.deliveryDt, "2027-02-04");
  assert.equal(a.ownDeliveryDt, null);
  assert.equal(b.groupKey, "l:плед узор");
  assert.equal(b.prodDt, "2027-02-04");
  assert.equal(b.planId, 2);
  assert.equal(b.note, "к сезону");
});

function entries() {
  const { rows } = buildItems([bundle()], { today: TODAY, directory: [] });
  return [...orderEntries(rows), ...planEntries([
    { id: 1, label: "Плед Узор", variant: "M", qty: 200, prod_dt: "2027-02-10" },
    { id: 2, label: "Плед Узор", variant: "S", qty: 50, prod_dt: "2027-06-01" },
    { id: 3, label: "Накидка", variant: "", qty: 10, delivery_dt: "2026-11-10" },
  ], [])];
}

test("buildPlanGrid «Производство»: заказ и план в одной строке товара, сделанное скрыто", () => {
  const g = buildPlanGrid(entries(), { mode: "production", scale: "month", today: TODAY });
  assert.deepEqual(g.columns.map((c) => c.key), ["late", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "later"]);
  assert.deepEqual(g.groups.map((x) => x.label), ["Накидка", "Плед Узор"]);
  const pled = g.groups[1];
  assert.equal(pled.cells["2026-12"].ordered, 60);
  assert.equal(pled.cells["2026-12"].status, "production");
  assert.equal(pled.cells["2027-02"].planned, 200);
  assert.equal(pled.cells["2027-02"].status, null);
  assert.equal(pled.cells.later.planned, 50);
  assert.equal(pled.total, 310);
  assert.equal(pled.ordered, 60);
  assert.equal(pled.planned, 250);
  assert.equal(pled.photo, "http://x/p.jpg");
  assert.deepEqual(pled.sizes.map((s) => s.variant), ["S", "M"]);
  assert.equal(pled.sizes[1].total, 260);
  assert.equal(g.hidden.done, 70, "отправленные 40 и готовые 30 — производство сделано");
  // накидка: доставка 10.11 → производство 16.10 — просрочено
  assert.equal(g.groups[0].cells.late.planned, 10);
  assert.equal(g.totals.late, 10);
  assert.equal(g.totals.total, 320);
  assert.equal(g.totals.cells["2026-12"].qty, 60);
});

test("buildPlanGrid «Поставки»: отправленное стоит на дате приезда", () => {
  const g = buildPlanGrid(entries(), { mode: "delivery", scale: "week", today: TODAY });
  const pled = g.groups.find((x) => x.label === "Плед Узор");
  assert.equal(pled.cells["2026-12-14"].ordered, 40);       // eta 20.12
  assert.equal(pled.cells["2026-12-14"].status, "transit");
  assert.equal(pled.cells["2026-12-21"].ordered, 90);       // 26.12: остаток 60 + готовые 30
  assert.equal(pled.cells["2026-12-21"].status, "production", "статус ячейки — самая отстающая часть");
  assert.equal(pled.cells["2027-03-01"].planned, 200);      // 10.02 + 25 дн = 07.03
  assert.equal(g.hidden.done, 0);
  assert.equal(g.totals.ordered, 130);
  // сумма ячеек строки = «Всего» строки
  for (const x of g.groups) assert.equal(Object.values(x.cells).reduce((s, c) => s + c.qty, 0), x.total);
  assert.equal(Object.values(g.totals.cells).reduce((s, c) => s + c.qty, 0), g.totals.total);
});

test("buildPlanGrid showDone: сделанное в своей колонке, не «просрочено»", () => {
  const g = buildPlanGrid(entries(), { mode: "production", scale: "month", today: TODAY, showDone: true });
  const pled = g.groups.find((x) => x.label === "Плед Узор");
  assert.equal(pled.cells["2026-12"].qty, 130);
  assert.equal(pled.cells["2026-12"].done, 70);
  assert.equal(g.hidden.done, 0);
});

test("buildPlanGrid: пустые записи — пустая сетка с шестью месяцами", () => {
  const g = buildPlanGrid([], { mode: "delivery", scale: "month", today: TODAY });
  assert.equal(g.groups.length, 0);
  assert.equal(g.columns.length, 6);
  assert.equal(g.totals.total, 0);
});

test("photoFor: своё по ключу → своё по названию → каталог", () => {
  const group = { key: "a:3", label: "NG-1", labels: ["ng-1", "плед узор"], photo: "cat.jpg" };
  assert.equal(photoFor(group, { "a:3": "own" }), "own");
  assert.equal(photoFor(group, { "l:плед узор": "byLabel" }), "byLabel");
  assert.equal(photoFor(group, {}), "cat.jpg");
  assert.equal(photoFor({ key: "l:x", label: "X", labels: [] }, {}, { "l:x": "dir.jpg" }), "dir.jpg");
  assert.equal(photoFor({ key: "l:x", label: "X", labels: [] }, {}), null);
});

test("knownProducts: товары и размеры из заказов и плана", () => {
  const list = knownProducts(entries());
  const pled = list.find((p) => p.label === "Плед Узор");
  assert.deepEqual(pled.sizes, ["S", "M", "L"]);
  assert.equal(pled.supplier, "Фабрика");
});

test("buildPlanGrid «Общий»: запись стоит и на производстве, и на приезде; «Всего» — один раз", () => {
  const g = buildPlanGrid(entries(), { mode: "all", scale: "month", today: TODAY });
  const pled = g.groups.find((x) => x.label === "Плед Узор");
  // остаток 60: производство 01.12 и приезд 26.12 — одна колонка декабря, два события
  const dec = pled.cells["2026-12"];
  assert.equal(dec.kinds.production.ordered, 60);
  assert.equal(dec.kinds.delivery.ordered, 130, "приезд: остаток 60 + отправленные 40 + готовые 30");
  assert.equal(dec.qty, 130, "в ячейке запись считается один раз");
  // план 200: производство 10.02 (февраль), приезд 07.03 (март)
  assert.equal(pled.cells["2027-02"].kinds.production.planned, 200);
  assert.equal(pled.cells["2027-02"].kinds.delivery, undefined);
  assert.equal(pled.cells["2027-03"].kinds.delivery.planned, 200);
  assert.equal(pled.total, 380, "130 заказано + 250 план — без удвоения");
  assert.equal(g.hidden.byKind.production, 70, "сделанное производство скрыто по своему событию");
  assert.equal(g.hidden.done, 0, "приезд тех же штук ещё не сделан — запись видна");
});

test("planColumns «Дни»: с сегодня до конца горизонта, выходные помечены", () => {
  const cols = planColumns(TODAY, "day");
  assert.equal(cols[0].key, TODAY);
  assert.equal(cols[0].weekend, true, "15.11.2026 — воскресенье");
  assert.equal(cols[1].dow, 0);
  assert.equal(cols[cols.length - 1].key, "2027-04-30");
  assert.equal(cols.length, 167);
  assert.equal(bucketOf("2026-12-26", false, { today: TODAY, scale: "day" }), "2026-12-26");
  assert.equal(bucketOf("2026-11-14", true, { today: TODAY, scale: "day" }), null);
  const g = buildPlanGrid(entries(), { mode: "delivery", scale: "day", today: TODAY });
  assert.equal(g.groups.find((x) => x.label === "Плед Узор").cells["2026-12-20"].ordered, 40);
});
