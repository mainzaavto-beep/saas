import { test } from "node:test";
import assert from "node:assert/strict";
import { project, VIEW_W, VIEW_H } from "../ruProjection.js";

test("города внутри viewBox, запад левее востока, юг ниже севера", () => {
  const cities = { msk: [37.62, 55.76], spb: [30.31, 59.94], mkh: [47.5, 42.98], vvo: [131.89, 43.12], nsk: [82.92, 55.03] };
  for (const [code, [lo, la]] of Object.entries(cities)) {
    const [x, y] = project(lo, la);
    assert.ok(x > 0 && x < VIEW_W && y > 0 && y < VIEW_H, `${code}: ${x},${y}`);
  }
  assert.ok(project(...cities.msk)[0] < project(...cities.nsk)[0]);
  assert.ok(project(...cities.nsk)[0] < project(...cities.vvo)[0]);
  assert.ok(project(...cities.spb)[1] < project(...cities.mkh)[1]);
});

test("Чукотка за 180° не перескакивает на запад", () => {
  const [xE] = project(-170, 66);       // восток Чукотки, долгота < 0
  const [xW] = project(175, 66);
  assert.ok(xE > VIEW_W / 2 && xE > xW, `${xE} ${xW}`);
});
