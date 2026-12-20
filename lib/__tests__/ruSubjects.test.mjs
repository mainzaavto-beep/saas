import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { SUBJECT_FO } from "../ruSubjects.js";
import { VIEW_W, VIEW_H } from "../ruProjection.js";

const FILE = new URL("../../public/geo/ru-subjects.json", import.meta.url);
const FO = [
  "Центральный федеральный округ", "Северо-Западный федеральный округ", "Южный федеральный округ",
  "Северо-Кавказский федеральный округ", "Приволжский федеральный округ", "Уральский федеральный округ",
  "Сибирский федеральный округ", "Дальневосточный федеральный округ",
];
// субъекты 12 точек из миграции 094 (= wb_orders.region_name)
const POINT_SUBJECTS = ["Москва", "Воронежская область", "Санкт-Петербург", "Республика Татарстан", "Самарская область",
  "Краснодарский край", "Республика Дагестан", "Свердловская область", "Новосибирская область", "Красноярский край",
  "Хабаровский край", "Приморский край"];

const raw = fs.readFileSync(FILE);
const geo = JSON.parse(raw);
const xs = (path) => [...path.matchAll(/[ML]?(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])]);

test("файл контуров: размер, viewBox, имена и ФО как в заказах WB", () => {
  assert.ok(raw.length < 400000, `размер ${raw.length}`);
  assert.equal(geo.viewBox, `0 0 ${VIEW_W} ${VIEW_H}`);
  const names = geo.subjects.map((s) => s.name);
  assert.equal(new Set(names).size, names.length, "имена уникальны");
  for (const s of geo.subjects) {
    assert.equal(SUBJECT_FO[s.name], s.fo, s.name);
    assert.ok(FO.includes(s.fo), `${s.name}: ${s.fo}`);
    assert.ok(s.path.startsWith("M") && s.path.length > 20, s.name);
    assert.equal(s.centroid.length, 2, s.name);
    for (const [x, y] of xs(s.path)) assert.ok(x >= 0 && x <= VIEW_W && y >= 0 && y <= VIEW_H, `${s.name}: ${x},${y}`);
  }
  for (const n of POINT_SUBJECTS) assert.ok(names.includes(n), n);
});

test("решение владельца 20.12.2026: Крым, Севастополь и 4 новых региона — субъекты РФ, всего 89", () => {
  const names = geo.subjects.map((s) => s.name);
  for (const n of ["Республика Крым", "Севастополь", "Донецкая Народная Республика", "Луганская Народная Республика",
    "Запорожская область", "Херсонская область"]) {
    assert.ok(names.includes(n), n);
    assert.equal(SUBJECT_FO[n], "Южный федеральный округ", n);
  }
  assert.equal(geo.subjects.length, 89);
  assert.equal(Object.keys(SUBJECT_FO).length, 89);
});

test("Чукотка не перескакивает через всю карту; города федерального значения рисуются поверх областей", () => {
  const chu = geo.subjects.find((s) => s.name === "Чукотский автономный округ");
  assert.ok(chu);
  for (const [x] of xs(chu.path)) assert.ok(x > VIEW_W / 2, `x=${x}`);
  const idx = (n) => geo.subjects.findIndex((s) => s.name === n);
  assert.ok(idx("Москва") > idx("Московская область"));
  assert.ok(idx("Санкт-Петербург") > idx("Ленинградская область"));
  assert.ok(idx("Севастополь") > idx("Республика Крым"));
});
