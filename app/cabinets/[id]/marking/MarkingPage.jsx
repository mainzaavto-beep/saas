"use client";
// «Честный знак» (01.12.2026): модели справочника → размеры → GTIN, свободные коды маркировки рядом с потребностью
// (на ФФ ≈, заказано и не пришло, в плане производства); загрузка кодов файлом СУЗ, выдача с отметкой «кому»,
// скачивание TXT/CSV/PDF-этикеток, списание и возврат. Данные и запись — роут marking, строгость учёта — в БД.
import { useCallback, useEffect, useMemo, useState } from "react";
import { C, soft } from "@/lib/palette.js";
import { LABEL_SIZES, LABEL_DEFAULT, pdfParts } from "@/lib/markingLabels.js";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const inp = { padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, fontSize: 13 };
const btn = { ...inp, cursor: "pointer", background: "transparent" };
const btnMain = { ...btn, background: C.accent, color: "#fff", border: "none" };
const th = { padding: "6px 8px", textAlign: "left", fontWeight: 600, fontSize: 12, color: C.muted, borderBottom: `1px solid ${C.line}` };
const td = { padding: "6px 8px", verticalAlign: "top", borderBottom: `1px solid ${soft("line", 50)}` };
const num = { ...td, textAlign: "right", whiteSpace: "nowrap" };
const REASONS = { dup_in_db: "уже есть в базе", dup_in_file: "повтор в файле", wrong_gtin: "чужой GTIN", bad_format: "не разобрано",
  no_tail: "нет криптохвоста 91/92 — для печати непригоден, выгрузите коды из СУЗ полностью" };
const fmtDt = (s) => (s ? new Date(s.replace(" ", "T")).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) : "");

function Modal({ title, onClose, children, wide }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 50, display: "flex",
      alignItems: "flex-start", justifyContent: "center", paddingTop: "6vh" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: C.surface, color: C.ink, borderRadius: 12, padding: 18,
        width: wide ? 820 : 480, maxWidth: "94vw", maxHeight: "86vh", overflow: "auto", border: `1px solid ${C.line}` }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <b style={{ fontSize: 15 }}>{title}</b>
          <button style={btn} onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// count — сколько кодов выдачи сейчас выдано: PDF больше PDF_PART_SIZE этикеток — частями.
function Downloads({ cabinetId, issueId, count }) {
  const [label, setLabel] = useState(LABEL_DEFAULT);
  const href = (f, part) => `/api/cabinets/${cabinetId}/marking?issue=${issueId}&format=${f}${f === "pdf" ? `&label=${label}&part=${part}` : ""}`;
  const parts = Math.max(1, pdfParts(count));
  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <a style={btn} href={href("txt")}>TXT</a>
      <a style={btn} href={href("csv")}>CSV</a>
      {Array.from({ length: parts }, (_, i) => (
        <a key={i} style={btn} href={href("pdf", i + 1)}>{parts > 1 ? `PDF ${i + 1}/${parts}` : "PDF"}</a>
      ))}
      <select style={inp} value={label} onChange={(e) => setLabel(e.target.value)} title="Размер этикетки, мм">
        {Object.keys(LABEL_SIZES).map((k) => <option key={k} value={k}>{k.replace("x", "×")} мм</option>)}
      </select>
    </span>
  );
}

export default function MarkingPage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("codes");
  const [q, setQ] = useState("");
  const [modal, setModal] = useState(null); // { kind, ... }

  const api = `/api/cabinets/${cabinetId}/marking`;
  const load = useCallback(async () => {
    try {
      const r = await fetch(api, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setData(j); setErr("");
    } catch (e) {
      console.error("marking load", e);
      setErr(String(e.message || e));
    }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  const role = data?.role;
  const canEdit = role === "owner" || role === "manager";
  const isOwner = role === "owner";

  async function post(action, body) {
    setBusy(true);
    try {
      const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...body }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      return j;
    } catch (e) {
      console.error(`marking ${action}`, e);
      alert(`Не получилось: ${e.message || e}`);
      return null;
    } finally { setBusy(false); }
  }

  const groups = useMemo(() => {
    const s = q.trim().toLowerCase();
    const out = [];
    for (const r of data?.rows || []) {
      if (s && ![r.code, r.name, r.size, ...r.gtins.map((g) => g.gtin)].some((v) => v && String(v).toLowerCase().includes(s))) continue;
      let g = out[out.length - 1];
      if (!g || g.articleId !== r.articleId) { g = { articleId: r.articleId, code: r.code, name: r.name, photo: r.photo, rows: [] }; out.push(g); }
      g.rows.push(r);
    }
    return out;
  }, [data, q]);

  const totals = useMemo(() => {
    const t = { free: 0, short: 0 };
    for (const r of data?.rows || []) { t.free += r.free; if (r.short) t.short++; }
    return t;
  }, [data]);

  const issuesShown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.issues || []).filter((i) => !s || [i.model, i.modelName, i.size, i.gtin, i.recipient, i.note]
      .some((v) => v && String(v).toLowerCase().includes(s)));
  }, [data, q]);

  if (err && !data) return <div style={{ padding: 24, fontFamily: FONT, color: C.neg }}>Ошибка: {err}</div>;
  if (!data) return <div style={{ padding: 24, fontFamily: FONT, color: C.muted }}>Загрузка…</div>;

  return (
    <div style={{ padding: 20, fontFamily: FONT, color: C.ink }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>Честный знак</h1>
        <span style={{ color: C.muted, fontSize: 13 }}>свободно кодов: <b>{nf0.format(totals.free)}</b>
          {totals.short > 0 && <> · <span style={{ color: C.neg }}>не хватает под план: {totals.short} разм.</span></>}</span>
        <div style={{ flex: 1 }} />
        {["codes", "issues"].map((k) => (
          <button key={k} style={{ ...btn, ...(tab === k ? { background: soft("accent", 20), borderColor: C.accent } : {}) }}
            onClick={() => setTab(k)}>{k === "codes" ? "Коды" : `Выдачи (${data.issues.length})`}</button>
        ))}
        <input style={{ ...inp, width: 200 }} placeholder="Поиск: модель, размер, GTIN" value={q} onChange={(e) => setQ(e.target.value)} />
        {canEdit && <button style={btn} onClick={() => setModal({ kind: "wbAct" })} title="Акт приёмки товара WB (xlsx) → CSV кодов для УПД в ЛК Честного знака">Акт WB → CSV</button>}
        {canEdit && <button style={btn} onClick={() => setModal({ kind: "candidates" })}>Найти GTIN в карточках</button>}
        {canEdit && <button style={btnMain} onClick={() => setModal({ kind: "gtin" })}>+ GTIN</button>}
      </div>

      {tab === "codes" ? (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr>
            <th style={th}>Модель · размер</th><th style={th}>GTIN</th>
            <th style={{ ...th, textAlign: "right" }}>Свободно кодов</th>
            <th style={{ ...th, textAlign: "right" }} title="Принято на ФФ из «Закупок» − ушло на WB/Ozon, по размеру (приблизительно)">На ФФ ≈</th>
            <th style={{ ...th, textAlign: "right" }}>Заказано, не пришло</th>
            <th style={{ ...th, textAlign: "right" }}>В плане производства</th>
            <th style={th} />
          </tr></thead>
          <tbody>
            {groups.length === 0 && <tr><td style={td} colSpan={7}>Пока пусто: заведите GTIN кнопкой «+ GTIN» или «Найти GTIN в карточках».</td></tr>}
            {groups.map((g) => [
              <tr key={`a${g.articleId}`} style={{ background: soft("line", 18) }}>
                <td style={td} colSpan={7}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    {g.photo ? <img src={g.photo} alt="" style={{ width: 32, height: 32, objectFit: "cover", borderRadius: 6 }} /> : null}
                    <b>{g.code}</b> <span style={{ color: C.muted }}>{g.name}</span>
                  </span>
                </td>
              </tr>,
              ...g.rows.map((r) => (
                <tr key={`r${g.articleId}|${r.size}`}>
                  <td style={td}>{r.size || "—"}</td>
                  <td style={td}>
                    {r.gtins.length === 0 ? (
                      <span style={{ color: C.muted }}>нет GTIN {canEdit && (
                        <button style={{ ...btn, padding: "2px 8px" }} disabled={busy}
                          onClick={() => setModal({ kind: "gtin", articleId: r.articleId, size: r.size })}>привязать</button>)}</span>
                    ) : r.gtins.map((x) => (
                      <div key={x.id} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 2, flexWrap: "wrap" }}>
                        <code>{x.gtin}</code>
                        {r.gtins.length > 1 && <span style={{ color: C.muted }}>своб. {nf0.format(x.free)}</span>}
                        {x.issued + x.spoiled > 0 && <span style={{ color: C.muted, fontSize: 12 }}>выдано {nf0.format(x.issued)}{x.spoiled ? `, списано ${x.spoiled}` : ""}</span>}
                        {canEdit && <>
                          <button style={{ ...btn, padding: "2px 8px" }} onClick={() => setModal({ kind: "upload", gtin: x, row: r })}>Загрузить</button>
                          <button style={{ ...btn, padding: "2px 8px" }} disabled={!x.free} onClick={() => setModal({ kind: "issue", gtin: x, row: r })}>Выдать</button>
                        </>}
                        <button style={{ ...btn, padding: "2px 8px" }} onClick={() => setModal({ kind: "history", gtin: x, row: r })}>История</button>
                        {canEdit && <button style={{ ...btn, padding: "2px 8px" }} title="Перепривязать модель/размер или удалить GTIN без кодов"
                          onClick={() => setModal({ kind: "gtinEdit", gtin: x, row: r })}>✎</button>}
                      </div>
                    ))}
                  </td>
                  <td style={{ ...num, fontWeight: 600, color: r.short ? C.neg : C.ink }}
                    title={r.short ? "Свободных кодов меньше, чем в плане производства" : ""}>{nf0.format(r.free)}</td>
                  <td style={num} title={r.ff == null ? "Привяжите карточки WB/Ozon к модели в «Справочнике артикулов»" : ""}>
                    {r.ff == null ? "—" : nf0.format(r.ff)}</td>
                  <td style={num}>{r.ordered ? nf0.format(r.ordered) : ""}</td>
                  <td style={num}>{r.plan ? nf0.format(r.plan) : ""}</td>
                  <td style={td} />
                </tr>
              )),
            ])}
          </tbody>
        </table>
      ) : (
        <IssuesTable cabinetId={cabinetId} issues={issuesShown} canEdit={canEdit} onCodes={(i) => setModal({ kind: "issueCodes", issue: i })} />
      )}

      {modal?.kind === "gtin" && <GtinModal data={data} init={modal} busy={busy} onClose={() => setModal(null)}
        onSave={async (v) => { if (await post("gtin_add", v)) { setModal(null); load(); } }} />}
      {modal?.kind === "gtinEdit" && <GtinEditModal data={data} m={modal} busy={busy} onClose={() => setModal(null)}
        onSave={async (v) => { if (await post("gtin_update", { id: modal.gtin.id, ...v })) { setModal(null); load(); } }}
        onDelete={async () => { if (confirm("Удалить GTIN? Получится, только если по нему нет кодов.") && await post("gtin_delete", { id: modal.gtin.id })) { setModal(null); load(); } }} />}
      {modal?.kind === "candidates" && <CandidatesModal api={api} data={data} busy={busy} onClose={() => { setModal(null); load(); }}
        onAdd={(v) => post("gtin_add", v)} />}
      {modal?.kind === "wbAct" && <WbActModal api={api} onClose={() => setModal(null)} />}
      {modal?.kind === "upload" && <UploadModal api={api} m={modal} onClose={() => { setModal(null); load(); }} />}
      {modal?.kind === "issue" && <IssueModal cabinetId={cabinetId} data={data} m={modal} busy={busy} post={post}
        onClose={() => { setModal(null); load(); }} />}
      {modal?.kind === "history" && <HistoryModal api={api} cabinetId={cabinetId} data={data} m={modal} canEdit={canEdit} onClose={() => setModal(null)} />}
      {modal?.kind === "issueCodes" && <IssueCodesModal issue={modal.issue} isOwner={isOwner} busy={busy} post={post}
        onClose={() => { setModal(null); load(); }} />}
    </div>
  );
}

function ModelSelect({ models, value, onChange }) {
  return (
    <select style={{ ...inp, width: "100%" }} value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">— модель из справочника —</option>
      {models.map((m) => <option key={m.id} value={m.id}>{m.code}{m.name ? ` · ${m.name}` : ""}</option>)}
    </select>
  );
}

function GtinModal({ data, init, busy, onClose, onSave }) {
  const [v, setV] = useState({ article_id: init.articleId ?? null, size: init.size || "", gtin: "" });
  return (
    <Modal title="Новый GTIN" onClose={onClose}>
      <div style={{ display: "grid", gap: 8 }}>
        <ModelSelect models={data.models} value={v.article_id} onChange={(x) => setV({ ...v, article_id: x })} />
        <input style={inp} placeholder="Размер (как в заказах: S, M, 75B…)" value={v.size} onChange={(e) => setV({ ...v, size: e.target.value })} />
        <input style={inp} placeholder="GTIN, 13 или 14 цифр" value={v.gtin} onChange={(e) => setV({ ...v, gtin: e.target.value })} />
        <button style={btnMain} disabled={busy || !v.article_id || !v.size.trim() || !v.gtin.trim()} onClick={() => onSave({ ...v, source: "manual" })}>Сохранить</button>
      </div>
    </Modal>
  );
}

function GtinEditModal({ data, m, busy, onClose, onSave, onDelete }) {
  const [v, setV] = useState({ article_id: m.row.articleId, size: m.row.size });
  const hasCodes = m.gtin.free + m.gtin.issued + m.gtin.spoiled > 0;
  return (
    <Modal title={`GTIN ${m.gtin.gtin}`} onClose={onClose}>
      <div style={{ display: "grid", gap: 8 }}>
        <ModelSelect models={data.models} value={v.article_id} onChange={(x) => setV({ ...v, article_id: x })} />
        <input style={inp} value={v.size} onChange={(e) => setV({ ...v, size: e.target.value })} />
        <div style={{ display: "flex", gap: 8 }}>
          <button style={btnMain} disabled={busy || !v.article_id || !String(v.size).trim()} onClick={() => onSave(v)}>Сохранить</button>
          <div style={{ flex: 1 }} />
          <button style={btn} disabled={busy || hasCodes} title={hasCodes ? "По GTIN есть коды — удалить нельзя" : ""} onClick={onDelete}>Удалить GTIN</button>
        </div>
      </div>
    </Modal>
  );
}

function CandidatesModal({ api, data, busy, onClose, onAdd }) {
  const [list, setList] = useState(null);
  const [pick, setPick] = useState({});
  const [done, setDone] = useState({});
  useEffect(() => {
    fetch(`${api}?candidates=1`, { cache: "no-store" }).then((r) => r.json()).then((j) => {
      setList(j.candidates || []);
      setPick(Object.fromEntries((j.candidates || []).map((c) => [c.gtin, c.suggestedArticleId])));
    }).catch((e) => { console.error("marking candidates", e); setList([]); });
  }, [api]);
  return (
    <Modal title="GTIN из карточек WB/Ozon" onClose={onClose} wide>
      <div style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>Штрихкоды карточек с верной контрольной цифрой (без внутренних ШК WB «20…»), ещё не заведённые. Выберите модель и нажмите «Завести».</div>
      {!list ? "Загрузка…" : list.length === 0 ? "Новых GTIN в карточках нет." : (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr><th style={th}>Карточка</th><th style={th}>Размер</th><th style={th}>GTIN</th><th style={th}>Модель</th><th style={th} /></tr></thead>
          <tbody>{list.map((c) => (
            <tr key={c.gtin}>
              <td style={td}>{c.cardName} <span style={{ color: C.muted }}>{c.source === "wb" ? `WB ${c.nm_id}` : `Ozon ${c.product_id}`}</span></td>
              <td style={td}>{c.size || "—"}</td>
              <td style={td}><code>{c.gtin}</code></td>
              <td style={{ ...td, minWidth: 220 }}><ModelSelect models={data.models} value={pick[c.gtin]} onChange={(x) => setPick({ ...pick, [c.gtin]: x })} /></td>
              <td style={td}>{done[c.gtin] ? "✓" : (
                <button style={btn} disabled={busy || !pick[c.gtin] || !c.size} title={!c.size ? "У карточки нет размера — заведите GTIN руками" : ""}
                  onClick={async () => {
                    const r = await onAdd({ gtin: c.gtin, article_id: pick[c.gtin], size: c.size, source: c.source, nm_id: c.nm_id, product_id: c.product_id });
                    if (r) setDone({ ...done, [c.gtin]: true });
                  }}>Завести</button>)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Modal>
  );
}

function UploadModal({ api, m, onClose }) {
  const [file, setFile] = useState(null);
  const [res, setRes] = useState(null);
  const [sending, setSending] = useState(false);
  async function send() {
    setSending(true);
    try {
      const fd = new FormData();
      fd.append("action", "upload"); fd.append("gtin_id", String(m.gtin.id)); fd.append("file", file);
      const r = await fetch(api, { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setRes(j);
    } catch (e) {
      console.error("marking upload", e);
      alert(`Не загрузилось: ${e.message || e}`);
    } finally { setSending(false); }
  }
  const c = res?.counts;
  return (
    <Modal title={`Загрузить коды · ${m.row.code} · ${m.row.size} · ${m.gtin.gtin}`} onClose={onClose} wide={!!res}>
      {!res ? (
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ color: C.muted, fontSize: 12 }}>Файл TXT или CSV из СУЗ Честного знака: по коду в строке. Коды другого GTIN, повторы и уже загруженные коды не примутся — итог покажем целиком.</div>
          <input type="file" accept=".txt,.csv,text/plain,text/csv" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <button style={btnMain} disabled={!file || sending} onClick={send}>{sending ? "Загружаю…" : "Загрузить"}</button>
        </div>
      ) : (
        <div>
          <div style={{ fontSize: 14, marginBottom: 8 }}>
            Строк в файле: <b>{nf0.format(c.total)}</b> · принято: <b style={{ color: C.pos }}>{nf0.format(c.accepted)}</b>
            {c.dup_in_db > 0 && <> · уже в базе: <b>{nf0.format(c.dup_in_db)}</b></>}
            {c.dup_in_file > 0 && <> · повтор в файле: <b>{nf0.format(c.dup_in_file)}</b></>}
            {c.wrong_gtin > 0 && <> · чужой GTIN: <b style={{ color: C.neg }}>{nf0.format(c.wrong_gtin)}</b></>}
            {c.bad_format > 0 && <> · не разобрано: <b style={{ color: C.neg }}>{nf0.format(c.bad_format)}</b></>}
            {c.no_tail > 0 && <> · без криптохвоста: <b style={{ color: C.neg }}>{nf0.format(c.no_tail)}</b></>}
          </div>
          {res.rejected.length > 0 && (
            <>
              <div style={{ color: C.muted, fontSize: 12, marginBottom: 4 }}>Не принято{res.rejected.length < c.total - c.accepted ? ` (первые ${res.rejected.length})` : ""}:</div>
              <div style={{ maxHeight: 300, overflow: "auto", fontSize: 12, fontFamily: "monospace" }}>
                {res.rejected.map((x, i) => <div key={i}>{REASONS[x.reason] || x.reason}: {String(x.line).replace(/\x1d/g, "␝").slice(0, 60)}</div>)}
              </div>
            </>
          )}
          <button style={{ ...btnMain, marginTop: 10 }} onClick={onClose}>Готово</button>
        </div>
      )}
    </Modal>
  );
}

function IssueModal({ cabinetId, data, m, busy, post, onClose }) {
  const [v, setV] = useState({ qty: "", who: "supplier", recipient_supplier: "", recipient_text: "", note: "" });
  const [issued, setIssued] = useState(null);
  async function go() {
    const body = { gtin_id: m.gtin.id, qty: v.qty, note: v.note,
      ...(v.who === "supplier" ? { recipient_supplier: v.recipient_supplier } : { recipient_text: v.recipient_text }) };
    const r = await post("issue", body);
    if (r?.issueId) setIssued(r.issueId);
  }
  return (
    <Modal title={`Выдать коды · ${m.row.code} · ${m.row.size}`} onClose={onClose}>
      {issued ? (
        <div style={{ display: "grid", gap: 10 }}>
          <div>Выдано <b>{v.qty}</b> кодов (выдача №{issued}). Скачайте файл для печати — его можно скачать снова на вкладке «Выдачи».</div>
          <Downloads cabinetId={cabinetId} issueId={issued} count={Number(v.qty)} />
          <button style={btnMain} onClick={onClose}>Готово</button>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          <div style={{ color: C.muted, fontSize: 12 }}>GTIN {m.gtin.gtin} · свободно {nf0.format(m.gtin.free)}. Выдаются свободные коды; один код уходит только в одну выдачу.</div>
          <input style={inp} type="number" min={1} max={m.gtin.free} placeholder="Сколько кодов" value={v.qty} onChange={(e) => setV({ ...v, qty: e.target.value })} />
          <div style={{ display: "flex", gap: 12, fontSize: 13 }}>
            <label><input type="radio" checked={v.who === "supplier"} onChange={() => setV({ ...v, who: "supplier" })} /> поставщику</label>
            <label><input type="radio" checked={v.who === "text"} onChange={() => setV({ ...v, who: "text" })} /> другое</label>
          </div>
          {v.who === "supplier" ? (
            <select style={inp} value={v.recipient_supplier} onChange={(e) => setV({ ...v, recipient_supplier: e.target.value })}>
              <option value="">— поставщик —</option>
              {data.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          ) : (
            <input style={inp} placeholder="Кому (цех, ФФ, человек)" value={v.recipient_text} onChange={(e) => setV({ ...v, recipient_text: e.target.value })} />
          )}
          <input style={inp} placeholder="Комментарий (необязательно)" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />
          <button style={btnMain} disabled={busy || !v.qty || (v.who === "supplier" ? !v.recipient_supplier : !v.recipient_text.trim())} onClick={go}>Выдать</button>
        </div>
      )}
    </Modal>
  );
}

function HistoryModal({ api, cabinetId, data, m, canEdit, onClose }) {
  const [uploads, setUploads] = useState(null);
  useEffect(() => {
    fetch(`${api}?uploads=${m.gtin.id}`, { cache: "no-store" }).then((r) => r.json()).then((j) => setUploads(j.uploads || []))
      .catch((e) => { console.error("marking uploads", e); setUploads([]); });
  }, [api, m.gtin.id]);
  const issues = data.issues.filter((i) => i.gtin_id === m.gtin.id);
  return (
    <Modal title={`История · ${m.row.code} · ${m.row.size} · ${m.gtin.gtin}`} onClose={onClose} wide>
      <b>Загрузки</b>
      {!uploads ? <div>Загрузка…</div> : uploads.length === 0 ? <div style={{ color: C.muted }}>Не было.</div> : (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, marginBottom: 14 }}>
          <thead><tr><th style={th}>Когда</th><th style={th}>Файл</th><th style={{ ...th, textAlign: "right" }}>Строк</th><th style={{ ...th, textAlign: "right" }}>Принято</th><th style={th}>Отклонено</th></tr></thead>
          <tbody>{uploads.map((u) => (
            <tr key={u.id}><td style={td}>{fmtDt(u.created_at)}</td><td style={td}>{u.file_name}</td>
              <td style={num}>{nf0.format(u.total_lines)}</td><td style={num}>{nf0.format(u.accepted)}</td>
              <td style={td}>{Object.keys(REASONS).filter((k) => u[k] > 0).map((k) => `${REASONS[k]} ${u[k]}`).join(", ")}</td></tr>
          ))}</tbody>
        </table>
      )}
      <b>Выдачи</b>
      <IssuesTable cabinetId={cabinetId} issues={issues} canEdit={canEdit} />
    </Modal>
  );
}

function IssuesTable({ cabinetId, issues, canEdit, onCodes }) {
  if (!issues.length) return <div style={{ color: C.muted, padding: 8 }}>Выдач нет.</div>;
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
      <thead><tr>
        <th style={th}>№</th><th style={th}>Когда</th><th style={th}>Модель · размер</th>
        <th style={{ ...th, textAlign: "right" }}>Выдано</th><th style={{ ...th, textAlign: "right" }}>Сейчас у получателя</th>
        <th style={th}>Кому</th><th style={th}>Кто выдал</th><th style={th}>Возвращено / списано</th><th style={th} />
      </tr></thead>
      <tbody>{issues.map((i) => (
        <tr key={i.id}>
          <td style={td}>{i.id}</td>
          <td style={td}>{fmtDt(i.createdAt)}</td>
          <td style={td}><b>{i.model}</b> · {i.size}<div style={{ color: C.muted, fontSize: 11 }}>{i.gtin}</div></td>
          <td style={num}>{nf0.format(i.qty)}</td>
          <td style={num}>{nf0.format(i.issuedNow)}</td>
          <td style={td}>{i.recipient}{i.note ? <div style={{ color: C.muted, fontSize: 11 }}>{i.note}</div> : null}</td>
          <td style={td}>{i.createdBy || ""}</td>
          <td style={td}>{i.returned ? `возвр. ${i.returned}` : ""}{i.returned && i.spoiled ? " · " : ""}{i.spoiled ? `спис. ${i.spoiled}` : ""}</td>
          <td style={td}>{canEdit && <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
            {i.issuedNow > 0 && <Downloads cabinetId={cabinetId} issueId={i.id} count={i.issuedNow} />}
            {onCodes && <button style={btn} onClick={() => onCodes(i)}>Коды…</button>}
          </span>}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

function IssueCodesModal({ issue, isOwner, busy, post, onClose }) {
  const [codes, setCodes] = useState(null);
  const [sel, setSel] = useState(new Set());
  const [reason, setReason] = useState("");
  const reload = useCallback(async () => {
    const r = await post("issue_codes", { issue_id: issue.id });
    setCodes(r?.codes || []); setSel(new Set());
  }, [issue.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, [reload]);
  const issued = (codes || []).filter((c) => c.status === "issued");
  const toggle = (id) => { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); setSel(s); };
  return (
    <Modal title={`Выдача №${issue.id} · ${issue.model} · ${issue.size} · ${issue.recipient}`} onClose={onClose} wide>
      {!codes ? "Загрузка…" : (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
            <button style={btn} onClick={() => setSel(new Set(issued.map((c) => c.id)))}>Выбрать все выданные ({issued.length})</button>
            <button style={btn} onClick={() => setSel(new Set())}>Снять выбор</button>
            <span style={{ color: C.muted }}>выбрано {sel.size}</span>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
            <input style={{ ...inp, flex: 1, minWidth: 200 }} placeholder="Причина списания (испорчен при печати, порван…)" value={reason} onChange={(e) => setReason(e.target.value)} />
            <button style={btn} disabled={busy || !sel.size || !reason.trim()} onClick={async () => {
              const r = await post("spoil", { code_ids: [...sel], reason });
              if (r) { setReason(""); reload(); }
            }}>Списать выбранные</button>
            {isOwner && <button style={btn} disabled={busy || !sel.size} onClick={async () => {
              if (!confirm(`Вернуть ${sel.size} кодов в свободные?\n\nЭти коды точно НЕ напечатаны? Напечатанный код, выданный повторно, окажется на двух единицах товара.`)) return;
              const r = await post("return_issue", { issue_id: issue.id, code_ids: [...sel] });
              if (r) reload();
            }}>Вернуть в свободные</button>}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 4, fontSize: 12, fontFamily: "monospace" }}>
            {codes.map((c) => (
              <label key={c.id} style={{ opacity: c.status === "issued" ? 1 : 0.5 }}>
                <input type="checkbox" disabled={c.status !== "issued"} checked={sel.has(c.id)} onChange={() => toggle(c.id)} />
                …{c.serialTail}{c.status === "spoiled" ? " ✕" : ""}
              </label>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

// «Акт приёмки товара» WB (xlsx) → CSV кодов для УПД в ЛК ЧЗ. Роут marking/wb-act в БД ничего не пишет.
function WbActModal({ api, onClose }) {
  const [file, setFile] = useState(null);
  const [res, setRes] = useState(null);
  const [perGtin, setPerGtin] = useState(false);
  const [sending, setSending] = useState(false);
  async function send() {
    setSending(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(`${api}/wb-act`, { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setRes(j);
    } catch (e) {
      console.error("marking wb-act", e);
      alert(`Не получилось: ${e.message || e}`);
    } finally { setSending(false); }
  }
  function download() {
    const blob = new Blob([perGtin ? res.csvPerGtin : res.csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = res.fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <Modal title="Акт приёмки WB → CSV для Честного знака" onClose={onClose} wide={!!res}>
      {!res ? (
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ color: C.muted, fontSize: 12 }}>Загрузите «Акт приёмки товара» из ЛК WB (xlsx). Получите CSV с кодами в прежнем формате WB — для УПД в ЛК Честного знака. В базу ничего не пишется.</div>
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <button style={btnMain} disabled={!file || sending} onClick={send}>{sending ? "Читаю акт…" : "Разобрать акт"}</button>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ fontSize: 14 }}>
            Акт {res.actNo ? <b>№ {res.actNo}</b> : "без номера"}{res.actDate && <> от <b>{res.actDate}</b></>} · кодов: <b>{nf0.format(res.count)}</b>
            {res.total != null && <span style={{ color: C.muted }}> (в «Итого» акта {nf0.format(res.total)})</span>}
          </div>
          {res.warnings.length > 0 && (
            <div style={{ background: soft("warn", 15), border: `1px solid ${soft("warn", 50)}`, borderRadius: 8, padding: "8px 10px", fontSize: 13 }}>
              {res.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
            </div>
          )}
          <div style={{ maxHeight: 340, overflow: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead><tr><th style={th}>Артикул продавца</th><th style={th}>Размер</th><th style={th}>GTIN</th><th style={{ ...th, textAlign: "right" }}>Шт</th></tr></thead>
              <tbody>
                {res.groups.map((g) => (
                  <tr key={g.gtin}><td style={td}>{g.article || "—"}</td><td style={td}>{g.size || "—"}</td><td style={{ ...td, fontFamily: "monospace" }}>{g.gtin}</td><td style={num}>{nf0.format(g.count)}</td></tr>
                ))}
                <tr><td style={{ ...td, fontWeight: 600 }} colSpan={3}>Итого · GTIN: {res.groups.length}</td><td style={{ ...num, fontWeight: 600 }}>{nf0.format(res.count)}</td></tr>
              </tbody>
            </table>
          </div>
          <label style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={perGtin} onChange={(e) => setPerGtin(e.target.checked)} />
            строка на каждый GTIN (если ЛК Честного знака не примет одну строку)
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button style={btnMain} onClick={download}>Скачать CSV · {res.fileName}</button>
            <button style={btn} onClick={() => { setRes(null); setFile(null); }}>Другой акт</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
