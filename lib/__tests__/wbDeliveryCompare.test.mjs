// «Было → стало» карты доставки WB — чистое ядро. Спека docs/superpowers/specs/2026-12-20-wb-delivery-compare-design.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultCompareDates, SUPPLY_AFTER_DAYS, supplyCompareDates, SAME_HOURS, compareSnapshots,
} from "../wbDelivery.js";

const row = (pc, nm, size, hours, wh = 77, dist = 500) => ({
  point_code: pc, nm_id: nm, size_name: size, in_stock: hours != null, hours,
  wh_id: hours != null ? wh : null, dist_km: hours != null ? dist : null, qty_at_wh: hours != null ? 5 : null,
});
const PTS = [
  { code: "msk", city: "Москва", dest: 1 },
  { code: "vvo", city: "Владивосток", dest: 2 },
  { code: "nsk", city: "Новосибирск", dest: 3 },
  { code: "xxx", city: "Нигде", dest: null },
];

test("даты по умолчанию: стало — последний, было — не позже чем за 7 дней", () => {
  assert.deepEqual(defaultCompareDates(["2026-12-20", "2026-12-13", "2026-12-12", "2026-12-18"]), { from: "2026-12-13", to: "2026-12-20" });
  // истории меньше 7 дней — самый ранний
  assert.deepEqual(defaultCompareDates(["2026-12-18", "2026-12-20"]), { from: "2026-12-18", to: "2026-12-20" });
  // один снимок — сравнивать не с чем
  assert.deepEqual(defaultCompareDates(["2026-12-20"]), { from: null, to: "2026-12-20" });
  assert.deepEqual(defaultCompareDates([]), { from: null, to: null });
});

const D = ["2026-12-18", "2026-12-20", "2026-12-24", "2026-12-28", "2026-12-30"];
test("кнопка поставки: было — строго до поставки, стало — через N дней после приёмки", () => {
  assert.deepEqual(SUPPLY_AFTER_DAYS, [3, 7, 14]);
  const r = supplyCompareDates({ date: "2026-12-20", dateClose: "2026-12-21" }, D, 7);
  assert.deepEqual([r.from, r.to, r.reason, r.note], ["2026-12-18", "2026-12-28", null, null]);
  assert.equal(supplyCompareDates({ date: "2026-12-20", dateClose: "2026-12-21" }, D, 3).to, "2026-12-24");
  // N дней ещё не прошло — последний снимок, подпись
  const late = supplyCompareDates({ date: "2026-12-20", dateClose: "2026-12-21" }, D, 14);
  assert.deepEqual([late.to, late.note], ["2026-12-30", "too_early"]);
});

test("поставка раньше первого замера — сравнения нет", () => {
  const r = supplyCompareDates({ date: "2026-12-16", dateClose: null }, D, 7);
  assert.deepEqual([r.from, r.to, r.reason, r.firstDate], [null, null, "no_before", "2026-12-18"]);
});

test("поставка не принята — стало = последний снимок", () => {
  const r = supplyCompareDates({ date: "2026-12-24", dateClose: null }, D, 7);
  assert.deepEqual([r.from, r.to, r.reason, r.note], ["2026-12-20", "2026-12-30", null, "not_accepted"]);
});

test("после поставки замеров ещё нет", () => {
  const r = supplyCompareDates({ date: "2026-12-31", dateClose: null }, D, 7);
  assert.deepEqual([r.from, r.to, r.reason], ["2026-12-30", null, "no_after"]);
});

test("сравнение: быстрее/медленнее/без изменений, новый склад, итог", () => {
  assert.equal(SAME_HOURS, 1);
  const before = [row("msk", 1, "S", 24), row("vvo", 1, "S", 161, 10, 7000), row("vvo", 1, "M", 169, 10, 7000), row("nsk", 1, "S", 60)];
  const after = [row("msk", 1, "S", 24.5), row("vvo", 1, "S", 40, 20, 30), row("vvo", 1, "M", 36, 20, 30), row("nsk", 1, "S", 80)];
  const c = compareSnapshots(PTS, before, after, {});
  const by = Object.fromEntries(c.cities.map((x) => [x.code, x]));
  assert.equal(by.xxx, undefined); // без dest — не сравниваем
  assert.deepEqual([by.vvo.before, by.vvo.after, by.vvo.diff], [165, 38, -127]);
  const it = by.vvo.items[0];
  assert.deepEqual([it.nmId, it.before.status, it.before.whId, it.before.distKm, it.after.whId, it.newWh], [1, "ok", 10, 7000, 20, true]);
  assert.equal(by.nsk.diff, 20);
  assert.equal(by.msk.items[0].newWh, false);
  assert.deepEqual(c.summary, { faster: 1, slower: 1, same: 1, noData: 0 });
  // сортировка по разнице: сильнее всего ускорились — первыми
  assert.deepEqual(c.cities.map((x) => x.code), ["vvo", "msk", "nsk"]);
});

test("нет в наличии и не замерялся — разница не считается", () => {
  const before = [row("msk", 1, "S", 30), row("msk", 2, "S", 50), row("msk", 3, "S", null)];
  const after = [row("msk", 1, "S", null), row("msk", 3, "S", 20), row("msk", 4, "S", 40)];
  const c = compareSnapshots(PTS, before, after, {});
  const items = Object.fromEntries(c.cities.find((x) => x.code === "msk").items.map((i) => [i.nmId, i]));
  assert.deepEqual([items[1].before.status, items[1].after.status, items[1].diff], ["ok", "out_of_stock", null]);
  assert.deepEqual([items[2].after.status, items[2].diff], ["absent", null]);
  assert.deepEqual([items[3].before.status, items[3].diff], ["out_of_stock", null]);
  assert.deepEqual([items[4].before.status, items[4].after.hours], ["absent", 40]);
  // город сравнивается только по товарам в наличии на обеих датах — здесь таких нет, разницы нет
  const msk = c.cities.find((x) => x.code === "msk");
  assert.deepEqual([msk.before, msk.after, msk.diff, msk.n], [null, null, null, 0]);
  assert.deepEqual(c.summary, { faster: 0, slower: 0, same: 0, noData: 3 });
});

test("город — по товарам, сравнимым на обеих датах (появился/пропал товар не двигает итог)", () => {
  const before = [row("msk", 1, "S", 30), row("msk", 2, "S", 100)];
  const after = [row("msk", 1, "S", 30), row("msk", 2, "S", null), row("msk", 3, "S", 10)];
  const msk = compareSnapshots(PTS, before, after, {}).cities.find((x) => x.code === "msk");
  assert.deepEqual([msk.before, msk.after, msk.diff, msk.n], [30, 30, 0, 1]);
});

test("фильтр товара и размера", () => {
  const before = [row("msk", 1, "S", 30), row("msk", 1, "M", 90), row("msk", 2, "S", 10)];
  const after = [row("msk", 1, "S", 20), row("msk", 1, "M", 60), row("msk", 2, "S", 10)];
  const c = compareSnapshots(PTS, before, after, { nmId: "1", size: "M" });
  const msk = c.cities.find((x) => x.code === "msk");
  assert.deepEqual([msk.before, msk.after, msk.items.length], [90, 60, 1]);
});

test("без снимка «было» — пустое сравнение", () => {
  assert.deepEqual(compareSnapshots(PTS, null, [row("msk", 1, "S", 20)], {}), { cities: [], summary: { faster: 0, slower: 0, same: 0, noData: 0 } });
});

test("поставка без приёмки дольше 10 дней — «возможно, не состоялась»", async () => {
  const { STALLED_SUPPLY_DAYS, isStalledSupply } = await import("../wbDelivery.js");
  assert.equal(STALLED_SUPPLY_DAYS, 10);
  assert.equal(isStalledSupply({ date: "2026-12-04", dateClose: null }, "2026-12-20"), true);
  assert.equal(isStalledSupply({ date: "2026-12-10", dateClose: null }, "2026-12-20"), false);
  assert.equal(isStalledSupply({ date: "2026-11-11", dateClose: "2026-11-15" }, "2026-12-20"), false);
});
