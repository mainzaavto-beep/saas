// Проекция карты России (карта доставки WB): коническая равноугольная Ламберта, стандартные
// параллели 52° и 64°, центральный меридиан 100° в.д.; долготы < 0 (Чукотка за 180°) сдвигаются
// на +360. Вписана в viewBox 0 0 VIEW_W VIEW_H по грубому контуру страны. Общая для страницы
// (точки городов) и сборки контуров субъектов (scripts/build-ru-subjects.mjs, задача 8 плана).
export const VIEW_W = 1000;
export const VIEW_H = 560;

const R = Math.PI / 180;
const P1 = 52 * R, P2 = 64 * R, L0 = 100 * R;
const N = Math.log(Math.cos(P1) / Math.cos(P2)) / Math.log(Math.tan(Math.PI / 4 + P2 / 2) / Math.tan(Math.PI / 4 + P1 / 2));
const F = (Math.cos(P1) * Math.pow(Math.tan(Math.PI / 4 + P1 / 2), N)) / N;

function raw(lon, lat) {
  const l = (lon < 0 ? lon + 360 : lon) * R;
  const rho = F / Math.pow(Math.tan(Math.PI / 4 + (lat * R) / 2), N);
  return [rho * Math.sin(N * (l - L0)), -rho * Math.cos(N * (l - L0))];
}

// Грубый контур России (lon, lat) — только для вписывания в viewBox.
const OUTLINE = [
  [19.6, 54.4], [28, 60], [30, 69.5], [44, 68.5], [60, 69.8], [68, 76.5], [105, 77.7], [140, 72], [180, 71],
  [190, 65.5], [178, 62], [163, 55], [156, 51], [141, 46], [131, 42.6], [120, 53], [98, 50], [87, 49],
  [73, 54], [61, 50.5], [46, 41.2], [37, 44.6], [31, 52],
];
const PAD = 16;
const pts = OUTLINE.map(([lo, la]) => raw(lo, la));
const minX = Math.min(...pts.map((p) => p[0])), maxX = Math.max(...pts.map((p) => p[0]));
const minY = Math.min(...pts.map((p) => p[1])), maxY = Math.max(...pts.map((p) => p[1]));
const S = Math.min((VIEW_W - 2 * PAD) / (maxX - minX), (VIEW_H - 2 * PAD) / (maxY - minY));
const OX = (VIEW_W - S * (maxX - minX)) / 2, OY = (VIEW_H - S * (maxY - minY)) / 2;

export function project(lon, lat) {
  const [x, y] = raw(lon, lat);
  return [OX + (x - minX) * S, OY + (maxY - y) * S];
}

export const OUTLINE_PATH = "M" + OUTLINE.map(([lo, la]) => project(lo, la).map((v) => v.toFixed(1)).join(",")).join("L") + "Z";
