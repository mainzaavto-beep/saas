// Карта доставки WB — чистое ядро (lib/wbDelivery.js). Спека docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUCKETS, bucketOf, STALE_HOURS, isStale, pointSummary, pointsView, subjectFill,
  MIN_FACT_N, factCompare, worstItems,
} from "../wbDelivery.js";

const row = (nm, size, hours, extra = {}) => ({
  nm_id: nm, size_name: size, in_stock: hours != null, hours,
  dist_km: hours != null ? hours * 10 : null, wh_id: hours != null ? 77 : null, qty_at_wh: hours != null ? 5 : null, ...extra,
});

test("bucketOf границы", () => {
  assert.deepEqual(BUCKETS, [24, 48, 72, 120]);
  assert.equal(bucketOf(24), 0);
  assert.equal(bucketOf(25), 1);
  assert.equal(bucketOf(48), 1);
  assert.equal(bucketOf(120), 3);
  assert.equal(bucketOf(121), 4);
  assert.equal(bucketOf(null), null);
  assert.equal(bucketOf(undefined), null);
});

test("out-of-stock не входит в медиану", () => {
  const rows = [row(1, "S", 30), row(1, "M", 50), row(1, "L", null)];
  assert.deepEqual(pointSummary(rows, {}), { hours: 40, n: 2, outOfStock: 1 });
  assert.deepEqual(pointSummary([row(1, "L", null)], {}), { hours: null, n: 0, outOfStock: 1 });
});

test("срок точки — медиана по товарам, не по размерам", () => {
  // товар 1: 3 размера по 100 ч; товар 2: один размер 20 ч → по товарам [100, 20] → 60 (по размерам было бы 100)
  const rows = [row(1, "S", 100), row(1, "M", 100), row(1, "L", 100), row(2, "0", 20)];
  assert.deepEqual(pointSummary(rows, {}), { hours: 60, n: 4, outOfStock: 0 });
  assert.equal(pointSummary(rows, { nmId: 1 }).hours, 100);
});

test("фильтр товара и размера", () => {
  const rows = [row(1, "S", 30), row(1, "M", 50), row(2, "S", 100), row(2, "M", 200)];
  assert.equal(pointSummary(rows, { nmId: 2 }).hours, 150);
  assert.deepEqual(pointSummary(rows, { nmId: 1, size: "M" }), { hours: 50, n: 1, outOfStock: 0 });
  assert.equal(pointSummary(rows, { nmId: "2", size: "S" }).hours, 100); // nm из URL — строка
});

const PTS = [
  { code: "nsk", city: "Новосибирск", subject: "Новосибирская область", fo: "Сибирский федеральный округ", cluster: "c", dest: 1, lat: 55.03, lon: 82.92 },
  { code: "krs", city: "Красноярск", subject: "Красноярский край", fo: "Сибирский федеральный округ", cluster: "c", dest: 2, lat: 56.02, lon: 92.89 },
  { code: "xxx", city: "Нигде", subject: "Нигдешняя область", fo: "Сибирский федеральный округ", cluster: "c", dest: null, lat: 50, lon: 80 },
  { code: "zzz", city: "Пусто", subject: "Пустая область", fo: "Дальневосточный федеральный округ", cluster: "c", dest: 3, lat: 50, lon: 130 },
];
const BY = { nsk: [row(1, "S", 50), row(1, "M", 54)], krs: [row(1, "S", 77)] };

test("точка без dest/без строк", () => {
  const v = pointsView(PTS, BY, {});
  const by = Object.fromEntries(v.map((p) => [p.code, p]));
  assert.equal(by.nsk.status, "ok");
  assert.equal(by.nsk.hours, 52);
  assert.equal(by.nsk.bucket, 2);
  assert.deepEqual([by.xxx.status, by.xxx.hours, by.xxx.bucket], ["no_dest", null, null]);
  assert.deepEqual([by.zzz.status, by.zzz.hours, by.zzz.bucket], ["no_data", null, null]);
  // товар есть в снимке точки, но ни одного размера в наличии → out_of_stock, не «нет данных»
  const oos = pointsView(PTS, { ...BY, krs: [row(5, "S", null), row(5, "M", null)] }, { nmId: 5 });
  const k = oos.find((p) => p.code === "krs");
  assert.deepEqual([k.status, k.hours, k.bucket, k.outOfStock], ["out_of_stock", null, null, 2]);
  // фильтр без строк у точки → no_data, не 0
  assert.equal(Object.fromEntries(pointsView(PTS, BY, { nmId: 9 }).map((p) => [p.code, p.status])).nsk, "no_data");
});

test("субъект без своей точки берёт ближайшую своего ФО", () => {
  const v = pointsView(PTS, BY, {});
  const subjects = [
    { name: "Новосибирская область", fo: "Сибирский федеральный округ", centroid: [80.0, 55.5] },
    { name: "Томская область", fo: "Сибирский федеральный округ", centroid: [84.0, 58.5] },
    { name: "Иркутская область", fo: "Сибирский федеральный округ", centroid: [105.0, 56.0] },
    { name: "Амурская область", fo: "Дальневосточный федеральный округ", centroid: [128.0, 53.0] },
  ];
  const f = subjectFill(subjects, v);
  assert.deepEqual(f.get("Новосибирская область"), { hours: 52, bucket: 2, pointCode: "nsk", estimated: false });
  assert.deepEqual(f.get("Томская область"), { hours: 52, bucket: 2, pointCode: "nsk", estimated: true });
  assert.equal(f.get("Иркутская область").pointCode, "krs");
  assert.deepEqual(f.get("Амурская область"), { hours: null, bucket: null, pointCode: null, estimated: false });
});

test("stale после 26 ч", () => {
  assert.equal(STALE_HOURS, 26);
  assert.equal(isStale("2026-12-17T04:30:00Z", "2026-12-18T06:29:00Z"), false);
  assert.equal(isStale("2026-12-17T04:30:00Z", "2026-12-18T06:31:00Z"), true);
  assert.equal(isStale(null, "2026-12-18T06:31:00Z"), true);
});

test("мало данных", () => {
  assert.equal(MIN_FACT_N, 10);
  assert.equal(factCompare(48, { medianDays: 3, n: 9 }).enough, false);
  assert.deepEqual(factCompare(48, { medianDays: 3, n: 10 }), { promiseDays: 2, factDays: 3, enough: true });
  assert.deepEqual(factCompare(null, null), { promiseDays: null, factDays: null, enough: false });
});

test("worstItems — худшие по сроку, только в наличии", () => {
  const rows = [row(1, "S", 30), row(2, "M", 90), row(3, "L", null), row(4, "XL", 60)];
  const w = worstItems(rows, 2);
  assert.deepEqual(w.map((x) => x.nmId), [2, 4]);
  assert.deepEqual(w[0], { nmId: 2, size: "M", hours: 90, distKm: 900, whId: 77, qtyAtWh: 5 });
  assert.equal(worstItems(rows).length, 3);
});
