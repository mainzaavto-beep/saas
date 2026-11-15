"use client";
// «Производственный план» (15.11.2026): сетка на 6 месяцев «товар × даты» — фото, артикул, заказано / план / всего,
// дальше дни, недели или месяцы. Три вида: «Производство» (когда заканчивается производство), «Поставки» (когда
// товар приезжает) и «Общий» (оба события разом: производство — жёлтым, поставка — зелёным).
// В сетке — позиции существующих заказов (читаются как есть) и партии плана, вписанные руками прямо здесь
// (ещё не заказаны). Расчёт — lib/productionPlan.js, данные — роут production-plan.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { C, soft } from "@/lib/palette.js";
import { addDays, normLabel, DELIVERY_DAYS_DEFAULT } from "@/lib/purchaseItems.js";
import {
  buildPlanGrid, knownProducts, photoFor, planHorizon, monthLabel, PLAN_MODES, PLAN_MODE_LABELS, PLAN_SCALES,
  PLAN_SCALE_LABELS, PLAN_STATUS_LABELS, PLAN_STATUS_TONE, PLAN_MONTHS, PLAN_KINDS, PLAN_KIND_LABELS, PLAN_KIND_TONE,
} from "@/lib/productionPlan.js";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "—");
const ddmmyy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "—");
const inp = { padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, fontSize: 13 };
const td = { padding: "5px 6px" };
const pill = { display: "inline-block", minWidth: 30, padding: "1px 6px", borderRadius: 6, fontSize: 12, margin: 1, whiteSpace: "nowrap" };
const PHOTO_W = 56, NAME_W = 230;
const CSS = `
.pp-cell{cursor:pointer}
.pp-cell:hover{outline:1px solid var(--accent);outline-offset:-1px}
.pp-ph{position:relative;width:40px;height:40px}
.pp-ph .pp-x{display:none}
.pp-ph:hover .pp-x{display:flex}
`;

// Картинка → уменьшенный JPEG (длинная сторона ≤ 200 px): в БД лежит маленькая плашка, не оригинал.
function shrink(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 200 / Math.max(img.width, img.height, 1));
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round(img.width * k));
      cv.height = Math.max(1, Math.round(img.height * k));
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      resolve(cv.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("не удалось прочитать картинку")); };
    img.src = url;
  });
}

// Ключ, под которым лежит СВОЁ фото товара (его можно убрать); null — фото нет либо оно из каталога площадки.
function ownPhotoKey(group, photos) {
  if (photos[group.key]) return group.key;
  for (const l of [normLabel(group.label), ...(group.labels || [])]) if (photos[`l:${l}`]) return `l:${l}`;
  return null;
}

// Вид «Общий»: по плашке на событие, цвет — событие (производство / поставка), просроченное — красный текст.
function KindChips({ c, late }) {
  return PLAN_KINDS.filter((k) => c.kinds[k]).map((k) => {
    const x = c.kinds[k], open = x.ordered - x.done, tone = PLAN_KIND_TONE[k], name = PLAN_KIND_LABELS[k].toLowerCase();
    const col = late ? C.neg : C.ink;
    return (
      <span key={k} style={{ display: "inline-block" }}>
        {open > 0 && <span title={`${name} · заказано · ${PLAN_STATUS_LABELS[x.status] || ""}`}
          style={{ ...pill, color: col, background: soft(tone, 30) }}>{nf0.format(open)}</span>}
        {x.done > 0 && <span title={`${name} · выполнено`} style={{ ...pill, color: C.muted, background: soft(tone, 10) }}>✓{nf0.format(x.done)}</span>}
        {x.planned > 0 && <span title={`${name} · в плане — ещё не заказано`}
          style={{ ...pill, padding: "0 5px", color: col, background: soft(tone, 8), border: `1px dashed ${C[tone]}` }}>{nf0.format(x.planned)}</span>}
      </span>
    );
  });
}

function CellChips({ c, late, mode }) {
  if (mode === "all") return <KindChips c={c} late={late} />;
  const open = c.ordered - c.done;
  return (
    <>
      {open > 0 && <span title={`заказано · ${PLAN_STATUS_LABELS[c.status] || ""}`}
        style={{ ...pill, background: soft(late ? "neg" : PLAN_STATUS_TONE[c.status] || "muted", 26) }}>{nf0.format(open)}</span>}
      {c.done > 0 && <span title="выполнено" style={{ ...pill, color: C.muted, background: soft("muted", 12) }}>✓{nf0.format(c.done)}</span>}
      {c.planned > 0 && <span title="в плане — ещё не заказано"
        style={{ ...pill, padding: "0 5px", border: `1px dashed ${late ? C.neg : C.accent2}` }}>{nf0.format(c.planned)}</span>}
    </>
  );
}

// Партия плана в окне ячейки: правка количества, дат и заметки, удаление.
function PlanRow({ e, canEdit, busy, onSave, onDelete }) {
  const [v, setV] = useState({ variant: e.variant || "", qty: String(e.qty), prod: e.ownProdDt || "", delivery: e.ownDeliveryDt || "", note: e.note || "" });
  const set = (k) => (ev) => setV({ ...v, [k]: ev.target.value });
  if (!canEdit) {
    return (
      <div style={{ padding: "6px 0", fontSize: 13 }}>
        {e.variant || "без размера"} · <b>{nf0.format(e.qty)}</b> шт · произв. до {ddmmyy(e.prodDt)} · приезд ≈ {ddmmyy(e.deliveryDt)}
        {e.note ? <span style={{ color: C.muted }}> · {e.note}</span> : null}
      </div>
    );
  }
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "flex-end", flexWrap: "wrap", padding: "6px 0", borderBottom: `1px solid ${soft("line", 50)}` }}>
      <label style={{ fontSize: 11, color: C.muted }}>Размер<br />
        <input value={v.variant} onChange={set("variant")} style={{ ...inp, width: 80 }} /></label>
      <label style={{ fontSize: 11, color: C.muted }}>Кол-во<br />
        <input type="number" min="1" value={v.qty} onChange={set("qty")} style={{ ...inp, width: 80 }} /></label>
      <label style={{ fontSize: 11, color: C.muted }}>Произв. до{!v.prod && e.prodDt ? ` (≈ ${ddmm(e.prodDt)})` : ""}<br />
        <input type="date" value={v.prod} onChange={set("prod")} style={{ ...inp, width: 136 }} /></label>
      <label style={{ fontSize: 11, color: C.muted }}>Приезд{!v.delivery && e.deliveryDt ? ` (≈ ${ddmm(e.deliveryDt)})` : ""}<br />
        <input type="date" value={v.delivery} onChange={set("delivery")} style={{ ...inp, width: 136 }} /></label>
      <label style={{ fontSize: 11, color: C.muted, flex: "1 1 140px" }}>Заметка<br />
        <input value={v.note} onChange={set("note")} style={{ ...inp, width: "100%", boxSizing: "border-box" }} /></label>
      <button disabled={busy} onClick={() => onSave({ id: e.planId, variant: v.variant, qty: Number(v.qty), prod_dt: v.prod || null,
        delivery_dt: v.delivery || null, note: v.note })} style={{ ...inp, cursor: "pointer", borderColor: C.accent }}>Сохранить</button>
      <button disabled={busy} onClick={() => onDelete(e)} title="Убрать партию из плана" style={{ ...inp, cursor: "pointer", color: C.neg }}>Удалить</button>
    </div>
  );
}

// Форма «добавить в план»: товар (задан ячейкой либо вводится), размеры с количеством, даты, поставщик, заметка.
function PlanForm({ fixedLabel, init, products, articles, suppliers, busy, onSubmit }) {
  const blank = () => ({ variant: "", qty: "", free: true });
  const [label, setLabel] = useState(fixedLabel || "");
  const [supplier, setSupplier] = useState(init.supplier || "");
  const [prod, setProd] = useState(init.prod || "");
  const [delivery, setDelivery] = useState(init.delivery || "");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState(() => [...(init.sizes || []).map((s) => ({ variant: s, qty: "", free: false })), ...(init.single ? [] : [blank()])]);
  const setRow = (i, k, val) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: val } : r)));

  // Ввели название известного товара — подставляем его размеры и поставщика (если количества ещё не вводили).
  const onLabelBlur = () => {
    if (fixedLabel) return;
    const p = products.find((x) => normLabel(x.label) === normLabel(label));
    if (!p) return;
    if (!supplier && p.supplier) setSupplier(p.supplier);
    if (p.sizes.length && rows.every((r) => !r.qty && r.free && !r.variant)) setRows([...p.sizes.map((s) => ({ variant: s, qty: "", free: false })), blank()]);
  };
  const submit = () => {
    const filled = rows.filter((r) => Number(r.qty) > 0).map((r) => ({ variant: r.variant, qty: Number(r.qty) }));
    if (!String(label).trim()) return alert("Укажите товар");
    if (!filled.length) return alert("Укажите количество хотя бы по одному размеру");
    if (!prod && !delivery) return alert("Укажите дату производства или приезда");
    onSubmit({ action: "create", label, supplier, note, prod_dt: prod || null, delivery_dt: delivery || null, rows: filled });
  };
  const lab = { fontSize: 11, color: C.muted };

  return (
    <div>
      {!fixedLabel && (
        <div style={{ marginBottom: 8 }}>
          <label style={lab}>Товар (артикул поставщика или название, как в заказе)<br />
            <input list="pp-labels" value={label} onChange={(e) => setLabel(e.target.value)} onBlur={onLabelBlur} autoFocus
              style={{ ...inp, width: "100%", boxSizing: "border-box" }} /></label>
          <datalist id="pp-labels">
            {[...new Set([...products.map((p) => p.label), ...articles.map((a) => a.code)])].map((s) => <option key={s} value={s} />)}
          </datalist>
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {rows.map((r, i) => (
          <label key={i} style={{ ...lab, display: "flex", flexDirection: "column", gap: 2 }}>
            {r.free
              ? <input value={r.variant} onChange={(e) => setRow(i, "variant", e.target.value)} placeholder={rows.length > 1 ? "другой размер" : "размер"}
                  style={{ ...inp, width: 96, padding: "3px 6px", fontSize: 12 }} />
              : <span style={{ padding: "4px 2px", color: C.ink, fontSize: 12 }}>{r.variant || "без размера"}</span>}
            <input type="number" min="1" value={r.qty} onChange={(e) => setRow(i, "qty", e.target.value)} placeholder="шт" style={{ ...inp, width: 96 }} />
          </label>
        ))}
        {!init.single && <button onClick={() => setRows([...rows, blank()])} style={{ ...inp, cursor: "pointer", alignSelf: "flex-end" }}>+ размер</button>}
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "flex-end", flexWrap: "wrap" }}>
        <label style={lab}>Производство до<br />
          <input type="date" value={prod} onChange={(e) => setProd(e.target.value)} style={{ ...inp, width: 140 }} /></label>
        <label style={lab}>Приезд на склад<br />
          <input type="date" value={delivery} onChange={(e) => setDelivery(e.target.value)} style={{ ...inp, width: 140 }} /></label>
        <label style={lab}>Поставщик<br />
          <input list="pp-suppliers" value={supplier} onChange={(e) => setSupplier(e.target.value)} style={{ ...inp, width: 150 }} /></label>
        <datalist id="pp-suppliers">{suppliers.map((s) => <option key={s} value={s} />)}</datalist>
        <label style={{ ...lab, flex: "1 1 140px" }}>Заметка<br />
          <input value={note} onChange={(e) => setNote(e.target.value)} style={{ ...inp, width: "100%", boxSizing: "border-box" }} /></label>
        <button disabled={busy} onClick={submit} style={{ ...inp, cursor: "pointer", background: soft("accent", 18), borderColor: C.accent }}>Добавить в план</button>
      </div>
      <div style={{ color: C.muted, fontSize: 12, marginTop: 6 }}>
        Достаточно одной даты: вторая посчитается сама (между производством и приездом {DELIVERY_DAYS_DEFAULT} дн).
      </div>
    </div>
  );
}

export default function ProductionPlanPage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("production");
  const [scale, setScale] = useState("week");
  const [f, setF] = useState({ q: "", supplier: "", source: "", done: false });
  const [open, setOpen] = useState(() => new Set()); // развёрнутые товары (размеры)
  const [modal, setModal] = useState(null);          // { kind: 'cell', … } | { kind: 'new' }
  const [nonce, setNonce] = useState(0);             // сброс формы после добавления
  const fileRef = useRef(null);
  const photoKey = useRef(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/production-plan`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setData(j); setErr("");
    } catch (e) {
      console.error("production-plan load", e);
      setErr(String(e.message || e));
    }
  }, [cabinetId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") setModal(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const entries = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    return (data?.entries || []).filter((e) => {
      if (f.supplier && e.supplier !== f.supplier) return false;
      if (f.source && e.source !== f.source) return false;
      if (!q) return true;
      return [e.groupLabel, e.label, e.variant, e.supplier, e.orderNo, e.note].some((v) => v != null && String(v).toLowerCase().includes(q));
    });
  }, [data, f]);
  const grid = useMemo(() => buildPlanGrid(entries, { mode, scale, today: data?.today, showDone: f.done }), [entries, mode, scale, data, f.done]);
  const products = useMemo(() => knownProducts(data?.entries || []), [data]);
  // Шапка недельной сетки: месяцы над неделями.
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
  const photos = data?.photos || {}, catalogPhotos = data?.catalogPhotos || {};

  async function post(body) {
    setBusy(true);
    try {
      const res = await fetch(`/api/cabinets/${cabinetId}/production-plan`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      await load();
      return true;
    } catch (e) {
      console.error("production-plan post", e);
      alert(`Не сохранилось: ${e.message || e}`);
      return false;
    } finally { setBusy(false); }
  }

  const pickPhoto = (key) => { photoKey.current = key; fileRef.current?.click(); };
  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !photoKey.current) return;
    try {
      const photo = await shrink(file);
      await post({ action: "photo_set", key: photoKey.current, photo });
    } catch (er) {
      console.error("production-plan photo", er);
      alert(`Фото не загрузилось: ${er.message || er}`);
    }
  }

  // Дата по умолчанию для ячейки: начало колонки, но не раньше сегодня.
  const colDate = (col) => {
    const today = grid.today;
    if (col.key === "late") return today;
    if (col.key === "later") return addDays(planHorizon(today).end, 1);
    return col.from < today ? today : col.from;
  };
  const colTitle = (col) => (col.key === "late" ? "Просрочено" : col.key === "later" ? "Позже горизонта"
    : scale === "month" ? col.label : scale === "day" ? ddmmyy(col.from) : `неделя ${ddmm(col.from)}–${ddmm(col.to)}`);
  const openCell = (g, s, col) => setModal({ kind: "cell", groupKey: g.key, label: g.label, supplier: g.suppliers[0] || "",
    sizeKey: s ? s.key : null, sizeVariant: s ? s.variant : null, colKey: col.key, colTitle: colTitle(col), date: colDate(col) });
  const toggle = (key) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const allOpen = grid.groups.length > 0 && grid.groups.every((g) => open.has(g.key));

  const tab = (cur, set, key, label) => (
    <button key={key} onClick={() => set(key)} style={{ ...inp, cursor: "pointer", border: `1px solid ${cur === key ? C.accent : C.line}`,
      background: cur === key ? soft("accent", 15) : "transparent" }}>{label}</button>
  );
  const colBg = (col) => (col.current ? soft("accent", 7) : col.weekend ? soft("muted", 7) : "transparent");
  const colTh = (col) => ({ ...td, textAlign: "center", whiteSpace: "nowrap", minWidth: scale === "month" ? 96 : scale === "day" ? 30 : 52,
    fontWeight: 500, fontSize: 12, ...(scale === "day" ? { padding: "5px 2px" } : {}),
    color: col.key === "late" ? C.neg : col.current ? C.ink : C.muted, background: col.current ? soft("accent", 14) : "transparent",
    borderLeft: `1px solid ${soft("line", 40)}` });
  const cellTd = (cells, col, g, s) => {
    const c = cells[col.key];
    const clickable = canEdit || !!c;
    return (
      <td key={col.key} className={clickable ? "pp-cell" : undefined} onClick={clickable ? () => openCell(g, s, col) : undefined}
        style={{ ...td, textAlign: "center", background: colBg(col), borderLeft: `1px solid ${soft("line", 40)}`,
          ...(scale === "day" ? { padding: "5px 1px" } : {}) }}>
        {c && <CellChips c={c} late={col.key === "late"} mode={mode} />}
      </td>
    );
  };
  const stickyPhoto = { position: "sticky", left: 0, width: PHOTO_W, minWidth: PHOTO_W, background: C.surface, zIndex: 1 };
  const stickyName = { position: "sticky", left: PHOTO_W, width: NAME_W, minWidth: NAME_W, maxWidth: NAME_W, background: C.surface, zIndex: 1,
    borderRight: `1px solid ${C.line}` };
  // Три колонки количества: заказано (из «Заказов»), план (вписано руками, ещё не заказано), всего.
  const qtyTh = { ...td, textAlign: "right", color: C.muted, fontWeight: 500, whiteSpace: "nowrap" };
  const qtyCells = (o, small) => {
    const st = { ...td, textAlign: "right", whiteSpace: "nowrap", ...(small ? { fontSize: 12 } : {}) };
    return [
      <td key="qo" style={st}>{o.ordered ? nf0.format(o.ordered) : <span style={{ color: C.faint }}>—</span>}</td>,
      <td key="qp" style={{ ...st, color: o.planned ? C.accent2 : C.faint }}>{o.planned ? nf0.format(o.planned) : "—"}</td>,
      <td key="qt" style={{ ...st, borderRight: `1px solid ${C.line}` }}><b>{nf0.format(o.total)}</b></td>,
    ];
  };

  const photoCell = (g) => {
    const src = photoFor(g, photos, catalogPhotos);
    const own = ownPhotoKey(g, photos);
    return (
      <div className="pp-ph">
        {src
          ? <img src={src} alt="" onClick={canEdit ? () => pickPhoto(g.key) : undefined} title={canEdit ? "Заменить фото" : ""}
              style={{ width: 40, height: 40, objectFit: "cover", borderRadius: 6, display: "block", cursor: canEdit ? "pointer" : "default" }} />
          : <div onClick={canEdit ? () => pickPhoto(g.key) : undefined} title={canEdit ? "Добавить фото" : "Фото нет"}
              style={{ width: 38, height: 38, borderRadius: 6, border: `1px dashed ${C.line}`, color: C.faint, display: "flex", alignItems: "center",
                justifyContent: "center", fontSize: 16, cursor: canEdit ? "pointer" : "default" }}>{canEdit ? "+" : ""}</div>}
        {canEdit && own && (
          <button className="pp-x" disabled={busy} title="Убрать фото" onClick={() => { if (confirm("Убрать фото товара?")) post({ action: "photo_clear", key: own }); }}
            style={{ position: "absolute", top: -6, right: -6, width: 18, height: 18, borderRadius: 9, border: `1px solid ${C.line}`, background: C.surface,
              color: C.neg, fontSize: 11, lineHeight: 1, alignItems: "center", justifyContent: "center", cursor: "pointer", padding: 0 }}>×</button>
        )}
      </div>
    );
  };

  // Окно ячейки берёт записи из текущей сетки — после сохранения видно новое состояние.
  const m = modal?.kind === "cell" ? modal : null;
  const mGroup = m ? grid.groups.find((g) => g.key === m.groupKey) : null;
  const mRow = mGroup ? (m.sizeKey == null ? mGroup : mGroup.sizes.find((s) => s.key === m.sizeKey)) : null;
  const mEntries = mRow?.cells[m.colKey]?.entries || [];
  const mOrders = mEntries.filter((e) => e.source === "order"), mPlans = mEntries.filter((e) => e.source === "plan");
  const dateInit = (date) => (mode === "delivery" ? { prod: "", delivery: date } : { prod: date, delivery: "" });
  const twoRows = scale !== "month"; // дни и недели — месяцы строкой выше
  const doneWord = mode === "production" ? "произведённое" : mode === "delivery" ? "приехавшее" : "выполненное";

  return (
    <div style={{ fontFamily: FONT, color: C.ink, padding: "20px 28px" }}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <input ref={fileRef} type="file" accept="image/*" onChange={onFile} style={{ display: "none" }} />
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>Производственный план</h1>
      <div style={{ color: C.muted, fontSize: 13, marginBottom: 14, maxWidth: 980 }}>
        Сетка на {PLAN_MONTHS} месяцев: что и когда заканчивают производить и когда товар приезжает. Заказанное берётся из «Заказов» (даты — те же,
        что в «Товарах в закупке»); будущие партии, которых ещё нет в заказах, вписываются прямо сюда — нажмите на ячейку.
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10, flexWrap: "wrap" }}>
        {PLAN_MODES.map((k) => tab(mode, setMode, k, PLAN_MODE_LABELS[k]))}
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
        <label style={{ fontSize: 13, color: C.muted, display: "flex", gap: 4, alignItems: "center" }}>
          <input type="checkbox" checked={f.done} onChange={(e) => setF({ ...f, done: e.target.checked })} />
          показывать {doneWord}
        </label>
        <button onClick={() => setOpen(allOpen ? new Set() : new Set(grid.groups.map((g) => g.key)))} style={{ ...inp, cursor: "pointer" }}>
          {allOpen ? "Свернуть размеры" : "Развернуть размеры"}
        </button>
        {canEdit && <button onClick={() => { setNonce((n) => n + 1); setModal({ kind: "new" }); }}
          style={{ ...inp, cursor: "pointer", marginLeft: "auto", background: soft("accent", 18), borderColor: C.accent }}>+ Партия в план</button>}
      </div>

      <div style={{ display: "flex", gap: 18, fontSize: 13, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
        <span>Заказано: <b>{nf0.format(grid.totals.ordered)}</b> шт</span>
        <span>В плане: <b>{nf0.format(grid.totals.planned)}</b> шт</span>
        <span style={{ color: grid.totals.late ? C.neg : C.muted }}>Просрочено: <b>{nf0.format(grid.totals.late)}</b> шт</span>
        {!f.done && mode !== "all" && grid.hidden.done > 0 && <span style={{ color: C.muted }}>
          {mode === "production" ? "уже произведено" : "уже приехало"} (скрыто): {nf0.format(grid.hidden.done)} шт</span>}
        {!f.done && mode === "all" && (grid.hidden.byKind.production > 0 || grid.hidden.byKind.delivery > 0) && <span style={{ color: C.muted }}>
          скрыто: произведено {nf0.format(grid.hidden.byKind.production)} шт, приехало {nf0.format(grid.hidden.byKind.delivery)} шт</span>}
        {mode === "all"
          ? <span style={{ color: C.muted, marginLeft: "auto", fontSize: 12 }}>
              <span style={{ ...pill, color: C.ink, background: soft(PLAN_KIND_TONE.production, 30) }}>120</span> производство
              <span style={{ ...pill, color: C.ink, background: soft(PLAN_KIND_TONE.delivery, 30), marginLeft: 10 }}>120</span> поставка
              <span style={{ ...pill, padding: "0 5px", border: `1px dashed ${C.muted}`, marginLeft: 10 }}>120</span> план, ещё не заказано
              <span style={{ marginLeft: 10 }} title="Одни и те же штуки стоят и на дате производства, и на дате приезда">· сумма по дням больше «Всего» — это два события</span>
            </span>
          : <span style={{ color: C.muted, marginLeft: "auto", fontSize: 12 }}>
              <span style={{ ...pill, background: soft("blue", 26) }}>120</span> заказано (цвет — статус)
              <span style={{ ...pill, padding: "0 5px", border: `1px dashed ${C.accent2}`, marginLeft: 10 }}>120</span> план, ещё не заказано
            </span>}
      </div>

      {err && <div style={{ color: C.neg, marginBottom: 10 }}>Ошибка: {err}</div>}
      {!data && !err && <div style={{ color: C.muted }}>Загрузка…</div>}

      {data && (
        <div style={{ overflowX: "auto", border: `1px solid ${C.line}`, borderRadius: 10, background: C.surface }}>
          <table style={{ borderCollapse: "collapse", fontSize: 13, width: "100%" }}>
            <thead>
              <tr style={{ borderBottom: twoRows ? "none" : `1px solid ${C.line}` }}>
                <th rowSpan={twoRows ? 2 : 1} style={{ ...td, ...stickyPhoto, textAlign: "left", color: C.muted, fontWeight: 500 }}>Фото</th>
                <th rowSpan={twoRows ? 2 : 1} style={{ ...td, ...stickyName, textAlign: "left", color: C.muted, fontWeight: 500 }}>Артикул</th>
                <th rowSpan={twoRows ? 2 : 1} style={qtyTh} title="Из «Заказов»">Заказано</th>
                <th rowSpan={twoRows ? 2 : 1} style={qtyTh} title="Вписано в план руками, ещё не заказано">План</th>
                <th rowSpan={twoRows ? 2 : 1} style={{ ...qtyTh, borderRight: `1px solid ${C.line}` }}>Всего, шт</th>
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
              {grid.groups.length === 0 && (
                <tr><td colSpan={5 + grid.columns.length} style={{ ...td, padding: 28, color: C.muted, textAlign: "center" }}>
                  {(data.entries || []).length === 0
                    ? "В плане пока пусто: нет ни заказов, ни вписанных партий. Нажмите «+ Партия в план»."
                    : "По этим фильтрам ничего нет." + (!f.done && grid.hidden.done > 0 ? " Всё уже выполнено — включите показ выполненного." : "")}
                </td></tr>
              )}
              {grid.groups.map((g) => {
                const hasSizes = g.sizes.length > 1 || (g.sizes[0] && g.sizes[0].variant);
                const isOpen = hasSizes && open.has(g.key);
                return [
                  <tr key={g.key} style={{ borderTop: `1px solid ${C.line}` }}>
                    <td style={{ ...td, ...stickyPhoto }}>{photoCell(g)}</td>
                    <td style={{ ...td, ...stickyName }}>
                      <div onClick={hasSizes ? () => toggle(g.key) : undefined} title={g.label}
                        style={{ cursor: hasSizes ? "pointer" : "default", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {hasSizes && <span style={{ color: C.muted, marginRight: 4 }}>{isOpen ? "▾" : "▸"}</span>}{g.label}
                      </div>
                      <div style={{ color: C.muted, fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {[g.suppliers.join(", "), hasSizes ? `размеров: ${g.sizes.length}` : null].filter(Boolean).join(" · ") || " "}
                      </div>
                    </td>
                    {qtyCells(g)}
                    {grid.columns.map((c) => cellTd(g.cells, c, g, null))}
                  </tr>,
                  ...(isOpen ? g.sizes.map((s) => (
                    <tr key={`${g.key}|${s.key}`} style={{ borderTop: `1px solid ${soft("line", 45)}`, color: C.ink }}>
                      <td style={{ ...td, ...stickyPhoto }} />
                      <td style={{ ...td, ...stickyName, paddingLeft: 22, fontSize: 12 }}>{s.variant || "без размера"}</td>
                      {qtyCells(s, true)}
                      {grid.columns.map((c) => cellTd(s.cells, c, g, s))}
                    </tr>
                  )) : []),
                ];
              })}
            </tbody>
            {grid.groups.length > 0 && (
              <tfoot>
                <tr style={{ borderTop: `2px solid ${C.line}` }}>
                  <td style={{ ...td, ...stickyPhoto }} />
                  <td style={{ ...td, ...stickyName, fontWeight: 600 }}>Итого</td>
                  {qtyCells(grid.totals)}
                  {grid.columns.map((c) => (
                    <td key={c.key} style={{ ...td, textAlign: "center", fontWeight: 600, fontSize: 12, background: colBg(c),
                      color: c.key === "late" ? C.neg : C.ink, borderLeft: `1px solid ${soft("line", 40)}` }}>
                      {!grid.totals.cells[c.key] ? "" : mode === "all"
                        ? PLAN_KINDS.filter((k) => grid.totals.cells[c.key].kinds[k]).map((k) => (
                            <div key={k} title={PLAN_KIND_LABELS[k]} style={{ color: c.key === "late" ? C.neg : C[PLAN_KIND_TONE[k]] }}>
                              {nf0.format(grid.totals.cells[c.key].kinds[k].qty)}</div>))
                        : nf0.format(grid.totals.cells[c.key].qty)}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {modal && (
        <div onClick={() => setModal(null)} style={{ position: "fixed", inset: 0, background: soft("bg", 70), zIndex: 50, display: "flex",
          alignItems: "flex-start", justifyContent: "center", padding: "8vh 16px 16px" }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: 12, padding: 18,
            width: "100%", maxWidth: 780, maxHeight: "84vh", overflowY: "auto", boxSizing: "border-box" }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginBottom: 10 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 16, fontWeight: 600 }}>
                  {m ? `${m.label}${m.sizeKey != null ? ` · ${m.sizeVariant || "без размера"}` : ""}` : "Новая партия в план"}
                </div>
                {m && <div style={{ color: C.muted, fontSize: 12 }}>{PLAN_MODE_LABELS[mode]} · {m.colTitle}</div>}
              </div>
              <button onClick={() => setModal(null)} style={{ ...inp, cursor: "pointer" }}>Закрыть</button>
            </div>

            {m && mOrders.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, color: C.muted, marginBottom: 4 }}>Из заказов</div>
                {mOrders.map((e) => (
                  <div key={e.id} style={{ fontSize: 13, padding: "4px 0", borderBottom: `1px solid ${soft("line", 50)}` }}>
                    {e.variant || "без размера"} · <b>{nf0.format(e.qty)}</b> шт ·{" "}
                    <span style={{ ...pill, background: soft(PLAN_STATUS_TONE[e.status] || "muted", 22) }}>{PLAN_STATUS_LABELS[e.status] || e.status}</span>
                    {" "}· произв. до {ddmmyy(e.prodDt)}{e.prodDefault ? " (расчёт)" : ""} · приезд ≈ {ddmmyy(e.deliveryDt)}{e.deliveryDefault ? " (расчёт)" : ""} ·{" "}
                    <a href={`/cabinets/${cabinetId}/fin-purchases/${e.orderId}`} style={{ color: C.accent, textDecoration: "none" }}>
                      {e.supplier || "Заказ"}{e.orderNo ? ` · ${e.orderNo}` : ""}{e.shipmentNo ? ` · отправка ${e.shipmentNo}` : ""}
                    </a>
                  </div>
                ))}
                <div style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>Даты и этап заказанного правятся в заказе или на «Товарах в закупке».</div>
              </div>
            )}

            {m && mPlans.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, color: C.muted, marginBottom: 2 }}>В плане (ещё не заказано)</div>
                {mPlans.map((e) => (
                  <PlanRow key={`${e.id}:${e.qty}:${e.ownProdDt}:${e.ownDeliveryDt}:${e.variant}:${e.note}`} e={e} canEdit={canEdit} busy={busy}
                    onSave={(body) => post({ action: "update", ...body })}
                    onDelete={(x) => { if (confirm(`Убрать из плана: ${x.label}${x.variant ? ` · ${x.variant}` : ""}, ${x.qty} шт?`)) post({ action: "delete", id: x.planId }); }} />
                ))}
                {canEdit && <div style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>Когда партия заказана и появилась в «Заказах» — уберите её из плана, иначе она посчитается дважды.</div>}
              </div>
            )}

            {m && !mOrders.length && !mPlans.length && !canEdit && <div style={{ color: C.muted, fontSize: 13 }}>В этой ячейке пусто.</div>}

            {canEdit && (
              <div>
                {m && <div style={{ fontSize: 12, color: C.muted, marginBottom: 6 }}>Добавить в план</div>}
                <PlanForm key={`${m ? `${m.groupKey}|${m.sizeKey}|${m.colKey}` : "new"}:${nonce}`}
                  fixedLabel={m ? m.label : null}
                  init={m
                    ? { supplier: m.supplier, ...dateInit(m.date), single: m.sizeKey != null,
                        sizes: m.sizeKey != null ? [m.sizeVariant || ""] : (products.find((p) => p.key === m.groupKey)?.sizes || []) }
                    : { supplier: "", prod: "", delivery: "", sizes: [] }}
                  products={products} articles={data?.articles || []} suppliers={data?.suppliers || []} busy={busy}
                  onSubmit={async (body) => { if (await post(body)) { if (m) setNonce((n) => n + 1); else setModal(null); } }} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
