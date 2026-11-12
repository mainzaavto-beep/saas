"use client";
// /cabinets/[id]/tasks — «Команда → Задачи» (12.11.2026): доски по темам, колонки, карточки с исполнителем,
// сроком, метками; справа — задача с чек-листом и чатом. Замена YouGile внутри панели.
// API: /api/cabinets/[id]/tasks (GET ?board= / ?task=, POST action). Правила — lib/teamTasks.js.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BOARD_COLORS, BOARD_TEMPLATES, dueState } from "@/lib/teamTasks.js";

const LS_BOARD = "tasks.board";
const AVA = ["#5B7BE0", "#D07B62", "#4CC38A", "#9B6BD6", "#D9A44A", "#3BA7B8", "#E5636A"];
const avaColor = (id) => AVA[Math.abs(Number(id) || 0) % AVA.length];
const initials = (n = "") => n.split(/[\s@]+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("").toUpperCase() || "?";
const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "");
const DUE_TXT = { late: (d) => `просрочено · ${ddmm(d)}`, today: () => "сегодня", tomorrow: () => "завтра", later: (d) => `до ${ddmm(d)}`, done: (d) => `✓ ${ddmm(d)}` };

const CSS = `
.tk{display:flex;gap:0;min-height:calc(100vh - 120px);font-size:14px;color:var(--ink)}
.tk-boards{width:210px;flex:none;border-right:1px solid var(--line);padding:12px 8px;display:flex;flex-direction:column;gap:2px}
.tk-cap{font-size:11px;color:var(--faint);text-transform:uppercase;letter-spacing:.06em;padding:4px 10px 6px}
.tk-bd{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:7px;color:var(--muted);cursor:pointer;font-size:13px;border:0;background:none;text-align:left;font-family:inherit}
.tk-bd:hover{background:var(--surfaceAlt)}
.tk-bd.on{background:var(--surfaceAlt);color:var(--ink);font-weight:600}
.tk-bd i{width:10px;height:10px;border-radius:3px;flex:none}
.tk-bd span{margin-left:auto;font-size:11px;color:var(--faint);font-variant-numeric:tabular-nums}
.tk-link{color:var(--accent);background:none;border:0;cursor:pointer;font:inherit;font-size:13px;padding:7px 10px;text-align:left}
.tk-main{flex:1;min-width:0;display:flex;flex-direction:column}
.tk-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 16px;border-bottom:1px solid var(--line)}
.tk-bar h1{font-size:17px;margin:0;display:flex;align-items:center;gap:8px}
.tk-bar h1 i{width:12px;height:12px;border-radius:4px}
.tk-btn{padding:6px 10px;border-radius:7px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font:inherit;font-size:12px;cursor:pointer}
.tk-btn.on{border-color:var(--accent);color:var(--accent)}
.tk-btn.pri{background:var(--accent);border-color:var(--accent);color:#fff}
.tk-btn.danger{color:var(--neg)}
.tk-in{padding:7px 10px;border:1px solid var(--line);border-radius:7px;background:var(--bg);color:var(--ink);font:inherit;font-size:13px}
.tk-wrap{display:flex;flex:1;min-height:0}
.tk-board{flex:1;min-width:0;overflow-x:auto;display:flex;gap:12px;padding:14px 16px;align-items:flex-start}
.tk-col{width:270px;flex:none;background:var(--surfaceAlt);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:8px}
.tk-col.over{outline:2px dashed var(--accent);outline-offset:-2px}
.tk-colh{display:flex;align-items:center;gap:8px;padding:4px 4px 7px;border-bottom:3px solid var(--cc);position:relative}
.tk-colh b{font-size:13px}
.tk-colh span{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.tk-colh button{margin-left:auto;background:none;border:0;color:var(--faint);cursor:pointer;font-size:16px;line-height:1}
.tk-menu{position:absolute;top:100%;right:0;z-index:5;background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:6px;display:flex;flex-direction:column;gap:2px;min-width:200px;box-shadow:0 6px 24px rgba(0,0,0,.25)}
.tk-menu button,.tk-menu label{background:none;border:0;color:var(--ink);font:inherit;font-size:13px;text-align:left;padding:6px 8px;border-radius:6px;cursor:pointer;display:flex;gap:6px;align-items:center}
.tk-menu button:hover{background:var(--surfaceAlt)}
.tk-card{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:9px 10px;display:flex;flex-direction:column;gap:7px;cursor:pointer}
.tk-card:hover{border-color:color-mix(in srgb,var(--accent) 50%,var(--line))}
.tk-card.sel{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.tk-card.done .tk-t{color:var(--muted);text-decoration:line-through}
.tk-card.drag{opacity:.4}
.tk-t{font-size:13px;line-height:1.35;word-break:break-word}
.tk-meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:11px;color:var(--muted)}
.tk-chip{padding:2px 6px;border-radius:5px;background:var(--surfaceAlt);font-variant-numeric:tabular-nums}
.tk-chip.late{background:color-mix(in srgb,var(--neg) 15%,transparent);color:var(--neg)}
.tk-chip.today,.tk-chip.tomorrow{background:color-mix(in srgb,var(--warn) 15%,transparent);color:var(--warn)}
.tk-chip.done{background:color-mix(in srgb,var(--pos) 14%,transparent);color:var(--pos)}
.tk-lbl{padding:1px 6px;border-radius:5px;font-size:11px;border:1px solid var(--line);color:var(--muted)}
.tk-ava{width:22px;height:22px;border-radius:50%;display:inline-grid;place-items:center;font-size:10px;font-weight:700;color:#fff;flex:none}
.tk-meta .tk-ava{margin-left:auto}
.tk-add{font-size:12px;color:var(--muted);padding:7px;border-radius:7px;cursor:pointer;text-align:left;background:none;border:1px dashed var(--line);font:inherit}
.tk-newcol{width:220px;flex:none}
.tk-drawer{width:420px;flex:none;border-left:1px solid var(--line);background:var(--surface);display:flex;flex-direction:column;min-height:0;max-height:calc(100vh - 120px);position:sticky;top:0}
.tk-dh{padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:10px;overflow-y:auto;max-height:55%}
.tk-crumb{font-size:11px;color:var(--muted);display:flex;gap:6px;align-items:center}
.tk-crumb button{margin-left:auto;background:none;border:0;color:var(--muted);cursor:pointer;font-size:15px}
.tk-title{font-size:16px;font-weight:600;border:1px solid transparent;border-radius:7px;padding:4px 6px;margin:0 -6px;background:none;color:var(--ink);font-family:inherit;resize:none;width:calc(100% + 12px)}
.tk-title:hover,.tk-title:focus{border-color:var(--line)}
.tk-props{display:grid;grid-template-columns:100px 1fr;gap:8px 10px;font-size:12px;align-items:center}
.tk-props dt{color:var(--muted)} .tk-props dd{margin:0;min-width:0}
.tk-props select,.tk-props input{width:100%}
.tk-desc{width:100%;min-height:70px;resize:vertical}
.tk-check{display:flex;flex-direction:column;gap:4px;font-size:13px}
.tk-check label{display:flex;gap:8px;align-items:flex-start}
.tk-check label.d span{color:var(--muted);text-decoration:line-through}
.tk-check label button{margin-left:auto;background:none;border:0;color:var(--faint);cursor:pointer}
.tk-msgs{flex:1;overflow-y:auto;padding:12px 16px;display:flex;flex-direction:column;gap:12px;min-height:120px}
.tk-m{display:flex;gap:8px}
.tk-m .who{font-size:12px;font-weight:600}
.tk-m .who span{font-weight:400;color:var(--faint);margin-left:6px;font-size:11px}
.tk-m .x{font-size:13px;line-height:1.45;margin-top:2px;white-space:pre-wrap;word-break:break-word}
.tk-sys{font-size:11px;color:var(--faint);text-align:center}
.tk-compose{border-top:1px solid var(--line);padding:10px 16px;display:flex;gap:8px}
.tk-compose textarea{flex:1;min-width:0;resize:none;height:38px}
.tk-sub{font-size:11px;color:var(--faint);text-transform:uppercase;letter-spacing:.05em}
.tk-err{margin:10px 16px;padding:8px 12px;border-radius:7px;background:color-mix(in srgb,var(--neg) 12%,transparent);color:var(--neg);font-size:13px;display:flex;gap:8px}
.tk-err button{margin-left:auto;background:none;border:0;color:inherit;cursor:pointer}
.tk-modal{position:fixed;inset:0;background:rgba(0,0,0,.45);display:grid;place-items:center;z-index:50;padding:16px}
.tk-dlg{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:18px;width:min(440px,100%);display:flex;flex-direction:column;gap:12px}
.tk-dlg h3{margin:0;font-size:16px}
.tk-dlg label{font-size:12px;color:var(--muted);display:flex;flex-direction:column;gap:5px}
.tk-sw{display:flex;gap:8px;flex-wrap:wrap}
.tk-sw button{width:26px;height:26px;border-radius:7px;cursor:pointer;border:2px solid transparent}
.tk-sw button.on{border-color:var(--ink)}
.tk-tpl{display:flex;flex-direction:column;gap:6px}
.tk-tpl button{border:1px solid var(--line);border-radius:7px;padding:8px 10px;cursor:pointer;font:inherit;font-size:13px;color:var(--ink);background:none;text-align:left}
.tk-tpl button small{display:block;color:var(--muted);margin-top:2px;font-size:11px}
.tk-tpl button.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.tk-row{display:flex;gap:8px;justify-content:flex-end}
.tk-empty{margin:auto;text-align:center;color:var(--muted);display:flex;flex-direction:column;gap:12px;align-items:center;padding:40px 16px}
@media (max-width:900px){.tk{flex-direction:column}.tk-boards{width:auto;flex-direction:row;flex-wrap:wrap;border-right:0;border-bottom:1px solid var(--line)}.tk-cap{display:none}
 .tk-drawer{position:fixed;inset:0 0 0 auto;width:min(420px,100%);max-height:none;z-index:40}}
`;

function Ava({ m }) {
  if (!m) return null;
  return <span className="tk-ava" style={{ background: avaColor(m.id) }} title={m.name}>{initials(m.name)}</span>;
}

async function api(cabinetId, body) {
  const r = await fetch(`/api/cabinets/${cabinetId}/tasks`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error || `Ошибка ${r.status}`);
  return d;
}

// ── Диалог доски: создание и правка ───────────────────────────────────────
function BoardDialog({ initial, onClose, onSave }) {
  const [name, setName] = useState(initial?.name || "");
  const [color, setColor] = useState(initial?.color || BOARD_COLORS[0]);
  const [tpl, setTpl] = useState("basic");
  const [busy, setBusy] = useState(false);
  const edit = !!initial;
  return (
    <div className="tk-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="tk-dlg" onSubmit={async (e) => {
        e.preventDefault(); if (!name.trim() || busy) return;
        setBusy(true); try { await onSave({ name, color, template: tpl }); } finally { setBusy(false); }
      }}>
        <h3>{edit ? "Доска" : "Новая доска"}</h3>
        <label>Название<input id="tk-bname" className="tk-in" autoFocus value={name} maxLength={80}
          placeholder="Например: Закупки, Контент, Реклама" onChange={(e) => setName(e.target.value)} /></label>
        <label>Цвет<div className="tk-sw">{BOARD_COLORS.map((c) => (
          <button type="button" key={c} className={c === color ? "on" : ""} style={{ background: c }}
            aria-label={c} onClick={() => setColor(c)} />))}</div></label>
        {!edit && (
          <label>Колонки<div className="tk-tpl">{Object.entries(BOARD_TEMPLATES).map(([k, t]) => (
            <button type="button" key={k} className={k === tpl ? "on" : ""} onClick={() => setTpl(k)}>
              {t.name}<small>{t.hint}</small></button>))}</div></label>
        )}
        <div className="tk-row">
          <button type="button" className="tk-btn" onClick={onClose}>Отмена</button>
          <button className="tk-btn pri" disabled={busy || !name.trim()}>{edit ? "Сохранить" : "Создать доску"}</button>
        </div>
      </form>
    </div>
  );
}

// ── Колонка ───────────────────────────────────────────────────────────────
function Column({ col, idx, total, tasks, members, today, selId, canEdit, dragId, setDragId, onOpen, onMove, onCreate, act }) {
  const [over, setOver] = useState(false);
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const byId = useMemo(() => Object.fromEntries(members.map((m) => [m.id, m])), [members]);

  const dropOn = (beforeId) => (e) => {
    e.preventDefault(); e.stopPropagation(); setOver(false);
    if (dragId != null && dragId !== beforeId) onMove(dragId, col.id, beforeId);
    setDragId(null);
  };
  return (
    <section className={"tk-col" + (over ? " over" : "")} style={{ "--cc": col.color }}
      onDragOver={(e) => { if (canEdit && dragId != null) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
      onDrop={dropOn(null)}>
      <div className="tk-colh">
        <b>{col.name}</b><span>{tasks.length}</span>
        {canEdit && <button type="button" title="Настроить колонку" onClick={() => setMenu((v) => !v)}>⋯</button>}
        {menu && (
          <ColumnMenu col={col} idx={idx} total={total} onClose={() => setMenu(false)} act={act} />
        )}
      </div>
      {tasks.map((t) => {
        const st = dueState(t.dueDate, today, col.isDone);
        return (
          <article key={t.id} className={"tk-card" + (t.id === selId ? " sel" : "") + (col.isDone ? " done" : "") + (t.id === dragId ? " drag" : "")}
            draggable={canEdit} onDragStart={() => setDragId(t.id)} onDragEnd={() => { setDragId(null); setOver(false); }}
            onDragOver={(e) => { if (canEdit && dragId != null) e.preventDefault(); }} onDrop={dropOn(t.id)}
            onClick={() => onOpen(t.id)}>
            <div className="tk-t">{t.title}</div>
            {t.labels.length > 0 && <div className="tk-meta">{t.labels.map((l) => <span key={l} className="tk-lbl">{l}</span>)}</div>}
            <div className="tk-meta">
              {st !== "none" && <span className={"tk-chip " + st}>{DUE_TXT[st](t.dueDate)}</span>}
              {t.checkTotal > 0 && <span className="tk-chip">☑ {t.checkDone}/{t.checkTotal}</span>}
              {t.msgCount > 0 && <span>💬 {t.msgCount}</span>}
              {t.hasDescription && <span title="Есть описание">≡</span>}
              <Ava m={byId[t.assigneeId]} />
            </div>
          </article>
        );
      })}
      {canEdit && (adding ? (
        <form onSubmit={async (e) => {
          e.preventDefault(); if (!title.trim()) return;
          const ok = await onCreate(col.id, title); if (ok) setTitle("");
        }}>
          <textarea id={`tk-new-${col.id}`} className="tk-in" style={{ width: "100%", resize: "none" }} rows={2} autoFocus
            value={title} maxLength={300} placeholder="Название задачи, Enter — создать"
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form.requestSubmit(); }
              if (e.key === "Escape") { setAdding(false); setTitle(""); }
            }}
            onBlur={() => { if (!title.trim()) setAdding(false); }} />
        </form>
      ) : <button type="button" className="tk-add" onClick={() => setAdding(true)}>+ Задача</button>)}
    </section>
  );
}

function ColumnMenu({ col, idx, total, onClose, act }) {
  const [name, setName] = useState(col.name);
  const save = (patch) => act({ action: "column_update", id: col.id, name, color: col.color, is_done: col.isDone, ...patch });
  return (
    <div className="tk-menu" onMouseLeave={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) { save({}); onClose(); } }} style={{ padding: "2px 4px 6px" }}>
        <input id={`tk-colname-${col.id}`} className="tk-in" style={{ width: "100%" }} value={name} maxLength={80}
          onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== col.name && save({})} />
      </form>
      <div className="tk-sw" style={{ padding: "0 4px 6px" }}>{BOARD_COLORS.map((c) => (
        <button type="button" key={c} className={c === col.color ? "on" : ""} style={{ background: c, width: 20, height: 20 }}
          aria-label={c} onClick={() => save({ color: c })} />))}</div>
      <label><input id={`tk-coldone-${col.id}`} type="checkbox" checked={col.isDone}
        onChange={(e) => save({ is_done: e.target.checked })} /> Колонка «готово» (срок не горит)</label>
      {idx > 0 && <button type="button" onClick={() => { act({ action: "column_move", id: col.id, dir: -1 }); onClose(); }}>← Левее</button>}
      {idx < total - 1 && <button type="button" onClick={() => { act({ action: "column_move", id: col.id, dir: 1 }); onClose(); }}>Правее →</button>}
      <button type="button" style={{ color: "var(--neg)" }} onClick={() => { act({ action: "column_delete", id: col.id }); onClose(); }}>Удалить колонку</button>
    </div>
  );
}

// ── Панель задачи ─────────────────────────────────────────────────────────
function TaskDrawer({ cabinetId, taskId, columns, members, me, today, canEdit, onClose, onChanged, setError }) {
  const [d, setD] = useState(null);
  const [msg, setMsg] = useState("");
  const [check, setCheck] = useState("");
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [labels, setLabels] = useState("");
  const msgsRef = useRef(null);
  const loadedRef = useRef(false);
  const byId = useMemo(() => Object.fromEntries(members.map((m) => [m.id, m])), [members]);

  const load = useCallback(async (silent) => {
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/tasks?task=${taskId}`);
      const x = await r.json();
      if (x.error) throw new Error(x.error);
      // Поля ввода заполняем только при первой загрузке: фоновое обновление не затирает то, что человек печатает.
      if (!loadedRef.current) {
        loadedRef.current = true;
        setTitle(x.task.title); setDesc(x.task.description || ""); setLabels(x.task.labels.join(", "));
      }
      setD(x);
    } catch (e) { if (!silent) setError(String(e.message || e)); }
  }, [cabinetId, taskId, setError]);

  useEffect(() => { loadedRef.current = false; setD(null); load(false); }, [load]);
  useEffect(() => { const t = setInterval(() => load(true), 15000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (msgsRef.current) msgsRef.current.scrollTop = msgsRef.current.scrollHeight; }, [d?.messages?.length]);

  const run = async (body) => {
    try { await api(cabinetId, body); await load(true); onChanged(); return true; }
    catch (e) { setError(e.message); return false; }
  };
  const patch = (p) => run({ action: "task_update", id: taskId, ...p });

  if (!d) return <aside className="tk-drawer"><div className="tk-dh"><div className="tk-crumb">Загрузка…<button type="button" onClick={onClose}>✕</button></div></div></aside>;
  const t = d.task;
  const st = dueState(t.dueDate, today, t.isDone);
  const done = d.checklist.filter((k) => k.done).length;

  return (
    <aside className="tk-drawer">
      <div className="tk-dh">
        <div className="tk-crumb">{t.boardName} › {t.columnName} · #{t.id}
          <button type="button" title="Закрыть" onClick={onClose}>✕</button></div>
        <textarea id="tk-title" className="tk-title" rows={2} value={title} readOnly={!canEdit} maxLength={300}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
          onBlur={() => { if (title.trim() && title !== t.title) patch({ title }); else setTitle(t.title); }} />
        <dl className="tk-props">
          <dt>Колонка</dt>
          <dd><select id="tk-col" className="tk-in" disabled={!canEdit} value={t.columnId}
            onChange={(e) => run({ action: "task_move", id: t.id, column_id: Number(e.target.value) })}>
            {columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></dd>
          <dt>Исполнитель</dt>
          <dd><select id="tk-who" className="tk-in" disabled={!canEdit} value={t.assigneeId ?? ""}
            onChange={(e) => patch({ assignee_id: e.target.value === "" ? null : Number(e.target.value) })}>
            <option value="">— не назначен —</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === me ? " (я)" : ""}</option>)}</select></dd>
          <dt>Срок</dt>
          <dd style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input id="tk-due" type="date" className="tk-in" disabled={!canEdit} value={t.dueDate || ""}
              onChange={(e) => patch({ due_date: e.target.value || null })} />
            {st !== "none" && <span className={"tk-chip " + st} style={{ whiteSpace: "nowrap", fontSize: 11 }}>{DUE_TXT[st](t.dueDate)}</span>}
          </dd>
          <dt>Метки</dt>
          <dd><input id="tk-labels" className="tk-in" disabled={!canEdit} value={labels} placeholder="WB, Закупка"
            onChange={(e) => setLabels(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            onBlur={() => {
              const next = labels.split(",").map((x) => x.trim()).filter(Boolean);
              if (next.join("|") !== t.labels.join("|")) patch({ labels: next });
            }} /></dd>
          <dt>Поставил</dt><dd>{byId[t.createdBy]?.name || "—"}, {t.createdAt}</dd>
        </dl>
        <div className="tk-sub">Описание</div>
        <textarea id="tk-desc" className="tk-in tk-desc" readOnly={!canEdit} value={desc} maxLength={10000}
          placeholder={canEdit ? "Что нужно сделать, ссылки, детали" : ""}
          onChange={(e) => setDesc(e.target.value)}
          onBlur={() => { if (desc !== (t.description || "")) patch({ description: desc }); }} />
        <div className="tk-sub">Чек-лист {d.checklist.length > 0 && `· ${done}/${d.checklist.length}`}</div>
        <div className="tk-check">
          {d.checklist.map((k) => (
            <label key={k.id} className={k.done ? "d" : ""}>
              <input id={`tk-ck-${k.id}`} type="checkbox" checked={k.done} disabled={!canEdit}
                onChange={(e) => run({ action: "check_toggle", id: k.id, done: e.target.checked })} />
              <span>{k.text}</span>
              {canEdit && <button type="button" title="Удалить пункт" onClick={(e) => { e.preventDefault(); run({ action: "check_delete", id: k.id }); }}>✕</button>}
            </label>
          ))}
          {canEdit && (
            <form onSubmit={async (e) => { e.preventDefault(); if (check.trim() && await run({ action: "check_add", task_id: t.id, text: check })) setCheck(""); }}>
              <input id="tk-check-new" className="tk-in" style={{ width: "100%" }} value={check} maxLength={300}
                placeholder="+ пункт, Enter — добавить" onChange={(e) => setCheck(e.target.value)} />
            </form>
          )}
        </div>
        {canEdit && <DeleteTask onDelete={async () => { if (await run({ action: "task_delete", id: t.id })) onClose(); }} />}
      </div>
      <div className="tk-msgs" ref={msgsRef}>
        {d.messages.length === 0 && <div className="tk-sys">Сообщений пока нет.{canEdit ? " Напишите первым." : ""}</div>}
        {d.messages.map((m) => m.kind === "sys" ? (
          <div key={m.id} className="tk-sys">{byId[m.userId]?.name || "Кто-то"} · {m.body} · {m.at}</div>
        ) : (
          <div key={m.id} className="tk-m">
            <Ava m={byId[m.userId] || { id: m.userId, name: "?" }} />
            <div style={{ minWidth: 0 }}>
              <div className="who">{byId[m.userId]?.name || "Бывший сотрудник"}<span>{m.at}</span></div>
              <div className="x">{m.body}</div>
            </div>
          </div>
        ))}
      </div>
      {canEdit && (
        <form className="tk-compose" onSubmit={async (e) => {
          e.preventDefault(); if (!msg.trim()) return;
          if (await run({ action: "message_add", task_id: t.id, body: msg })) setMsg("");
        }}>
          <textarea id="tk-msg" className="tk-in" value={msg} maxLength={5000} placeholder="Сообщение в задачу… (Enter — отправить, Shift+Enter — перенос)"
            onChange={(e) => setMsg(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form.requestSubmit(); } }} />
          <button className="tk-btn pri" disabled={!msg.trim()}>Отправить</button>
        </form>
      )}
    </aside>
  );
}

function DeleteTask({ onDelete }) {
  const [ask, setAsk] = useState(false);
  return ask ? (
    <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12 }}>
      Удалить задачу вместе с чатом?
      <button type="button" className="tk-btn danger" onClick={onDelete}>Удалить</button>
      <button type="button" className="tk-btn" onClick={() => setAsk(false)}>Нет</button>
    </div>
  ) : <button type="button" className="tk-btn danger" style={{ alignSelf: "flex-start" }} onClick={() => setAsk(true)}>Удалить задачу</button>;
}

// ── Страница ──────────────────────────────────────────────────────────────
export default function TasksPage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [boardId, setBoardId] = useState(null);
  const [selId, setSelId] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState("");
  const [mine, setMine] = useState(false);
  const [dialog, setDialog] = useState(null); // "new" | "edit"
  const [askArchive, setAskArchive] = useState(false);
  const [dragId, setDragId] = useState(null);
  const [newCol, setNewCol] = useState("");

  useEffect(() => {
    try { const b = Number(window.localStorage.getItem(LS_BOARD)); if (b) setBoardId(b); } catch (e) { console.error(e); }
  }, []);

  const load = useCallback(async (bid) => {
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/tasks${bid ? `?board=${bid}` : ""}`);
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      setData(d);
      if (d.board && d.board.id !== bid) setBoardId(d.board.id);
    } catch (e) { setError(String(e.message || e)); }
  }, [cabinetId]);

  useEffect(() => { load(boardId); }, [load, boardId]);
  useEffect(() => {
    if (!boardId) return;
    try { window.localStorage.setItem(LS_BOARD, String(boardId)); } catch (e) { console.error(e); }
  }, [boardId]);
  // Доска обновляется сама раз в 30 с — видно, что поменяли коллеги.
  useEffect(() => { const t = setInterval(() => { if (dragId == null) load(boardId); }, 30000); return () => clearInterval(t); }, [load, boardId, dragId]);

  const act = useCallback(async (body) => {
    try { const r = await api(cabinetId, body); await load(boardId); return r; }
    catch (e) { setError(e.message); return null; }
  }, [cabinetId, load, boardId]);

  const canEdit = data && data.role !== "viewer";
  const columns = data?.columns || [];
  const tasks = useMemo(() => {
    let list = data?.tasks || [];
    const s = q.trim().toLowerCase();
    if (s) list = list.filter((t) => t.title.toLowerCase().includes(s) || t.labels.some((l) => l.toLowerCase().includes(s)));
    if (mine) list = list.filter((t) => t.assigneeId === data.me);
    return list;
  }, [data, q, mine]);

  // Перенос карточки: сразу на экране, потом на сервер.
  const onMove = useCallback(async (id, columnId, beforeId) => {
    setData((d) => {
      if (!d) return d;
      const t = d.tasks.find((x) => x.id === id); if (!t) return d;
      const rest = d.tasks.filter((x) => x.id !== id);
      const moved = { ...t, columnId };
      const i = beforeId == null ? -1 : rest.findIndex((x) => x.id === beforeId);
      if (i < 0) rest.push(moved); else rest.splice(i, 0, moved);
      return { ...d, tasks: rest };
    });
    await act({ action: "task_move", id, column_id: columnId, before_id: beforeId });
  }, [act]);

  const onCreate = useCallback(async (columnId, title) => {
    const r = await act({ action: "task_create", board_id: data.board.id, column_id: columnId, title });
    return !!r;
  }, [act, data]);

  if (!data) return (
    <div style={{ padding: 24, color: "var(--muted)" }}><style>{CSS}</style>
      {error ? <div className="tk-err">{error}</div> : "Загрузка…"}</div>
  );
  const board = data.board;

  return (
    <div className="tk">
      <style>{CSS}</style>
      <nav className="tk-boards">
        <div className="tk-cap">Доски</div>
        {data.boards.map((b) => (
          <button type="button" key={b.id} className={"tk-bd" + (board?.id === b.id ? " on" : "")}
            onClick={() => { setBoardId(b.id); setSelId(null); }}>
            <i style={{ background: b.color }} />{b.name}<span>{b.openCount || ""}</span>
          </button>
        ))}
        {canEdit && <button type="button" className="tk-link" onClick={() => setDialog("new")}>+ Новая доска</button>}
      </nav>

      <div className="tk-main">
        {error && <div className="tk-err">{error}<button type="button" onClick={() => setError(null)}>✕</button></div>}
        {!board ? (
          <div className="tk-empty">
            <div style={{ fontSize: 16, color: "var(--ink)" }}>Досок пока нет</div>
            <div>Заведите доску под тему: закупки, контент, реклама — у каждой свои колонки.</div>
            {canEdit && <button type="button" className="tk-btn pri" onClick={() => setDialog("new")}>Создать первую доску</button>}
          </div>
        ) : (<>
          <div className="tk-bar">
            <h1><i style={{ background: board.color }} />{board.name}</h1>
            {canEdit && <button type="button" className="tk-btn" onClick={() => setDialog("edit")}>Изменить</button>}
            {canEdit && (askArchive ? (
              <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
                Убрать доску в архив? Задачи сохранятся.
                <button type="button" className="tk-btn danger" onClick={async () => {
                  setAskArchive(false); if (await act({ action: "board_archive", id: board.id })) { setBoardId(null); setSelId(null); }
                }}>В архив</button>
                <button type="button" className="tk-btn" onClick={() => setAskArchive(false)}>Нет</button>
              </span>
            ) : <button type="button" className="tk-btn" onClick={() => setAskArchive(true)}>В архив</button>)}
            <button type="button" className={"tk-btn" + (mine ? " on" : "")} onClick={() => setMine((v) => !v)}>Мои задачи</button>
            <input id="tk-search" className="tk-in" style={{ marginLeft: "auto", width: 200 }} value={q}
              placeholder="Поиск по задачам" onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="tk-wrap">
            <div className="tk-board">
              {columns.map((c, i) => (
                <Column key={c.id} col={c} idx={i} total={columns.length} members={data.members} today={data.today}
                  tasks={tasks.filter((t) => t.columnId === c.id)} selId={selId} canEdit={canEdit}
                  dragId={dragId} setDragId={setDragId} onOpen={setSelId} onMove={onMove} onCreate={onCreate} act={act} />
              ))}
              {canEdit && (
                <form className="tk-newcol" onSubmit={async (e) => {
                  e.preventDefault(); if (!newCol.trim()) return;
                  if (await act({ action: "column_create", board_id: board.id, name: newCol })) setNewCol("");
                }}>
                  <input id="tk-newcol" className="tk-in" style={{ width: "100%" }} value={newCol} maxLength={80}
                    placeholder="+ Колонка, Enter — добавить" onChange={(e) => setNewCol(e.target.value)} />
                </form>
              )}
            </div>
            {selId && (
              <TaskDrawer key={selId} cabinetId={cabinetId} taskId={selId} columns={columns} members={data.members}
                me={data.me} today={data.today} canEdit={canEdit} onClose={() => setSelId(null)}
                onChanged={() => load(boardId)} setError={setError} />
            )}
          </div>
        </>)}
      </div>

      {dialog && (
        <BoardDialog initial={dialog === "edit" ? board : null} onClose={() => setDialog(null)}
          onSave={async (v) => {
            if (dialog === "edit") { if (await act({ action: "board_update", id: board.id, name: v.name, color: v.color })) setDialog(null); return; }
            const r = await act({ action: "board_create", ...v });
            if (r?.id) { setDialog(null); setBoardId(r.id); setSelId(null); }
          }} />
      )}
    </div>
  );
}
