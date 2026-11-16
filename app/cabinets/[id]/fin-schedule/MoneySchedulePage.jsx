"use client";
// «График» (16.11.2026, Финансы → Деньги): сетка на 6 месяцев «товар × даты» в рублях — когда платим за товар
// (платёжный календарь по заказам, разложенный по позициям, + оценки) и когда за него вернутся деньги (прогноз от
// даты приезда партии: ₽/шт и дни продажи задаются по товару прямо в строке). Вид — как «Производственный план».
// Расчёт — lib/moneySchedule.js, данные — роут money-schedule.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { C, soft } from "@/lib/palette.js";
import { normLabel } from "@/lib/purchaseItems.js";
import { photoFor, monthLabel, PLAN_SCALES, PLAN_SCALE_LABELS, PLAN_MONTHS } from "@/lib/productionPlan.js";
import {
  buildMoneyGrid, inflowEntries, MONEY_MODES, MONEY_MODE_LABELS, SELL_DAYS_DEFAULT, sellDaysOf,
} from "@/lib/moneySchedule.js";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const rub = (x) => `${nf0.format(Math.round(x))} ₽`;
// Коротко для ячейки: 950 · 4,5к · 196к · 1,2м.
const short = (x) => {
  const a = Math.abs(x);
  if (a < 1000) return nf0.format(Math.round(x));
  if (a < 1e6) return `${(a < 10000 ? nf1 : nf0).format(x / 1000)}к`;
  return `${nf1.format(x / 1e6)}м`;
};
const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "—");
const ddmmyy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "—");
const inp = { padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, fontSize: 13 };
const td = { padding: "5px 6px" };
const pill = { display: "inline-block", minWidth: 30, padding: "1px 6px", borderRadius: 6, fontSize: 12, margin: 1, whiteSpace: "nowrap" };
const PHOTO_W = 56, NAME_W = 220;
const CSS = `
.ms-cell{cursor:pointer}
.ms-cell:hover{outline:1px solid var(--accent);outline-offset:-1px}
`;

// Плашки ячейки: платёж (красный; оплачено — ✓ серым; оценка — пунктир) и поступление (зелёный пунктир — прогноз).
function CellChips({ c, late, mode }) {
  const open = c.out - c.outPaid, est = Math.min(c.outEst, open), firm = open - est;
  return (
    <>
      {mode !== "in" && firm > 0.5 && <span title={`к оплате по календарю: ${rub(firm)}`}
        style={{ ...pill, color: late ? C.neg : C.ink, background: soft("neg", late ? 30 : 18) }}>−{short(firm)}</span>}
      {mode !== "in" && est > 0.5 && <span title={`оценка (в календаре ещё нет): ${rub(est)}`}
        style={{ ...pill, padding: "0 5px", color: late ? C.neg : C.ink, border: `1px dashed ${C.neg}` }}>−{short(est)}</span>}
      {mode !== "in" && c.outPaid > 0.5 && <span title={`оплачено: ${rub(c.outPaid)}`}
        style={{ ...pill, color: C.muted, background: soft("muted", 12) }}>✓{short(c.outPaid)}</span>}
      {mode !== "out" && c.in > 0.5 && <span title={`прогноз поступлений: ${rub(c.in)}`}
        style={{ ...pill, padding: "0 5px", color: C.ink, background: soft("pos", 14), border: `1px dashed ${C.pos}` }}>+{short(c.in)}</span>}
    </>
  );
}

// Параметры прогноза товара прямо в строке: ₽ к получению за штуку и дни продажи; сохраняются при уходе из поля.
function SettingCells({ s, canEdit, busy, onSave }) {
  const init = { unit: s?.unit_payout == null ? "" : String(s.unit_payout), days: s?.sell_days == null ? "" : String(s.sell_days) };
  const [v, setV] = useState(init);
  const save = () => {
    if (v.unit === init.unit && v.days === init.days) return;
    onSave({ unit_payout: v.unit === "" ? null : v.unit, sell_days: v.days === "" ? null : Number(v.days) });
  };
  const st = { ...inp, padding: "3px 6px", fontSize: 12, textAlign: "right" };
  if (!canEdit) {
    return [
      <td key="u" style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>{s?.unit_payout ? nf0.format(s.unit_payout) : <span style={{ color: C.faint }}>—</span>}</td>,
      <td key="d" style={{ ...td, textAlign: "right", color: s?.sell_days ? C.ink : C.faint }}>{sellDaysOf(s)}</td>,
    ];
  }
  return [
    <td key="u" style={td}>
      <input value={v.unit} disabled={busy} placeholder="₽/шт" inputMode="decimal" onChange={(e) => setV({ ...v, unit: e.target.value })}
        onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        title="Сколько придёт с площадки за одну проданную штуку (после комиссии, логистики и прочих удержаний)"
        style={{ ...st, width: 70, borderColor: v.unit ? C.line : C.warn }} />
    </td>,
    <td key="d" style={td}>
      <input value={v.days} disabled={busy} placeholder={String(SELL_DAYS_DEFAULT)} inputMode="numeric" onChange={(e) => setV({ ...v, days: e.target.value })}
        onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        title={`За сколько дней распродаётся партия после приезда (пусто — ${SELL_DAYS_DEFAULT})`} style={{ ...st, width: 48 }} />
    </td>,
  ];
}

export default function MoneySchedulePage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("all");
  const [scale, setScale] = useState("week");
  const [f, setF] = useState({ q: "", supplier: "", source: "", paid: true });
  const [open, setOpen] = useState(() => new Set());
  const [modal, setModal] = useState(null);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/money-schedule`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      if (seq === loadSeq.current) { setData(j); setErr(""); }
    } catch (e) {
      console.error("money-schedule load", e);
      setErr(String(e.message || e));
    }
  }, [cabinetId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") setModal(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pass = useCallback((e) => {
    const q = f.q.trim().toLowerCase();
    if (f.supplier && e.supplier !== f.supplier) return false;
    if (f.source && e.source !== f.source) return false;
    if (!q) return true;
    return [e.groupLabel, e.label, e.variant, e.supplier, e.orderNo].some((v) => v != null && String(v).toLowerCase().includes(q));
  }, [f]);
  const inflow = useMemo(() => inflowEntries((data?.qtyEntries || []).filter(pass), data?.settings || {},
    { today: data?.today, lag: data?.lag }), [data, pass]);
  const entries = useMemo(() => [...(data?.outflows || []).filter(pass), ...inflow.entries], [data, pass, inflow]);
  const grid = useMemo(() => buildMoneyGrid(entries, { mode, scale, today: data?.today, showDone: f.paid }), [entries, mode, scale, data, f.paid]);
  // Товары с партиями, но без строки в сетке (нет платежей, а ₽/шт не задан) — тоже показываем, чтобы было где ввести ₽/шт.
  const groups = useMemo(() => {
    const have = new Set(grid.groups.map((g) => g.key));
    const extra = new Map();
    if (mode !== "out") {
      for (const n of inflow.noPrice) if (!have.has(n.key)) extra.set(n.key, { key: n.key, label: n.label, labels: [normLabel(n.label)],
        suppliers: [], out: 0, outPaid: 0, outEst: 0, in: 0, net: 0, cells: {}, sizes: [], stub: true });
    }
    return [...grid.groups.filter((g) => !g.key.startsWith("x:")), ...extra.values(), ...grid.groups.filter((g) => g.key.startsWith("x:"))];
  }, [grid, inflow, mode]);
  const monthSpans = useMemo(() => {
    const out = [];
    for (const c of grid.columns) {
      if (!c.month) continue;
      const last = out[out.length - 1];
      if (last && last.month === c.month) last.span += 1; else out.push({ month: c.month, span: 1 });
    }
    return out;
  }, [grid]);

  const canEdit = !!data && data.role !== "viewer";
  const photos = data?.photos || {}, catalogPhotos = data?.catalogPhotos || {}, settings = data?.settings || {};

  async function saveSetting(key, v) {
    setBusy(true);
    try {
      const res = await fetch(`/api/cabinets/${cabinetId}/money-schedule`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "product_set", key, ...v }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      await load();
    } catch (e) {
      console.error("money-schedule post", e);
      alert(`Не сохранилось: ${e.message || e}`);
    } finally { setBusy(false); }
  }

  const colTitle = (col) => (col.key === "late" ? "Просрочено" : col.key === "later" ? "Позже горизонта"
    : scale === "month" ? col.label : scale === "day" ? ddmmyy(col.from) : `неделя ${ddmm(col.from)}–${ddmm(col.to)}`);
  const toggle = (key) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const allOpen = groups.length > 0 && groups.filter((g) => g.sizes.length).every((g) => open.has(g.key));
  const tab = (cur, set, key, label) => (
    <button key={key} onClick={() => set(key)} style={{ ...inp, cursor: "pointer", border: `1px solid ${cur === key ? C.accent : C.line}`,
      background: cur === key ? soft("accent", 15) : "transparent" }}>{label}</button>
  );
  const colBg = (col) => (col.current ? soft("accent", 7) : col.weekend ? soft("muted", 7) : "transparent");
  const colTh = (col) => ({ ...td, textAlign: "center", whiteSpace: "nowrap", minWidth: scale === "month" ? 96 : scale === "day" ? 40 : 60,
    fontWeight: 500, fontSize: 12, ...(scale === "day" ? { padding: "5px 2px" } : {}),
    color: col.key === "late" ? C.neg : col.current ? C.ink : C.muted, background: col.current ? soft("accent", 14) : "transparent",
    borderLeft: `1px solid ${soft("line", 40)}` });
  const cellTd = (cells, col, g, s) => {
    const c = cells[col.key];
    return (
      <td key={col.key} className={c ? "ms-cell" : undefined}
        onClick={c ? () => setModal({ groupKey: g.key, label: g.label, sizeKey: s ? s.key : null, sizeVariant: s ? s.variant : null, colKey: col.key, colTitle: colTitle(col) }) : undefined}
        style={{ ...td, textAlign: "center", background: colBg(col), borderLeft: `1px solid ${soft("line", 40)}`, ...(scale === "day" ? { padding: "5px 1px" } : {}) }}>
        {c && <CellChips c={c} late={col.key === "late"} mode={mode} />}
      </td>
    );
  };
  const stickyPhoto = { position: "sticky", left: 0, width: PHOTO_W, minWidth: PHOTO_W, background: C.surface, zIndex: 1 };
  const stickyName = { position: "sticky", left: PHOTO_W, width: NAME_W, minWidth: NAME_W, maxWidth: NAME_W, background: C.surface, zIndex: 1,
    borderRight: `1px solid ${C.line}` };
  const numTh = { ...td, textAlign: "right", color: C.muted, fontWeight: 500, whiteSpace: "nowrap" };
  const sumCells = (o, small) => {
    const st = { ...td, textAlign: "right", whiteSpace: "nowrap", ...(small ? { fontSize: 12 } : {}) };
    const out = [];
    if (mode !== "in") out.push(<td key="so" style={{ ...st, color: o.out ? C.neg : C.faint }} title={o.out ? rub(o.out) : ""}>{o.out ? `−${short(o.out)}` : "—"}</td>);
    if (mode !== "out") out.push(<td key="si" style={{ ...st, color: o.in ? C.pos : C.faint }} title={o.in ? rub(o.in) : ""}>{o.in ? `+${short(o.in)}` : "—"}</td>);
    if (mode === "all") out.push(<td key="sn" style={{ ...st, fontWeight: 600, color: o.net < 0 ? C.neg : o.net > 0 ? C.pos : C.faint }} title={rub(o.net)}>
      {o.net ? `${o.net > 0 ? "+" : "−"}${short(Math.abs(o.net))}` : "—"}</td>);
    const last = out[out.length - 1];
    out[out.length - 1] = <td key={last.key} {...last.props} style={{ ...last.props.style, borderRight: `1px solid ${C.line}` }} />;
    return out;
  };
  const nSum = mode === "all" ? 3 : 1;
  const photoCell = (g) => {
    const src = photoFor(g, photos, catalogPhotos);
    return src
      ? <img src={src} alt="" style={{ width: 40, height: 40, objectFit: "cover", borderRadius: 6, display: "block" }} />
      : <div style={{ width: 38, height: 38, borderRadius: 6, border: `1px dashed ${C.line}` }} />;
  };

  const m = modal;
  const mGroup = m ? grid.groups.find((g) => g.key === m.groupKey) : null;
  const mRow = mGroup ? (m.sizeKey == null ? mGroup : mGroup.sizes.find((s) => s.key === m.sizeKey)) : null;
  const mEntries = mRow?.cells[m.colKey]?.entries || [];
  const mOut = mEntries.filter((e) => e.flow === "out").sort((a, b) => String(a.date).localeCompare(String(b.date)));
  // Поступления в ячейке — по партиям (одна партия даёт по записи на каждый день выплат).
  const mIn = useMemo(() => {
    const by = new Map();
    for (const e of mEntries.filter((x) => x.flow === "in")) {
      const p = by.get(e.parent) || { id: e.parent, variant: e.variant, qty: 0, amount: 0, from: e.date, to: e.date, deliveryDt: e.deliveryDt, source: e.source,
        orderNo: e.orderNo, supplier: e.supplier };
      p.qty += e.qty; p.amount += e.amount;
      if (e.date < p.from) p.from = e.date;
      if (e.date > p.to) p.to = e.date;
      by.set(e.parent, p);
    }
    return [...by.values()];
  }, [mEntries]);
  const twoRows = scale !== "month";
  const nameCols = 4; // фото, артикул, ₽/шт, дни
  const t = grid.totals;

  return (
    <div style={{ fontFamily: FONT, color: C.ink, padding: "20px 28px" }}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>График денег по товарам</h1>
      <div style={{ color: C.muted, fontSize: 13, marginBottom: 14, maxWidth: 1000 }}>
        Сетка на {PLAN_MONTHS} месяцев: когда платим за товар и когда за него вернутся деньги. Платежи — из платёжного календаря (оплаты и
        логистика заказов, разложены по позициям), плюс оценки: доплата поставщику, ещё не внесённая в заказ, и партии производственного плана.
        Поступления — прогноз: партия после приезда продаётся за «дней продажи», деньги приходят через {data?.lag ?? 14} дн после продажи;
        «₽/шт» (сколько придёт с площадки за штуку) задаётся у товара прямо в строке.
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10, flexWrap: "wrap" }}>
        {MONEY_MODES.map((k) => tab(mode, setMode, k, MONEY_MODE_LABELS[k]))}
        <span style={{ width: 1, height: 22, background: C.line }} />
        {PLAN_SCALES.map((k) => tab(scale, setScale, k, PLAN_SCALE_LABELS[k]))}
        <span style={{ width: 1, height: 22, background: C.line }} />
        <input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Товар, размер, поставщик" style={{ ...inp, minWidth: 200 }} />
        <select value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} style={inp}>
          <option value="">Все поставщики</option>
          {(data?.suppliers || []).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} style={inp}>
          <option value="">Заказано и план</option>
          <option value="order">Только заказанное</option>
          <option value="plan">Только план</option>
        </select>
        {mode !== "in" && <label style={{ fontSize: 13, color: C.muted, display: "flex", gap: 4, alignItems: "center" }}>
          <input type="checkbox" checked={f.paid} onChange={(e) => setF({ ...f, paid: e.target.checked })} />
          показывать оплаченное
        </label>}
        <button onClick={() => setOpen(allOpen ? new Set() : new Set(groups.map((g) => g.key)))} style={{ ...inp, cursor: "pointer" }}>
          {allOpen ? "Свернуть размеры" : "Развернуть размеры"}
        </button>
      </div>

      <div style={{ display: "flex", gap: 18, fontSize: 13, marginBottom: 8, flexWrap: "wrap", alignItems: "center" }}>
        {mode !== "in" && <span title={`по календарю: ${rub(t.out - t.outEst)}, оценка: ${rub(t.outEst)}`}>Платежи: <b style={{ color: C.neg }}>{rub(t.out)}</b>
          {t.outPaid > 0 && <span style={{ color: C.muted }}> (оплачено {rub(t.outPaid)})</span>}
          {t.outEst > 0 && <span style={{ color: C.muted }}> · оценка {rub(t.outEst)}</span>}</span>}
        {mode !== "out" && <span>Поступления (прогноз): <b style={{ color: C.pos }}>{rub(t.in)}</b></span>}
        {mode === "all" && <span>Сальдо: <b style={{ color: t.net < 0 ? C.neg : C.pos }}>{t.net < 0 ? "−" : "+"}{rub(Math.abs(t.net))}</b></span>}
        {mode !== "in" && t.late > 0 && <span style={{ color: C.neg }}>Просрочено: <b>{rub(t.late)}</b></span>}
        {mode !== "in" && grid.hidden.before > 0 && <span style={{ color: C.muted }} title="Оплачено раньше начала сетки — в сетку не входит">
          оплачено раньше: {rub(grid.hidden.before)}</span>}
        {mode !== "in" && grid.hidden.paid > 0 && <span style={{ color: C.muted }}>оплаченное скрыто: {rub(grid.hidden.paid)}</span>}
        <span style={{ color: C.muted, marginLeft: "auto", fontSize: 12 }}>
          <span style={{ ...pill, background: soft("neg", 18) }}>−120к</span> к оплате
          <span style={{ ...pill, padding: "0 5px", border: `1px dashed ${C.neg}`, marginLeft: 8 }}>−120к</span> оценка
          <span style={{ ...pill, color: C.muted, background: soft("muted", 12), marginLeft: 8 }}>✓120к</span> оплачено
          <span style={{ ...pill, padding: "0 5px", background: soft("pos", 14), border: `1px dashed ${C.pos}`, marginLeft: 8 }}>+120к</span> прогноз поступлений
        </span>
      </div>

      {data && mode !== "out" && inflow.noPrice.length > 0 && (
        <div style={{ fontSize: 12, color: C.warn, marginBottom: 6 }}>
          Без «₽/шт» поступления не считаются ({inflow.noPrice.length}): {inflow.noPrice.map((n) => `${n.label} — ${nf0.format(n.qty)} шт`).join("; ")}.
          {canEdit ? " Впишите сумму в колонку «₽/шт» строки товара." : ""}
        </div>
      )}
      {data && mode !== "in" && (data.planNoCost || []).length > 0 && (
        <div style={{ fontSize: 12, color: C.muted, marginBottom: 6 }}>
          Партии плана без цены (товара ещё не было в заказах — платёж не оценить): {data.planNoCost.map((p) => `${p.label}${p.variant ? ` · ${p.variant}` : ""} — ${nf0.format(p.qty)} шт`).join("; ")}.
        </div>
      )}

      {err && <div style={{ color: C.neg, marginBottom: 10 }}>Ошибка: {err}</div>}
      {!data && !err && <div style={{ color: C.muted }}>Загрузка…</div>}

      {data && (
        <div style={{ overflowX: "auto", border: `1px solid ${C.line}`, borderRadius: 10, background: C.surface }}>
          <table style={{ borderCollapse: "collapse", fontSize: 13, width: "100%" }}>
            <thead>
              <tr style={{ borderBottom: twoRows ? "none" : `1px solid ${C.line}` }}>
                <th rowSpan={twoRows ? 2 : 1} style={{ ...td, ...stickyPhoto, textAlign: "left", color: C.muted, fontWeight: 500 }}>Фото</th>
                <th rowSpan={twoRows ? 2 : 1} style={{ ...td, ...stickyName, textAlign: "left", color: C.muted, fontWeight: 500 }}>Артикул</th>
                <th rowSpan={twoRows ? 2 : 1} style={numTh} title="Сколько придёт с площадки за одну проданную штуку">₽/шт</th>
                <th rowSpan={twoRows ? 2 : 1} style={numTh} title="За сколько дней распродаётся партия после приезда">Дней</th>
                {mode !== "in" && <th rowSpan={twoRows ? 2 : 1} style={{ ...numTh, ...(nSum === 1 ? { borderRight: `1px solid ${C.line}` } : {}) }}>Платежи</th>}
                {mode !== "out" && <th rowSpan={twoRows ? 2 : 1} style={{ ...numTh, ...(nSum === 1 ? { borderRight: `1px solid ${C.line}` } : {}) }}>Поступления</th>}
                {mode === "all" && <th rowSpan={twoRows ? 2 : 1} style={{ ...numTh, borderRight: `1px solid ${C.line}` }}>Сальдо</th>}
                {twoRows
                  ? <>
                      {grid.columns[0]?.key === "late" && <th rowSpan={2} style={colTh(grid.columns[0])}>Просрочено</th>}
                      {monthSpans.map((s) => <th key={s.month} colSpan={s.span} style={{ ...td, textAlign: "center", fontWeight: 600, fontSize: 12,
                        whiteSpace: "nowrap", borderLeft: `1px solid ${C.line}` }}>{monthLabel(s.month)}</th>)}
                      {grid.columns[grid.columns.length - 1]?.key === "later" && <th rowSpan={2} style={colTh(grid.columns[grid.columns.length - 1])}>Позже</th>}
                    </>
                  : grid.columns.map((c) => <th key={c.key} style={colTh(c)}>{c.label}</th>)}
              </tr>
              {twoRows && (
                <tr style={{ borderBottom: `1px solid ${C.line}` }}>
                  {grid.columns.filter((c) => c.month).map((c) => <th key={c.key} title={scale === "day" ? ddmmyy(c.from) : `${ddmmyy(c.from)} – ${ddmmyy(c.to)}`}
                    style={{ ...colTh(c), ...(c.weekend && !c.current ? { color: C.faint, background: soft("muted", 7) } : {}) }}>{c.label}</th>)}
                </tr>
              )}
            </thead>
            <tbody>
              {groups.length === 0 && (
                <tr><td colSpan={nameCols + nSum + grid.columns.length} style={{ ...td, padding: 28, color: C.muted, textAlign: "center" }}>
                  {(data.outflows || []).length === 0 && (data.qtyEntries || []).length === 0
                    ? "Пока пусто: нет ни заказов с оплатами, ни партий в производственном плане."
                    : "По этим фильтрам ничего нет."}
                </td></tr>
              )}
              {groups.map((g) => {
                const hasSizes = g.sizes.length > 1 || (g.sizes[0] && g.sizes[0].variant);
                const isOpen = hasSizes && open.has(g.key);
                const x = g.key.startsWith("x:");
                const s = settings[g.key];
                return [
                  <tr key={g.key} style={{ borderTop: `1px solid ${C.line}` }}>
                    <td style={{ ...td, ...stickyPhoto }}>{x ? null : photoCell(g)}</td>
                    <td style={{ ...td, ...stickyName }}>
                      <div onClick={hasSizes ? () => toggle(g.key) : undefined} title={g.label}
                        style={{ cursor: hasSizes ? "pointer" : "default", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                          color: x ? C.muted : C.ink }}>
                        {hasSizes && <span style={{ color: C.muted, marginRight: 4 }}>{isOpen ? "▾" : "▸"}</span>}{g.label}
                      </div>
                      <div style={{ color: C.muted, fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {[g.suppliers.join(", "), hasSizes ? `размеров: ${g.sizes.length}` : null, g.stub ? "платежей в сетке нет" : null].filter(Boolean).join(" · ") || " "}
                      </div>
                    </td>
                    {x
                      ? [<td key="u" style={td} />, <td key="d" style={td} />]
                      : <SettingCells key={`${g.key}:${s?.unit_payout ?? ""}:${s?.sell_days ?? ""}`} s={s} canEdit={canEdit} busy={busy}
                          onSave={(v) => saveSetting(g.key, v)} />}
                    {sumCells(g)}
                    {grid.columns.map((c) => cellTd(g.cells, c, g, null))}
                  </tr>,
                  ...(isOpen ? g.sizes.map((sz) => (
                    <tr key={`${g.key}|${sz.key}`} style={{ borderTop: `1px solid ${soft("line", 45)}` }}>
                      <td style={{ ...td, ...stickyPhoto }} />
                      <td style={{ ...td, ...stickyName, paddingLeft: 22, fontSize: 12 }}>{sz.variant || "без размера"}</td>
                      <td style={td} /><td style={td} />
                      {sumCells(sz, true)}
                      {grid.columns.map((c) => cellTd(sz.cells, c, g, sz))}
                    </tr>
                  )) : []),
                ];
              })}
            </tbody>
            {groups.length > 0 && (
              <tfoot>
                {[
                  mode !== "in" && { key: "out", label: "Платежи", val: (c) => c?.out || 0, sign: "−", color: C.neg },
                  mode !== "out" && { key: "in", label: "Поступления", val: (c) => c?.in || 0, sign: "+", color: C.pos },
                  mode === "all" && { key: "net", label: "Сальдо", val: (c) => (c ? c.in - c.out : 0), net: true },
                  mode === "all" && { key: "run", label: "Сальдо нарастающим", run: true, net: true },
                ].filter(Boolean).map((r, i) => (
                  <tr key={r.key} style={{ borderTop: i === 0 ? `2px solid ${C.line}` : `1px solid ${soft("line", 45)}` }}>
                    <td style={{ ...td, ...stickyPhoto }} />
                    <td style={{ ...td, ...stickyName, fontWeight: 600 }} title={r.run ? "Поступления − платежи с первой колонки, без остатков на счетах" : ""}>{i === 0 ? `Итого · ${r.label.toLowerCase()}` : r.label}</td>
                    <td style={td} /><td style={td} />
                    {i === 0 ? sumCells(t) : Array.from({ length: nSum }, (_, k) => <td key={k} style={{ ...td, ...(k === nSum - 1 ? { borderRight: `1px solid ${C.line}` } : {}) }} />)}
                    {grid.columns.map((c) => {
                      const v = r.run ? grid.running[c.key] : r.val(t.cells[c.key]);
                      const color = r.net ? (v < 0 ? C.neg : v > 0 ? C.pos : C.faint) : (c.key === "late" ? C.neg : r.color);
                      const txt = Math.abs(v) < 0.5 ? (r.run ? "0" : "") : `${r.net ? (v > 0 ? "+" : "−") : r.sign}${short(Math.abs(v))}`;
                      return (
                        <td key={c.key} title={Math.abs(v) >= 0.5 ? rub(v) : ""} style={{ ...td, textAlign: "center", fontWeight: 600, fontSize: 12, background: colBg(c),
                          color, whiteSpace: "nowrap", borderLeft: `1px solid ${soft("line", 40)}` }}>{txt}</td>
                      );
                    })}
                  </tr>
                ))}
              </tfoot>
            )}
          </table>
        </div>
      )}

      {m && (
        <div onClick={() => setModal(null)} style={{ position: "fixed", inset: 0, background: soft("bg", 70), zIndex: 50, display: "flex",
          alignItems: "flex-start", justifyContent: "center", padding: "8vh 16px 16px" }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: 12, padding: 18,
            width: "100%", maxWidth: 780, maxHeight: "84vh", overflowY: "auto", boxSizing: "border-box" }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginBottom: 10 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 16, fontWeight: 600 }}>{m.label}{m.sizeKey != null ? ` · ${m.sizeVariant || "без размера"}` : ""}</div>
                <div style={{ color: C.muted, fontSize: 12 }}>{MONEY_MODE_LABELS[mode]} · {m.colTitle}</div>
              </div>
              <button onClick={() => setModal(null)} style={{ ...inp, cursor: "pointer" }}>Закрыть</button>
            </div>
            {mOut.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, color: C.muted, marginBottom: 4 }}>Платежи · {rub(mOut.reduce((s, e) => s + e.amount, 0))}</div>
                {mOut.map((e) => (
                  <div key={e.id} style={{ fontSize: 13, padding: "4px 0", borderBottom: `1px solid ${soft("line", 50)}` }}>
                    {ddmmyy(e.date)} · {e.what}{e.variant ? ` · ${e.variant}` : ""} · <b>{rub(e.amount)}</b>{" "}
                    <span style={{ ...pill, color: e.done ? C.muted : C.ink, background: soft(e.done ? "muted" : "neg", 14), ...(e.estimate ? { border: `1px dashed ${C.neg}`, background: "transparent" } : {}) }}>
                      {e.done ? "оплачено" : e.estimate ? "оценка" : "к оплате"}</span>
                    {e.source === "plan" && e.unitCost ? <span style={{ color: C.muted }}> · {rub(e.unitCost)}/шт</span> : null}
                    {e.orderId ? <> · <a href={`/cabinets/${cabinetId}/fin-purchases/${e.orderId}`} style={{ color: C.accent, textDecoration: "none" }}>
                      {e.supplier || "Заказ"}{e.orderNo ? ` · №${e.orderNo}` : ""}</a></> : null}
                  </div>
                ))}
                <div style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>
                  Суммы по календарю разложены по позициям заказа: оплаты товара — по сумме позиции в ¥, прочее и логистика — по весу (нет веса — по штукам).
                  Дата и отметка «оплачено» правятся в платёжном календаре.
                </div>
              </div>
            )}
            {mIn.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, color: C.muted, marginBottom: 4 }}>Поступления (прогноз) · {rub(mIn.reduce((s, p) => s + p.amount, 0))}</div>
                {mIn.map((p) => (
                  <div key={p.id} style={{ fontSize: 13, padding: "4px 0", borderBottom: `1px solid ${soft("line", 50)}` }}>
                    {p.variant || "без размера"} · партия приезжает ≈ {ddmmyy(p.deliveryDt)}{p.source === "plan" ? " (план)" : p.orderNo ? ` (заказ №${p.orderNo})` : ""} ·
                    за {nf1.format(p.qty)} шт · <b>{rub(p.amount)}</b>
                    <span style={{ color: C.muted }}> · выплаты {ddmm(p.from)}–{ddmm(p.to)}</span>
                  </div>
                ))}
                <div style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>
                  Прогноз: шт × «₽/шт» товара, продажи равномерно {sellDaysOf(settings[m.groupKey])} дн после приезда, деньги — через {data?.lag ?? 14} дн после продажи.
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
