"use client";
// «Доставка WB» — обещанный витриной WB срок доставки по 12 городам × товары × размеры (снимок раз в
// сутки) на карте России и в таблице; рядом факт «заказ → выкуп» по округу. Спека
// docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md. API — /api/cabinets/[id]/wb-delivery.
import { useEffect, useMemo, useState } from "react";
import { C, soft } from "@/lib/palette.js";
import { useSort } from "@/lib/useSort.js";
import { subjectFill, factCompare, worstItems, pointSummary, bucketOf, MIN_FACT_N } from "@/lib/wbDelivery.js";
import CompareBlock, { ddmm, supplyQty } from "./CompareBlock.jsx";
import RegionMap, { BUCKET_COLORS, BUCKET_LABELS, NO_DATA, STATUS_TEXT, colorOf, fmtH, fmtD } from "./RegionMap.jsx";

const card = { background: C.surface, border: `1px solid ${C.line}`, borderRadius: 12, padding: 16 };
const sel = { background: C.surfaceAlt, color: C.ink, border: `1px solid ${C.line}`, borderRadius: 8, padding: "6px 10px", fontSize: 13 };
const th = { textAlign: "left", fontWeight: 600, color: C.muted, fontSize: 12, padding: "6px 8px", borderBottom: `1px solid ${C.line}`, cursor: "pointer", whiteSpace: "nowrap" };
const td = { padding: "6px 8px", borderBottom: `1px solid ${soft("line", 60)}`, fontSize: 13, whiteSpace: "nowrap" };
const fmtDt = (iso) => (iso ? new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const itemLabel = (i, nm) => (!i ? String(nm) : i.article && i.article !== i.name ? `${i.article} · ${i.name}` : i.name);
const whLabel = (r) => (r.wh_id == null ? "—" : `склад №${r.wh_id} · ${r.dist_km ?? "?"} км`);

// Срок за 30 дней по оси дат historyPeriod; пунктир — поставки WB (подсказка «Поставка №, СЦ, шт»).
const dayOf = (iso) => Date.parse(`${iso}T00:00:00Z`) / 864e5;
function Spark({ series, period, marks }) {
  const W = 240, H = 48;
  const lo0 = period ? dayOf(period.from) : 0, span0 = period ? dayOf(period.to) - lo0 || 1 : 1;
  const xOf = (iso) => ((dayOf(iso) - lo0) / span0) * W;
  const inMarks = (marks || []).filter((m) => period && m.date >= period.from && m.date <= period.to);
  const hs = (series || []).map((s) => s.hours);
  const lo = Math.min(...hs), hi = Math.max(...hs), span = hi - lo || 1;
  const pts = (series || []).map((s) => [xOf(s.date), H - 4 - ((s.hours - lo) / span) * (H - 8)]);
  return (
    <div>
      <svg width={W} height={H} style={{ display: "block", overflow: "visible" }} aria-label="Обещанный срок за 30 дней">
        {inMarks.map((m) => (
          <g key={m.key}>
            <line x1={xOf(m.date)} x2={xOf(m.date)} y1={0} y2={H} stroke={C.warn} strokeWidth="1.5" strokeDasharray="3 3" />
            <rect x={xOf(m.date) - 4} y={0} width={8} height={H} fill="transparent"><title>{m.title}</title></rect>
          </g>
        ))}
        {pts.length > 1 ? <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={C.accent} strokeWidth="2" /> : null}
        {pts.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="2.5" fill={C.accent}><title>{`${series[i].date}: ${fmtH(series[i].hours)}`}</title></circle>)}
      </svg>
      {period ? <div style={{ width: W, display: "flex", justifyContent: "space-between", fontSize: 10, color: C.muted }}><span>{ddmm(period.from)}</span><span>{ddmm(period.to)}</span></div> : null}
      {!series?.length ? <div style={{ fontSize: 12, color: C.muted }}>истории пока нет</div> : null}
      {inMarks.length ? <div style={{ fontSize: 11, color: C.muted }}><span style={{ color: C.warn }}>┆</span> поставки WB — наведите для деталей</div> : null}
    </div>
  );
}

export default function WbDeliveryPage({ cabinetId }) {
  const [nm, setNm] = useState("");
  const [size, setSize] = useState("");
  const [cmpDates, setCmpDates] = useState({ from: "", to: "" });
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [subjects, setSubjects] = useState(null);
  const [selected, setSelected] = useState({ point: "msk", subject: null });
  const [open, setOpen] = useState(() => new Set());
  const [allCities, setAllCities] = useState(false);
  const { sort, toggle, apply } = useSort("hours", "desc");

  useEffect(() => {
    const qp = new URLSearchParams(window.location.search);
    setNm(qp.get("nm") || "");
    setSize(qp.get("size") || "");
    setCmpDates({ from: qp.get("from") || "", to: qp.get("to") || "" });
    fetch("/geo/ru-subjects.json").then((r) => (r.ok ? r.json() : null)).then((j) => setSubjects(j?.subjects || null))
      .catch((e) => console.warn("контуры субъектов не загружены:", e));
  }, []);

  useEffect(() => {
    let alive = true;
    const qp = new URLSearchParams();
    if (nm) qp.set("nm", nm);
    if (nm && size) qp.set("size", size);
    if (cmpDates.from) qp.set("from", cmpDates.from);
    if (cmpDates.to) qp.set("to", cmpDates.to);
    window.history.replaceState(null, "", `${window.location.pathname}${qp.toString() ? `?${qp}` : ""}`);
    setErr(null);
    fetch(`/api/cabinets/${cabinetId}/wb-delivery?${qp}`)
      .then(async (r) => { const j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`); return j; })
      .then((j) => alive && setData(j))
      .catch((e) => { console.error("wb-delivery:", e); if (alive) setErr(String(e.message || e)); });
    return () => { alive = false; };
  }, [cabinetId, nm, size, cmpDates]);

  const points = data?.points || [];
  const filter = useMemo(() => ({ nmId: nm || null, size: nm && size ? size : null }), [nm, size]);
  const rows = useMemo(() => (data?.rows || []).filter((r) => (!filter.nmId || r.nm_id === Number(filter.nmId)) && (!filter.size || r.size_name === filter.size)), [data, filter]);
  const fill = useMemo(() => (subjects ? subjectFill(subjects, points) : null), [subjects, points]);
  const itemsBy = useMemo(() => new Map((data?.items || []).map((i) => [i.nmId, i])), [data]);
  const supplyMarks = useMemo(() => (data?.supplies || [])
    .filter((s) => !s.stalled && (!nm || s.nmIds.includes(Number(nm))))
    .map((s) => ({ key: s.incomeId, date: s.date, title: `Поставка №${s.incomeId}, ${s.warehouse || "склад ?"}, ${ddmm(s.date)}, ${supplyQty(s)}` })), [data, nm]);
  const factBy = useMemo(() => new Map((data?.fact || []).map((f) => [f.fo, f])), [data]);

  const tableRows = useMemo(() => {
    const g = new Map();
    for (const r of rows) {
      if (!allCities && selected.point && r.point_code !== selected.point) continue;
      const k = `${r.point_code}|${r.nm_id}`;
      if (!g.has(k)) g.set(k, { key: k, point: points.find((p) => p.code === r.point_code), nm: r.nm_id, sizes: [] });
      g.get(k).sizes.push(r);
    }
    return [...g.values()].map((x) => {
      const s = pointSummary(x.sizes, {});
      const best = x.sizes.filter((r) => r.in_stock).sort((a, b) => a.dist_km - b.dist_km)[0];
      return { ...x, hours: s.hours, n: s.n, out: s.outOfStock, distKm: best?.dist_km ?? null, item: itemsBy.get(x.nm) };
    });
  }, [rows, points, itemsBy, allCities, selected.point]);
  const sorted = apply(tableRows, {
    city: (x) => x.point?.city, item: (x) => x.item?.article || x.item?.name, hours: (x) => x.hours, dist: (x) => x.distKm, out: (x) => x.out,
  });

  if (err) return <div style={{ padding: 24, color: C.neg }}>Ошибка загрузки: {err}</div>;
  if (!data) return <div style={{ padding: 24, color: C.muted }}>Загрузка…</div>;

  const sp = points.find((p) => p.code === selected.point) || null;
  const subjFill = selected.subject && fill ? fill.get(selected.subject) : null;
  const fact = sp ? factBy.get(sp.fo) || null : null;
  const cmp = factCompare(sp?.hours ?? null, fact);
  const worst = sp ? worstItems(rows.filter((r) => r.point_code === sp.code), 5) : [];
  const item = nm ? itemsBy.get(Number(nm)) : null;
  const sortMark = (k) => (sort.key === k ? (sort.dir === "asc" ? " ▲" : " ▼") : " ↕");

  return (
    <div style={{ padding: 24, color: C.ink }}>
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>Доставка WB по регионам</h1>
      <div style={{ fontSize: 13, color: C.muted, marginBottom: 14 }}>
        Обещание WB покупателю на {fmtDt(data.snapshot.collectedAt)}
        {data.snapshot.stale ? <span style={{ marginLeft: 8, color: C.neg, fontWeight: 700 }}>устарело</span> : null}
        {" · "}срок, который витрина WB показывает покупателю в городе, по каждому размеру; снимок раз в сутки
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
        <select style={sel} value={nm} onChange={(e) => { setNm(e.target.value); setSize(""); }}>
          <option value="">Все товары ({data.items.length})</option>
          {data.items.map((i) => <option key={i.nmId} value={i.nmId}>{itemLabel(i)} ({i.nmId})</option>)}
        </select>
        {item ? (
          <select style={sel} value={size} onChange={(e) => setSize(e.target.value)}>
            <option value="">Все размеры</option>
            {item.sizes.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        ) : null}
        <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 12, color: C.muted, marginLeft: "auto" }}>
          {BUCKET_LABELS.map((l, i) => (
            <span key={l} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <span style={{ width: 12, height: 12, borderRadius: 3, background: BUCKET_COLORS[i] }} />{l}
            </span>
          ))}
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 12, height: 12, borderRadius: 3, background: NO_DATA }} />нет данных
          </span>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 320px", gap: 16, alignItems: "start" }}>
        <div style={card}>
          <RegionMap subjects={subjects} fill={fill} points={points} selected={selected} onSelect={setSelected} />
          {!subjects ? <div style={{ fontSize: 12, color: C.muted, marginTop: 6 }}>Контуры регионов ещё не подключены — показаны точки замера.</div> : null}
        </div>
        <div style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}>
          {selected.subject && subjFill?.estimated ? (
            <div style={{ fontSize: 13 }}><b>{selected.subject}</b><div style={{ color: C.muted }}>оценка по точке {sp?.city || "—"}</div></div>
          ) : null}
          {sp ? (
            <>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{sp.city} <span style={{ fontSize: 12, color: C.muted, fontWeight: 400 }}>{sp.subject}</span></div>
              <div>
                <div style={{ fontSize: 12, color: C.muted }}>Обещание WB покупателю</div>
                <div style={{ fontSize: 22, fontWeight: 700, color: colorOf(sp.bucket) }}>
                  {sp.status === "ok" ? `${fmtH(sp.hours)} ${fmtD(sp.hours)}` : STATUS_TEXT[sp.status]}
                </div>
                <div style={{ fontSize: 12, color: C.muted }}>медиана по товарам ({sp.n} размеров в наличии){sp.outOfStock ? `, нет в наличии: ${sp.outOfStock}` : ""}</div>
              </div>
              <div>
                <div style={{ fontSize: 12, color: C.muted }}>Факт: заказ → выкуп (включает ожидание на ПВЗ), {sp.fo.replace(" федеральный округ", " ФО")}, FBO, 30 дн</div>
                {cmp.enough ? (
                  <div style={{ fontSize: 18, fontWeight: 700 }}>{String(cmp.factDays).replace(".", ",")} дн <span style={{ fontSize: 12, color: C.muted, fontWeight: 400 }}>по {fact.n} выкупам</span></div>
                ) : (
                  <div style={{ fontSize: 14, color: C.muted }}>мало данных ({fact?.n || 0} выкупов, нужно ≥ {MIN_FACT_N})</div>
                )}
              </div>
              <div>
                <div style={{ fontSize: 12, color: C.muted, marginBottom: 2 }}>Обещание за 30 дней</div>
                <Spark series={data.history?.[sp.code]} period={data.historyPeriod} marks={supplyMarks} />
              </div>
              <div>
                <div style={{ fontSize: 12, color: C.muted, marginBottom: 4 }}>Дольше всего везут</div>
                {worst.length ? worst.map((w) => (
                  <div key={`${w.nmId}|${w.size}`} style={{ fontSize: 12, display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{itemLabel(itemsBy.get(w.nmId), w.nmId)} · {w.size}</span>
                    <span style={{ whiteSpace: "nowrap" }}>{fmtH(w.hours)} · {w.distKm} км</span>
                  </div>
                )) : <div style={{ fontSize: 12, color: C.muted }}>—</div>}
              </div>
            </>
          ) : <div style={{ fontSize: 13, color: C.muted }}>Выберите город или регион на карте</div>}
        </div>
      </div>

      <CompareBlock data={data} nm={nm} onDates={(from, to) => setCmpDates({ from: from || "", to: to || "" })}
        itemName={(n) => itemLabel(itemsBy.get(n), n)} />

      <div style={{ ...card, marginTop: 16, overflowX: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8 }}>
          <div style={{ fontWeight: 700 }}>{allCities || !sp ? "Город × товар" : `${sp.city}: товары`}</div>
          <label style={{ fontSize: 13, color: C.muted, display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
            <input type="checkbox" checked={allCities} onChange={(e) => setAllCities(e.target.checked)} />все города
          </label>
        </div>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr>
            <th style={th} onClick={() => toggle("city")}>Город{sortMark("city")}</th>
            <th style={th} onClick={() => toggle("item")}>Товар{sortMark("item")}</th>
            <th style={th} onClick={() => toggle("hours")}>Срок (медиана){sortMark("hours")}</th>
            <th style={th} onClick={() => toggle("dist")}>Ближайший склад{sortMark("dist")}</th>
            <th style={th} onClick={() => toggle("out")}>Нет в наличии{sortMark("out")}</th>
          </tr></thead>
          <tbody>
            {sorted.map((x) => {
              const isOpen = open.has(x.key);
              return [
                <tr key={x.key} onClick={() => setOpen((s) => { const n = new Set(s); n.has(x.key) ? n.delete(x.key) : n.add(x.key); return n; })} style={{ cursor: "pointer" }}>
                  <td style={td}>{isOpen ? "▾" : "▸"} {x.point?.city || x.sizes[0].point_code}</td>
                  <td style={{ ...td, maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis" }}>{itemLabel(x.item, x.nm)}</td>
                  <td style={td}><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, marginRight: 6, background: colorOf(bucketOf(x.hours)) }} />{fmtH(x.hours)} <span style={{ color: C.muted }}>{fmtD(x.hours)}</span></td>
                  <td style={td}>{x.distKm == null ? "—" : `${x.distKm} км`}</td>
                  <td style={{ ...td, color: x.out ? C.warn : C.muted }}>{x.out ? `${x.out} разм.` : "—"}</td>
                </tr>,
                ...(isOpen ? x.sizes.map((r) => (
                  <tr key={`${x.key}|${r.size_name}`} style={{ background: soft("muted", 6) }}>
                    <td style={td} />
                    <td style={{ ...td, color: C.muted }}>размер {r.size_name}</td>
                    <td style={td}>{r.in_stock ? <>{fmtH(r.hours)} <span style={{ color: C.muted }}>{fmtD(r.hours)}</span></> : <span style={{ color: C.warn }}>нет в наличии</span>}</td>
                    <td style={td}>{whLabel(r)}</td>
                    <td style={{ ...td, color: C.muted }}>{r.in_stock ? `на складе ${r.qty_at_wh ?? "?"} шт` : ""}</td>
                  </tr>
                )) : []),
              ];
            })}
          </tbody>
        </table>
      </div>

      {data.notOnWb?.length ? (
        <div style={{ ...card, marginTop: 16 }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>Нет на WB — не замерялось ({data.notOnWb.length})</div>
          <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.7 }}>{data.notOnWb.map((x) => `${x.name} (${x.nmId})`).join(" · ")}</div>
        </div>
      ) : null}
    </div>
  );
}
