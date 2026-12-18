"use client";
// Карта доставки WB: субъекты РФ (контуры public/geo/ru-subjects.json, задача 8 плана) закрашены по
// обещанному сроку; без контуров — силуэт страны и точки городов. Чистый SVG, без библиотек.
import { C, soft } from "@/lib/palette.js";
import { project, VIEW_W, VIEW_H, OUTLINE_PATH } from "@/lib/ruProjection.js";

// 5 ступеней ≤24 / 24–48 / 48–72 / 72–120 / >120 ч — от «хорошо» к «плохо», токены обеих тем.
export const BUCKET_COLORS = [
  "var(--pos)",
  "color-mix(in srgb, var(--pos) 50%, var(--warn))",
  "var(--warn)",
  "color-mix(in srgb, var(--warn) 45%, var(--neg))",
  "var(--neg)",
];
export const BUCKET_LABELS = ["≤ 24 ч", "24–48 ч", "48–72 ч", "72–120 ч", "> 120 ч"];
export const NO_DATA = "var(--faint)";
// Подпись слева от точки — там, где соседний город рядом (Новосибирск ↔ Красноярск).
const LABEL_LEFT = new Set(["nsk"]);
export const colorOf = (bucket) => (bucket == null ? NO_DATA : BUCKET_COLORS[bucket]);
export const fmtH = (h) => (h == null ? "—" : `${Math.round(h)} ч`);
export const STATUS_TEXT = { no_dest: "нет кода точки", no_data: "нет данных", out_of_stock: "нет в наличии" };
export const fmtD = (h) => (h == null ? "" : `≈ ${(h / 24).toFixed(1).replace(".", ",")} дн`);

export default function RegionMap({ subjects, fill, points, selected, onSelect }) {
  return (
    <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} style={{ width: "100%", height: "auto", display: "block" }} role="img"
      aria-label="Карта обещанного срока доставки WB по регионам">
      <defs>
        <pattern id="wbd-est" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="transparent" />
          <line x1="0" y1="0" x2="0" y2="6" stroke={C.surface} strokeWidth="2" opacity="0.55" />
        </pattern>
      </defs>
      {subjects?.length ? subjects.map((s) => {
        const f = fill?.get(s.name);
        const sel = selected?.subject === s.name;
        const title = f?.hours == null ? `${s.name}: нет данных`
          : `${s.name}: ${fmtH(f.hours)} ${fmtD(f.hours)}${f.estimated ? ` — оценка по точке ${points.find((p) => p.code === f.pointCode)?.city || ""}` : ""}`;
        return (
          <g key={s.name} onClick={() => onSelect({ subject: s.name, point: f?.pointCode || null })} style={{ cursor: "pointer" }}>
            <path d={s.path} fill={colorOf(f?.bucket)} fillOpacity={f?.estimated ? 0.55 : 0.9}
              stroke={sel ? C.ink : C.bg} strokeWidth={sel ? 1.6 : 0.5}><title>{title}</title></path>
            {f?.estimated ? <path d={s.path} fill="url(#wbd-est)" pointerEvents="none" /> : null}
          </g>
        );
      }) : <path d={OUTLINE_PATH} fill={soft("muted", 10)} stroke="none" />}
      {points.map((p) => {
        if (p.lat == null) return null;
        const [x, y] = project(p.lon, p.lat);
        const sel = selected?.point === p.code;
        return (
          <g key={p.code} onClick={(e) => { e.stopPropagation(); onSelect({ subject: p.subject, point: p.code }); }} style={{ cursor: "pointer" }}>
            <circle cx={x} cy={y} r={sel ? 9 : 7} fill={colorOf(p.bucket)} stroke={sel ? C.ink : C.surface} strokeWidth="2">
              <title>{`${p.city}: ${p.status === "ok" ? `${fmtH(p.hours)} ${fmtD(p.hours)}` : STATUS_TEXT[p.status]}`}</title>
            </circle>
            <text x={LABEL_LEFT.has(p.code) ? x - 11 : x + 11} y={y + 4} textAnchor={LABEL_LEFT.has(p.code) ? "end" : "start"} fontSize="13" fill={C.ink} style={{ paintOrder: "stroke", stroke: "var(--bg)", strokeWidth: 3 }}>
              {p.city} {p.status === "ok" ? fmtH(p.hours) : p.status === "out_of_stock" ? "нет в наличии" : "—"}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
