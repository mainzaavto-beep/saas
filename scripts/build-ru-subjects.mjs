// Сборка public/geo/ru-subjects.json — контуры субъектов РФ для карты «Доставка WB».
// Источник: Natural Earth 1:10m Admin 1 – States, Provinces (public domain, naturalearthdata.com),
//   https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces.geojson
// Набор субъектов и имена — lib/ruSubjects.js (решение владельца 20.12.2026: Крым, Севастополь и 4 новых
// региона — субъекты РФ). Проекция — lib/ruProjection.js; упрощение — Дуглас-Пекер в пикселях viewBox,
// дыры колец отбрасываются (города федерального значения рисуются поверх областей).
// Запуск: node scripts/build-ru-subjects.mjs <путь к ne_10m_admin_1_states_provinces.geojson>
import fs from "node:fs";
import { project, VIEW_W, VIEW_H } from "../lib/ruProjection.js";
import { SUBJECTS, ISO_ALIAS } from "../lib/ruSubjects.js";

const TOL = 0.45;      // px — допуск упрощения
const MIN_AREA = 1.2;  // px² — меньшие острова выбрасываются (кроме самого крупного кольца субъекта)

const src = process.argv[2];
if (!src) { console.error("укажите путь к ne_10m_admin_1_states_provinces.geojson"); process.exit(2); }
const ne = JSON.parse(fs.readFileSync(src, "utf8"));

const byIso = new Map(SUBJECTS.map((s) => [s.iso, { ...s, rings: [] }]));
for (const f of ne.features) {
  const iso = ISO_ALIAS[f.properties.iso_3166_2] || f.properties.iso_3166_2;
  const s = byIso.get(iso);
  if (!s) continue;
  const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  for (const p of polys) s.rings.push(p[0]); // только внешнее кольцо
}

function dp(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-9;
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
// замкнутое кольцо: первая точка = последней, поэтому режем его по самой дальней от начала точке
function dpRing(pts, tol) {
  let k = 1, md = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > md) { md = d; k = i; }
  }
  return [...dp(pts.slice(0, k + 1), tol).slice(0, -1), ...dp(pts.slice(k), tol)];
}
const area = (r) => Math.abs(r.reduce((s, [x, y], i) => { const [x2, y2] = r[(i + 1) % r.length]; return s + x * y2 - x2 * y; }, 0)) / 2;
const shift = (lon) => (lon < 0 ? lon + 360 : lon);
const f1 = (v) => (Math.round(v * 10) / 10).toString();

const out = [];
for (const s of byIso.values()) {
  if (!s.rings.length) throw new Error(`нет контура: ${s.iso} ${s.name}`);
  const proj = s.rings.map((r) => ({ geo: r, px: r.map(([lo, la]) => project(lo, la)) }));
  const biggest = proj.reduce((a, b) => (area(b.px) > area(a.px) ? b : a));
  const parts = [];
  for (const r of proj) {
    if (r !== biggest && area(r.px) < MIN_AREA) continue;
    const simp = dpRing(r.px, TOL);
    if (simp.length < 4 && r !== biggest) continue;
    parts.push("M" + simp.slice(0, -1).map(([x, y]) => `${f1(Math.min(VIEW_W, Math.max(0, x)))},${f1(Math.min(VIEW_H, Math.max(0, y)))}`).join("L") + "Z");
  }
  // центроид крупнейшего кольца в градусах (долготы Чукотки сдвинуты на +360, потом обратно)
  const g = biggest.geo.map(([lo, la]) => [shift(lo), la]);
  let A = 0, cx = 0, cy = 0;
  for (let i = 0; i < g.length - 1; i++) {
    const [x1, y1] = g[i], [x2, y2] = g[i + 1], k = x1 * y2 - x2 * y1;
    A += k; cx += (x1 + x2) * k; cy += (y1 + y2) * k;
  }
  let clon = cx / (3 * A); const clat = cy / (3 * A);
  if (clon > 180) clon -= 360;
  out.push({ name: s.name, fo: s.fo, centroid: [Math.round(clon * 100) / 100, Math.round(clat * 100) / 100], path: parts.join("") });
}

const json = JSON.stringify({
  viewBox: `0 0 ${VIEW_W} ${VIEW_H}`,
  source: "Natural Earth 1:10m Admin 1 (public domain); набор субъектов — решение владельца 20.12.2026",
  subjects: out,
});
fs.mkdirSync(new URL("../public/geo/", import.meta.url), { recursive: true });
fs.writeFileSync(new URL("../public/geo/ru-subjects.json", import.meta.url), json);
console.log(`ru-subjects.json: ${out.length} субъектов, ${json.length} байт`);
