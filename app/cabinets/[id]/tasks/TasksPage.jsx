"use client";
// /cabinets/[id]/tasks — «Команда → Задачи» (12.11.2026, вид переделан 13.11.2026): доски по темам, колонки,
// карточки с метками, сроком и исполнителем; задача открывается панелью справа — свойства, чек-лист и чат.
// 14.11.2026 — второй проход вида: шапка доски в цвет доски с долей готового, колонки во всю высоту с цветной
// плашкой названия, карточки с цветной полосой и номером.
// Замена YouGile внутри панели. API: /api/cabinets/[id]/tasks (GET ?board= / ?task=, POST action).
// Правила — lib/teamTasks.js. Цвета — только токены темы (globals.css) и color-mix, без новых библиотек.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BOARD_COLORS, BOARD_TEMPLATES, LIMITS, dueState } from "@/lib/teamTasks.js";

const LS_BOARD = "tasks.board";
const AVA = ["#5B7BE0", "#D07B62", "#4CC38A", "#9B6BD6", "#D9A44A", "#3BA7B8", "#E5636A"];
const avaColor = (id) => AVA[Math.abs(Number(id) || 0) % AVA.length];
// Знак доски: первые буквы двух слов («Закупки Китай» → ЗК) либо две буквы одного («Реклама» → Ре).
const emb = (n = "") => {
  const w = n.trim().split(/[\s\-_/.,]+/).filter((x) => /[\p{L}\p{N}]/u.test(x));
  const big = w.filter((x) => x.length > 2);
  const two = big.length >= 2 ? big : w;
  if (two.length >= 2) return (two[0][0] + two[1][0]).toUpperCase();
  return w[0] ? w[0][0].toUpperCase() + (w[0][1] || "").toLowerCase() : "?";
};
const initials = (n = "") => n.split(/[\s@]+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("").toUpperCase() || "?";
const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "");
const DUE_TXT = { late: (d) => `просрочено ${ddmm(d)}`, today: () => "сегодня", tomorrow: () => "завтра", later: (d) => `до ${ddmm(d)}`, done: (d) => ddmm(d) };
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};
// Цвет метки — по её тексту: одна и та же метка одного цвета на всех досках.
const labelColor = (s) => {
  let h = 0;
  for (const ch of s.toLowerCase()) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return BOARD_COLORS[h % 7]; // без серого — он «выключенный»
};
// Заголовок дня в чате: at = 'ДД.ММ ЧЧ:ММ', today = 'ГГГГ-ММ-ДД' (МСК).
const dayLabel = (dm, today) => {
  if (dm === ddmm(today)) return "Сегодня";
  const y = new Date(Date.parse(today + "T00:00:00Z") - 864e5).toISOString().slice(0, 10);
  if (dm === ddmm(y)) return "Вчера";
  return `${Number(dm.slice(0, 2))} ${MONTHS[Number(dm.slice(3, 5)) - 1] || ""}`;
};
const grow = (el, max) => { if (!el) return; el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight + 2, max) + "px"; };
const hold = (e) => e.preventDefault(); // кнопка не забирает фокус у поля ввода

const ICONS = {
  cal: <><rect x="3" y="4.5" width="14" height="12.5" rx="2.5" /><path d="M3 8.5h14M7 2.5v3.5M13 2.5v3.5" /></>,
  check: <path d="M4.5 10.5l3.5 3.5 7.5-8" />,
  list: <path d="M3 5.5l1.5 1.5L7 4M3 13l1.5 1.5L7 11.5M10.5 6h6.5M10.5 13.5h6.5" />,
  chat: <path d="M4 4h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 14H9.5l-4 3v-3H4a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 4z" />,
  text: <path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h8" />,
  x: <path d="M5 5l10 10M15 5L5 15" />,
  dots: <><circle cx="4.5" cy="10" r="1.3" fill="currentColor" stroke="none" /><circle cx="10" cy="10" r="1.3" fill="currentColor" stroke="none" /><circle cx="15.5" cy="10" r="1.3" fill="currentColor" stroke="none" /></>,
  plus: <path d="M10 4.5v11M4.5 10h11" />,
  search: <><circle cx="9" cy="9" r="5.5" /><path d="M13.2 13.2L17 17" /></>,
  user: <><circle cx="10" cy="7" r="3.2" /><path d="M3.8 17c.6-3.2 3-5 6.2-5s5.6 1.8 6.2 5" /></>,
  tag: <><path d="M3 10.4V4.5A1.5 1.5 0 0 1 4.5 3h5.9a1.5 1.5 0 0 1 1.06.44l5.1 5.1a1.5 1.5 0 0 1 0 2.12l-5.9 5.9a1.5 1.5 0 0 1-2.12 0l-5.1-5.1A1.5 1.5 0 0 1 3 10.4z" /><circle cx="7" cy="7" r="1.1" fill="currentColor" stroke="none" /></>,
  cols: <><rect x="3" y="3.5" width="5.5" height="13" rx="1.5" /><rect x="11.5" y="3.5" width="5.5" height="8.5" rx="1.5" /></>,
  send: <path d="M17 3L9.2 10.8M17 3l-4.8 14-3-6.2L3 7.8z" />,
  edit: <path d="M4 16l.8-3.6 8.8-8.8a1.4 1.4 0 0 1 2 0l.8.8a1.4 1.4 0 0 1 0 2l-8.8 8.8zM12 5.2l2.8 2.8" />,
  archive: <><rect x="2.5" y="3.5" width="15" height="4" rx="1" /><path d="M4 7.5V15a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 15V7.5M8 11h4" /></>,
  trash: <path d="M3.5 5.5h13M8 5.5v-2h4v2M5.5 5.5l.7 10a1.5 1.5 0 0 0 1.5 1.4h4.6a1.5 1.5 0 0 0 1.5-1.4l.7-10M8.5 9v5M11.5 9v5" />,
  left: <path d="M12.5 4.5L7 10l5.5 5.5" />,
  right: <path d="M7.5 4.5L13 10l-5.5 5.5" />,
};
export function Ic({ n, s = 16 }) {
  return (
    <svg width={s} height={s} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "none" }}>{ICONS[n]}</svg>
  );
}

export const CSS = `
.tk{--bc:var(--accent);display:flex;gap:16px;height:calc(100vh - var(--tk-top,150px) - 24px);min-height:460px;font-size:14px;color:var(--ink)}
.tk *{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--ink) 18%,transparent) transparent}
.tk button,.tk input,.tk textarea,.tk select{font-family:inherit}
.tk button:focus-visible,.tk input:focus-visible,.tk textarea:focus-visible,.tk [tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* доски */
.tk-rail{width:220px;flex:none;display:flex;flex-direction:column;gap:3px;overflow-y:auto;padding:12px 10px;background:var(--surface);border:1px solid var(--line);border-radius:18px}
.tk-cap{font-size:12px;font-weight:600;color:var(--faint);padding:2px 8px 8px}
.tk-bd{display:flex;align-items:center;gap:10px;padding:7px 8px;border-radius:11px;border:0;background:none;color:var(--muted);cursor:pointer;font-size:13.5px;text-align:left;transition:background .12s,color .12s}
.tk-bd:hover{background:color-mix(in srgb,var(--ink) 6%,transparent);color:var(--ink)}
.tk-bd.on{background:color-mix(in srgb,var(--bc) 20%,transparent);box-shadow:inset 3px 0 0 var(--bc);color:var(--ink);font-weight:650}
.tk-bd .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tk-bd .n{font-size:11.5px;font-weight:650;min-width:22px;text-align:center;padding:1px 6px;border-radius:999px;background:color-mix(in srgb,var(--ink) 8%,transparent);color:var(--muted)}
.tk-bd.on .n{background:color-mix(in srgb,var(--bc) 72%,#000);color:#fff}
.tk-emb{width:28px;height:28px;border-radius:9px;flex:none;display:grid;place-items:center;font-size:11px;font-weight:700;letter-spacing:.2px;color:#fff;background:linear-gradient(140deg,color-mix(in srgb,var(--bc) 90%,#000),color-mix(in srgb,var(--bc) 62%,#000))}
.tk-emb.lg{width:46px;height:46px;border-radius:13px;font-size:17px}
.tk-emb.sm{width:20px;height:20px;border-radius:6px;font-size:8.5px;letter-spacing:0}
.tk-bd.new{color:var(--muted);margin-top:6px}
.tk-bd.new .tk-emb{background:none;border:1.5px dashed color-mix(in srgb,var(--ink) 28%,transparent);color:var(--muted)}

/* шапка доски */
.tk-main{flex:1;min-width:0;display:flex;flex-direction:column;border-radius:18px;overflow:hidden;border:1px solid color-mix(in srgb,var(--bc) 34%,var(--line));background:color-mix(in srgb,var(--bc) 20%,var(--bg))}
.tk-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:16px 18px;color:#fff;background:radial-gradient(560px 190px at 8% -30%,rgba(255,255,255,.2),transparent 70%),linear-gradient(115deg,color-mix(in srgb,var(--bc) 74%,#000),color-mix(in srgb,var(--bc) 50%,#000))}
.tk-head h1{font-size:24px;font-weight:800;margin:0;line-height:1.1;letter-spacing:-.01em}
.tk-head .tk-emb{background:rgba(255,255,255,.18);box-shadow:inset 0 0 0 1px rgba(255,255,255,.34)}
.tk-prog{display:flex;align-items:center;gap:9px;margin-top:7px;font-size:12.5px;color:rgba(255,255,255,.88)}
.tk-pbar{width:132px;height:6px;flex:none;border-radius:3px;background:rgba(255,255,255,.26);overflow:hidden}
.tk-pbar i{display:block;height:100%;border-radius:3px;background:#fff;transition:width .3s}
.tk-head button:focus-visible,.tk-head input:focus-visible{outline-color:#fff}
.tk-head>.tk-popw>.tk-ib{color:#fff}
.tk-head>.tk-popw>.tk-ib:hover,.tk-head>.tk-popw>.tk-ib.on{background:rgba(255,255,255,.2);color:#fff}
.tk-sp{flex:1}
.tk-stat{display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:999px;border:1px solid transparent;background:rgba(255,255,255,.16);color:#fff;font-size:12.5px;white-space:nowrap;cursor:pointer;transition:background .12s}
.tk-stat b{font-weight:800}
.tk-stat::before{content:"";width:7px;height:7px;border-radius:50%;flex:none;background:currentColor}
.tk-stat.late::before{background:#FF9DA1} .tk-stat.today::before{background:#FFD27A}
.tk-stat:hover{background:rgba(255,255,255,.27)}
.tk-stat.on,.tk-stat.on:hover{background:#fff;color:color-mix(in srgb,var(--bc) 42%,#000)}
.tk-stat.late.on::before{background:#D8404A} .tk-stat.today.on::before{background:#C98A12}
.tk-stat.reset{background:none;border:1px dashed rgba(255,255,255,.55)} .tk-stat.reset::before{display:none}
.tk .tk-task:focus-visible{outline:none}
.tk-people{display:flex;align-items:center;gap:6px}
.tk-people .tk-ava{box-shadow:0 0 0 2px rgba(255,255,255,.5)}
.tk-people button{border:0;background:none;padding:0;border-radius:50%;cursor:pointer;transition:transform .12s}
.tk-people button:hover{transform:translateY(-2px);z-index:1}
.tk-people button.on .tk-ava{box-shadow:0 0 0 3px #fff}
.tk-people.pick button:not(.on){opacity:.45}
.tk-search{display:flex;align-items:center;gap:7px;padding:0 11px;height:36px;flex:0 1 220px;min-width:130px;border:1px solid transparent;border-radius:10px;background:rgba(255,255,255,.16);color:rgba(255,255,255,.82)}
.tk-search:focus-within{background:rgba(255,255,255,.25);border-color:rgba(255,255,255,.6);color:#fff}
.tk-search input{flex:1;min-width:0;border:0;background:none;color:#fff;font-size:13px;outline:none!important}
.tk-search input::placeholder{color:rgba(255,255,255,.72)}

/* общие элементы */
.tk-btn{padding:7px 13px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-size:13px;cursor:pointer}
.tk-btn:hover{border-color:color-mix(in srgb,var(--ink) 30%,var(--line))}
.tk-btn.pri{background:var(--accent);border-color:var(--accent);color:var(--accentInk);font-weight:600}
.tk-btn.pri:hover{filter:brightness(1.07)}
.tk-btn.ghost{border-color:transparent;background:none;color:var(--muted)}
.tk-btn.danger{color:var(--neg);border-color:color-mix(in srgb,var(--neg) 40%,var(--line))}
.tk-btn:disabled{opacity:.5;cursor:default}
.tk-ib{width:30px;height:30px;flex:none;display:grid;place-items:center;border-radius:8px;border:0;background:none;color:var(--muted);cursor:pointer}
.tk-ib:hover,.tk-ib.on{background:color-mix(in srgb,var(--ink) 9%,transparent);color:var(--ink)}
.tk-ib.sm{width:24px;height:24px;border-radius:6px}
.tk-in{padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);font-size:13px}
.tk-in:focus{border-color:var(--accent);outline:none!important}
.tk-ava{width:24px;height:24px;border-radius:50%;display:inline-grid;place-items:center;font-size:10px;font-weight:700;color:#fff;flex:none;background:color-mix(in srgb,var(--ac) 86%,#000)}
.tk-ava.s{width:20px;height:20px;font-size:9px}
.tk-ava.l{width:28px;height:28px;font-size:10.5px}
.tk-ava.none{background:none;border:1.5px dashed color-mix(in srgb,var(--ink) 30%,transparent);color:var(--faint)}
.tk-popw{position:relative;display:inline-flex}
.tk-pop{position:absolute;top:calc(100% + 6px);right:0;z-index:20;min-width:216px;padding:6px;display:flex;flex-direction:column;gap:1px;background:var(--surface);color:var(--ink);border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 36px rgba(0,0,0,.28);animation:tk-pop .12s ease-out}
.tk-pop.left{right:auto;left:0}
.tk-pop>button,.tk-pop>label{display:flex;align-items:center;gap:9px;padding:7px 9px;border:0;border-radius:8px;background:none;color:var(--ink);font-size:13px;text-align:left;cursor:pointer}
.tk-pop>button:hover,.tk-pop>label:hover{background:color-mix(in srgb,var(--ink) 7%,transparent)}
.tk-pop>button.on{background:color-mix(in srgb,var(--accent) 14%,transparent)}
.tk-pop>button.neg{color:var(--neg)}
.tk-pop>button small{margin-left:auto;color:var(--faint);font-size:11.5px}
.tk-pop hr{border:0;border-top:1px solid var(--line);margin:5px 2px}
.tk-pop .q{padding:6px 9px 8px;font-size:12.5px;color:var(--muted);line-height:1.4}
.tk-pop .tk-row{padding:0 6px 6px}
.tk-sw{display:flex;gap:7px;flex-wrap:wrap}
.tk-sw button{width:24px;height:24px;border-radius:50%;cursor:pointer;border:0;padding:0;box-shadow:0 0 0 2px var(--surface)}
.tk-sw button.on{box-shadow:0 0 0 2px var(--surface),0 0 0 4px var(--ink)}
.tk-row{display:flex;gap:8px;justify-content:flex-end;align-items:center}

/* полотно и колонки */
.tk-board{flex:1;min-height:0;display:flex;gap:12px;align-items:stretch;overflow-x:auto;padding:14px}
.tk-col{--cc:var(--faint);position:relative;width:292px;flex:none;min-height:0;display:flex;flex-direction:column;background:color-mix(in srgb,var(--cc) 7%,var(--surfaceAlt));border-top:4px solid var(--cc);border-radius:14px;box-shadow:0 1px 3px rgba(0,0,0,.16)}
.tk-colh{display:flex;align-items:center;gap:9px;padding:11px 8px 9px 12px}
.tk-colh b{font-size:12.5px;font-weight:700;line-height:1.5;padding:2px 11px;border-radius:999px;color:#fff;background:color-mix(in srgb,var(--cc) 72%,#000);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tk-cnt{font-size:13px;font-weight:650;color:var(--muted)}
.tk-colh .tk-popw{margin-left:auto}
.tk-colb{flex:0 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:9px;padding:4px 9px 3px}
.tk-colb:last-child{padding-bottom:10px}
.tk-card{--sc:var(--cc);--sh:0 1px 2px rgba(0,0,0,.12),0 4px 12px rgba(0,0,0,.08);position:relative;display:flex;flex-direction:column;gap:9px;padding:11px 12px 10px 16px;background:var(--surface);border:1px solid var(--line);border-radius:12px;box-shadow:inset 4px 0 0 var(--sc),var(--sh);cursor:pointer;transition:transform .12s,box-shadow .12s,border-color .12s}
.tk-card:hover{transform:translateY(-2px);--sh:0 2px 4px rgba(0,0,0,.14),0 10px 24px rgba(0,0,0,.16);border-color:color-mix(in srgb,var(--sc) 50%,var(--line))}
.tk-card.sel{border-color:var(--accent);box-shadow:inset 4px 0 0 var(--sc),0 0 0 2px var(--accent),var(--sh)}
.tk-card.done{--sc:var(--pos)}
.tk-card.drag{opacity:.35}
.tk-card.ins::before,.tk-end.ins::before{content:"";position:absolute;left:2px;right:2px;top:-6px;height:3px;border-radius:2px;background:var(--accent)}
.tk-lbls{display:flex;gap:5px;flex-wrap:wrap;align-items:center}
.tk-lbl{--lc:var(--faint);display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:6px;font-size:11.5px;font-weight:600;line-height:1.45;background:color-mix(in srgb,var(--lc) 18%,transparent);color:color-mix(in srgb,var(--lc) 62%,var(--ink))}
.tk-lbl button{display:grid;place-items:center;border:0;background:none;color:inherit;opacity:.65;cursor:pointer;padding:0;margin-right:-3px}
.tk-lbl button:hover{opacity:1}
.tk-ct{display:flex;gap:9px;align-items:flex-start}
.tk-t{flex:1;min-width:0;font-size:14px;font-weight:550;line-height:1.38;word-break:break-word}
.tk-card.done .tk-t{color:var(--muted);text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--muted) 55%,transparent)}
.tk-dn{width:18px;height:18px;margin-top:1px;flex:none;display:grid;place-items:center;padding:0;border-radius:50%;border:1.6px solid color-mix(in srgb,var(--ink) 32%,transparent);background:none;color:transparent;cursor:pointer;transition:border-color .12s,background .12s,color .12s}
.tk-dn:hover{border-color:var(--pos);color:var(--pos)}
.tk-dn.on{background:var(--pos);border-color:var(--pos);color:var(--surface)}
.tk-dn.lg{width:24px;height:24px;margin-top:5px}
.tk-meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap;min-height:20px;font-size:11.5px;color:var(--muted)}
.tk-id{color:var(--faint);font-variant-numeric:tabular-nums;margin-right:2px}
.tk-meta .tk-ava{margin-left:auto}
.tk-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 7px 2px 5px;border-radius:6px;background:color-mix(in srgb,var(--ink) 7%,transparent);white-space:nowrap}
.tk-chip.bare{background:none;padding:2px 1px}
.tk-chip.late{background:color-mix(in srgb,var(--neg) 16%,transparent);color:var(--neg);font-weight:600}
.tk-chip.today,.tk-chip.tomorrow{background:color-mix(in srgb,var(--warn) 16%,transparent);color:var(--warn);font-weight:600}
.tk-chip.done,.tk-chip.full{background:color-mix(in srgb,var(--pos) 15%,transparent);color:var(--pos)}
.tk-end{position:relative;flex:none;min-height:6px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;font-size:12.5px;color:var(--faint);border-radius:10px}
.tk-end.empty{min-height:92px;color:color-mix(in srgb,var(--cc) 45%,var(--muted))}
.tk-end.hot{min-height:56px;border:1.5px dashed color-mix(in srgb,var(--accent) 55%,transparent);color:var(--accent);background:color-mix(in srgb,var(--accent) 7%,transparent)}
.tk-colf{flex:none;padding:6px 9px 10px}
.tk-add{width:100%;display:flex;align-items:center;justify-content:center;gap:7px;padding:8px;border:1.5px dashed color-mix(in srgb,var(--cc) 45%,var(--line));border-radius:10px;background:none;color:color-mix(in srgb,var(--cc) 50%,var(--ink));font-size:13px;font-weight:600;cursor:pointer}
.tk-add:hover{background:color-mix(in srgb,var(--cc) 14%,transparent);border-style:solid}
.tk-new{display:flex;flex-direction:column;gap:7px}
.tk-new textarea{width:100%;resize:none;background:var(--surface);border-radius:10px;padding:9px 11px;font-size:13.5px;line-height:1.38}
.tk-newcol{width:250px;flex:none;align-self:flex-start;display:flex;align-items:center;gap:8px;padding:0 12px;height:46px;border-radius:14px;border:1.5px dashed color-mix(in srgb,var(--ink) 26%,transparent);background:color-mix(in srgb,var(--surface) 45%,transparent);color:var(--muted)}
.tk-newcol:focus-within{border-color:var(--accent);border-style:solid;background:var(--surface)}
.tk-newcol input{flex:1;min-width:0;border:0;background:none;color:var(--ink);font-size:13.5px;outline:none!important}
.tk-newcol input::placeholder{color:var(--muted)}

/* настройка колонки */
.tk-cm{min-width:236px}
.tk-cm .f{padding:4px 4px 8px;display:flex;flex-direction:column;gap:10px}
.tk-cm .f input[type=text]{width:100%}
.tk-cm label input{accent-color:var(--pos);width:15px;height:15px;margin:0}
.tk-cm label small{display:block;color:var(--faint);font-size:11.5px;margin-top:1px}

/* панель задачи */
.tk-ov{position:fixed;inset:0;z-index:130;background:rgba(10,11,14,.52);animation:tk-fade .16s ease-out}
.tk-task{position:absolute;inset:0 0 0 auto;width:min(1040px,96vw);display:flex;flex-direction:column;background:var(--surface);color:var(--ink);font-size:14px;border-top:4px solid var(--bc);box-shadow:-20px 0 56px rgba(0,0,0,.3);animation:tk-slide .2s cubic-bezier(.2,.8,.2,1);outline:none}
.tk-th{display:flex;align-items:center;gap:10px;padding:11px 14px 11px 22px;border-bottom:1px solid var(--line);font-size:13px;color:var(--muted)}
.tk-th .bn{color:var(--ink);font-weight:600}
.tk-th .id{color:var(--faint)}
.tk-tb{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(320px,400px)}
.tk-tl{overflow-y:auto;padding:22px 26px 28px;display:flex;flex-direction:column;gap:22px}
.tk-tr{display:flex;flex-direction:column;min-height:0;border-left:1px solid var(--line);background:var(--bg)}
.tk-tt{display:flex;gap:12px;align-items:flex-start}
.tk-title{flex:1;min-width:0;font-size:21px;font-weight:700;line-height:1.25;letter-spacing:-.01em;border:1px solid transparent;border-radius:9px;padding:4px 8px;margin:-1px 0 0 -8px;background:none;color:var(--ink);resize:none;overflow:hidden}
.tk-title:hover{border-color:var(--line)}
.tk-title:focus{border-color:var(--accent);outline:none!important;background:var(--bg)}
.tk-title.done{color:var(--muted)}
.tk-props{display:grid;grid-template-columns:132px minmax(0,1fr);gap:6px 12px;margin:0}
.tk-props dt{display:flex;gap:9px;align-items:center;height:34px;color:var(--muted);font-size:13px}
.tk-props dd{margin:0;min-height:34px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.tk-stage{--cc:var(--faint);display:inline-flex;align-items:center;gap:6px;padding:5px 11px 5px 9px;border-radius:999px;border:1px solid var(--line);background:none;color:var(--muted);font-size:12.5px;cursor:pointer}
.tk-stage i{width:7px;height:7px;border-radius:50%;background:var(--cc)}
.tk-stage:hover:not(:disabled){border-color:color-mix(in srgb,var(--cc) 60%,var(--line));color:var(--ink)}
.tk-stage.on{background:color-mix(in srgb,var(--cc) 18%,transparent);border-color:color-mix(in srgb,var(--cc) 50%,transparent);color:color-mix(in srgb,var(--cc) 58%,var(--ink));font-weight:650}
.tk-stage:disabled{cursor:default}
.tk-pick{display:inline-flex;align-items:center;gap:8px;padding:5px 11px 5px 6px;border-radius:999px;border:1px solid transparent;background:none;color:var(--ink);font-size:13px;cursor:pointer;margin-left:-6px}
.tk-pick:hover:not(:disabled){border-color:var(--line);background:var(--bg)}
.tk-pick.none{color:var(--muted)}
.tk-pick:disabled{cursor:default}
.tk-props .tk-lbls{gap:6px;min-height:34px}
.tk-props .tk-lbl{font-size:12.5px;padding:3px 9px}
.tk-lbls input{width:118px;border:0;border-bottom:1px dashed color-mix(in srgb,var(--ink) 25%,transparent);background:none;color:var(--ink);font-size:13px;padding:4px 2px;outline:none!important}
.tk-lbls input:focus{border-bottom-color:var(--accent);border-bottom-style:solid}
.tk-none{color:var(--faint);font-size:13px}
.tk-sec{display:flex;flex-direction:column;gap:9px}
.tk-sec h4{margin:0;display:flex;align-items:center;gap:8px;font-size:13px;font-weight:650;color:var(--ink)}
.tk-sec h4 span{font-weight:500;color:var(--muted);font-size:12.5px}
.tk-desc{width:100%;min-height:84px;resize:none;line-height:1.5;font-size:13.5px;padding:10px 12px;border-radius:10px}
.tk-bar{height:5px;border-radius:3px;background:color-mix(in srgb,var(--ink) 9%,transparent);overflow:hidden}
.tk-bar i{display:block;height:100%;border-radius:3px;background:var(--pos);transition:width .25s}
.tk-cks{display:flex;flex-direction:column}
.tk-ck{display:flex;gap:10px;align-items:flex-start;padding:5px 6px;margin:0 -6px;border-radius:8px;font-size:13.5px;line-height:1.4}
.tk-ck:hover{background:color-mix(in srgb,var(--ink) 5%,transparent)}
.tk-ck>span{flex:1;min-width:0;word-break:break-word}
.tk-ck.d>span{color:var(--muted);text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--muted) 55%,transparent)}
.tk-ck .tk-ib{opacity:0;margin:-3px 0}
.tk-ck:hover .tk-ib,.tk-ck .tk-ib:focus-visible{opacity:1}
.tk-box{width:18px;height:18px;margin-top:1px;flex:none;display:grid;place-items:center;padding:0;border-radius:5px;border:1.6px solid color-mix(in srgb,var(--ink) 32%,transparent);background:none;color:var(--surface);cursor:pointer}
.tk-box:hover:not(:disabled){border-color:var(--pos)}
.tk-box[aria-checked=true]{background:var(--pos);border-color:var(--pos)}
.tk-box:disabled{cursor:default}
.tk-ckn{display:flex;align-items:center;gap:10px;padding:3px 0;color:var(--faint)}
.tk-ckn input{flex:1;min-width:0;border:0;background:none;color:var(--ink);font-size:13.5px;padding:5px 0;outline:none!important}
.tk-by{font-size:12.5px;color:var(--faint);margin-top:auto}

/* чат */
.tk-chh{display:flex;align-items:center;gap:8px;padding:14px 18px 10px;font-size:13px;font-weight:650}
.tk-chh span{font-weight:500;color:var(--muted)}
.tk-msgs{flex:1;min-height:120px;overflow-y:auto;padding:4px 18px 14px;display:flex;flex-direction:column;gap:3px}
.tk-day{align-self:center;margin:12px 0 8px;padding:2px 10px;border-radius:999px;font-size:11.5px;color:var(--muted);background:color-mix(in srgb,var(--ink) 7%,transparent)}
.tk-sys{align-self:center;text-align:center;max-width:92%;margin:5px 0;font-size:12px;color:var(--faint);line-height:1.4}
.tk-sys b{font-weight:600;color:var(--muted)}
.tk-m{display:flex;gap:8px;align-items:flex-end;max-width:88%}
.tk-m.first{margin-top:9px}
.tk-m.me{align-self:flex-end}
.tk-m .gap{width:24px;flex:none}
.tk-bub{min-width:0;padding:7px 11px 6px;border-radius:14px 14px 14px 5px;background:var(--surface);border:1px solid var(--line);font-size:13.5px;line-height:1.42}
.tk-m.me .tk-bub{border-radius:14px 14px 5px 14px;background:color-mix(in srgb,var(--accent) 17%,var(--surface));border-color:color-mix(in srgb,var(--accent) 26%,transparent)}
.tk-bub .who{display:block;font-size:12px;font-weight:650;margin-bottom:1px;color:color-mix(in srgb,var(--ac) 68%,var(--ink))}
.tk-bub .x{white-space:pre-wrap;word-break:break-word}
.tk-bub time{float:right;margin:5px 0 0 10px;font-size:10.5px;color:var(--faint)}
.tk-quiet{margin:auto;text-align:center;color:var(--faint);font-size:13px;display:flex;flex-direction:column;gap:8px;align-items:center;padding:20px}
.tk-compose{display:flex;gap:8px;align-items:flex-end;padding:10px 14px 14px}
.tk-compose textarea{flex:1;min-width:0;resize:none;height:38px;max-height:140px;line-height:1.4;font-size:13.5px;padding:9px 12px;border-radius:12px;background:var(--surface)}
.tk-snd{width:38px;height:38px;flex:none;display:grid;place-items:center;border:0;border-radius:12px;background:var(--accent);color:var(--accentInk);cursor:pointer}
.tk-snd:disabled{background:color-mix(in srgb,var(--ink) 10%,transparent);color:var(--faint);cursor:default}

/* диалог доски */
.tk-modal{position:fixed;inset:0;z-index:140;display:grid;place-items:center;padding:16px;background:rgba(10,11,14,.52);animation:tk-fade .16s ease-out}
.tk-dlg{width:min(460px,100%);max-height:100%;overflow-y:auto;display:flex;flex-direction:column;gap:16px;padding:22px;background:var(--surface);color:var(--ink);border:1px solid var(--line);border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.35);font-size:14px}
.tk-dlg h3{margin:0;font-size:17px}
.tk-dlg .nm{display:flex;gap:12px;align-items:center}
.tk-dlg .nm input{flex:1;min-width:0;font-size:15px;padding:9px 12px}
.tk-fl{display:flex;flex-direction:column;gap:8px;font-size:12.5px;color:var(--muted)}
.tk-tpl{display:flex;flex-direction:column;gap:6px}
.tk-tpl button{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;background:none;color:var(--ink);font-size:13.5px;font-weight:600;text-align:left;cursor:pointer}
.tk-tpl button.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.tk-tpl .cs{display:flex;gap:5px;flex-wrap:wrap}
.tk-tpl .cs span{--cc:var(--faint);padding:1px 7px;border-radius:5px;font-size:11.5px;font-weight:500;background:color-mix(in srgb,var(--cc) 18%,transparent);color:color-mix(in srgb,var(--cc) 60%,var(--ink))}
.tk-tpl small{font-size:12px;font-weight:400;color:var(--muted)}

/* пустые состояния и ошибка */
.tk-empty{margin:auto;max-width:380px;text-align:center;color:var(--muted);display:flex;flex-direction:column;gap:12px;align-items:center;padding:40px 16px;line-height:1.45}
.tk-empty b{font-size:17px;color:var(--ink)}
.tk-sk{display:flex;gap:8px;align-items:flex-start;margin-bottom:6px}
.tk-sk i{width:46px;border-radius:8px;background:color-mix(in srgb,var(--ink) 9%,transparent)}
.tk-toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:150;max-width:min(560px,92vw);display:flex;gap:12px;align-items:center;padding:10px 10px 10px 16px;border-radius:12px;background:var(--surface);color:var(--ink);border:1px solid color-mix(in srgb,var(--neg) 50%,var(--line));box-shadow:0 12px 36px rgba(0,0,0,.3);font-size:13.5px}
.tk-toast::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--neg);flex:none}

@keyframes tk-fade{from{opacity:0}}
@keyframes tk-slide{from{transform:translateX(28px);opacity:0}}
@keyframes tk-pop{from{transform:translateY(-4px);opacity:0}}
@media (prefers-reduced-motion:reduce){.tk *,.tk-ov,.tk-ov *,.tk-modal{animation:none!important;transition:none!important}}
@media (max-width:900px){
 .tk{flex-direction:column;height:auto;gap:12px}
 .tk-rail{width:auto;flex-direction:row;overflow-x:auto;overflow-y:hidden;padding:8px;border-radius:14px}
 .tk-cap{display:none} .tk-bd{flex:none} .tk-bd.new{margin-top:0}
 .tk-head{padding:12px} .tk-board{min-height:60vh;padding:10px} .tk-col{width:272px} .tk-colb{overflow:visible}
 .tk-search{flex:1 1 100%;order:9}
 .tk-ttl{flex:1 1 calc(100% - 110px);min-width:0} .tk-head>.tk-popw{order:1} .tk-stat,.tk-sp,.tk-people{order:2}
 .tk-task{width:100%} .tk-tb{display:block;overflow-y:auto} .tk-tl{overflow:visible;padding:18px 16px 22px}
 .tk-tr{border-left:0;border-top:1px solid var(--line);min-height:360px}
 .tk-props{grid-template-columns:112px minmax(0,1fr)}
}
`;

export function Ava({ m, size = "" }) {
  if (!m) return null;
  return <span className={"tk-ava " + size} style={{ "--ac": m.color || avaColor(m.id) }} title={m.name}>{initials(m.name)}</span>;
}

// Всплывающее меню: живёт внутри .tk-popw рядом со своей кнопкой; клик мимо и Esc — закрывают.
function Pop({ onClose, className = "", children }) {
  const ref = useRef(null);
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => {
    const md = (e) => { const w = ref.current?.parentElement; if (w && !w.contains(e.target)) cb.current(); };
    const kd = (e) => { if (e.key === "Escape") { e.stopPropagation(); cb.current(); } };
    document.addEventListener("mousedown", md);
    document.addEventListener("keydown", kd, true);
    return () => { document.removeEventListener("mousedown", md); document.removeEventListener("keydown", kd, true); };
  }, []);
  return <div ref={ref} className={"tk-pop " + className}>{children}</div>;
}

export async function api(cabinetId, body) {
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
  useEffect(() => {
    const kd = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", kd);
    return () => document.removeEventListener("keydown", kd);
  }, [onClose]);
  return (
    <div className="tk-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="tk-dlg" style={{ "--bc": color }} onSubmit={async (e) => {
        e.preventDefault(); if (!name.trim() || busy) return;
        setBusy(true); try { await onSave({ name, color, template: tpl }); } finally { setBusy(false); }
      }}>
        <h3>{edit ? "Настройки доски" : "Новая доска"}</h3>
        <div className="nm">
          <span className="tk-emb lg">{emb(name)}</span>
          <input id="tk-bname" className="tk-in" autoFocus value={name} maxLength={LIMITS.name} aria-label="Название доски"
            placeholder="Название: Закупки, Контент, Реклама" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="tk-fl">Цвет доски
          <div className="tk-sw">{BOARD_COLORS.map((c) => (
            <button type="button" key={c} className={c === color ? "on" : ""} style={{ background: c }}
              aria-label={`Цвет ${c}`} onClick={() => setColor(c)} />))}</div>
        </div>
        {!edit && (
          <div className="tk-fl">С какими колонками начать
            <div className="tk-tpl">{Object.entries(BOARD_TEMPLATES).map(([k, t]) => (
              <button type="button" key={k} className={k === tpl ? "on" : ""} onClick={() => setTpl(k)}>
                {t.name}
                {t.columns.length > 1
                  ? <span className="cs">{t.columns.map(([n, c]) => <span key={n} style={{ "--cc": c }}>{n}</span>)}</span>
                  : <small>{t.hint}</small>}
              </button>))}</div>
          </div>
        )}
        <div className="tk-row">
          <button type="button" className="tk-btn ghost" onClick={onClose}>Отмена</button>
          <button className="tk-btn pri" disabled={busy || !name.trim()}>{edit ? "Сохранить" : "Создать доску"}</button>
        </div>
      </form>
    </div>
  );
}

// ── Колонка ───────────────────────────────────────────────────────────────
function Column({ col, idx, total, tasks, members, today, selId, canEdit, filtered, hasDone, dragId, setDragId, onOpen, onMove, onDone, onCreate, act }) {
  // over: undefined — курсор не над колонкой; null — в конец; id — перед этой карточкой.
  const [over, setOver] = useState(undefined);
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const byId = useMemo(() => Object.fromEntries(members.map((m) => [m.id, m])), [members]);
  const dragging = canEdit && dragId != null;

  const drop = (e) => {
    e.preventDefault();
    const before = over ?? null;
    setOver(undefined);
    if (dragId != null && dragId !== before) onMove(dragId, col.id, before);
    setDragId(null);
  };
  const stopAdd = () => { setAdding(false); setTitle(""); };

  return (
    <section className="tk-col" style={{ "--cc": col.color }}
      onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(null); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(undefined); }}
      onDrop={drop}>
      <div className="tk-colh">
        <b title={col.name}>{col.name}</b><span className="tk-cnt">{tasks.length}</span>
        {canEdit && (
          <span className="tk-popw">
            <button type="button" className={"tk-ib sm" + (menu ? " on" : "")} title="Настроить колонку" aria-label="Настроить колонку"
              onClick={() => setMenu((v) => !v)}><Ic n="dots" /></button>
            {menu && <ColumnMenu col={col} idx={idx} total={total} onClose={() => setMenu(false)} act={act} />}
          </span>
        )}
      </div>
      <div className="tk-colb">
        {tasks.map((t, i) => {
          const st = dueState(t.dueDate, today, col.isDone);
          const who = byId[t.assigneeId];
          return (
            <article key={t.id} draggable={canEdit}
              className={"tk-card" + (t.id === selId ? " sel" : "") + (col.isDone ? " done" : "") + (t.id === dragId ? " drag" : "") + (dragging && over === t.id ? " ins" : "")}
              onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(t.id)); setDragId(t.id); }}
              onDragEnd={() => { setDragId(null); setOver(undefined); }}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault(); e.stopPropagation();
                const r = e.currentTarget.getBoundingClientRect();
                setOver(e.clientY > r.top + r.height / 2 ? (tasks[i + 1]?.id ?? null) : t.id);
              }}
              style={!col.isDone && t.labels.length ? { "--sc": labelColor(t.labels[0]) } : undefined}
              onClick={() => onOpen(t.id)}>
              {t.labels.length > 0 && (
                <div className="tk-lbls">{t.labels.map((l) => <span key={l} className="tk-lbl" style={{ "--lc": labelColor(l) }}>{l}</span>)}</div>
              )}
              <div className="tk-ct">
                {canEdit && hasDone && (
                  <button type="button" className={"tk-dn" + (col.isDone ? " on" : "")}
                    title={col.isDone ? "Вернуть в работу" : "Отметить выполненной"} aria-label={col.isDone ? "Вернуть в работу" : "Отметить выполненной"}
                    onClick={(e) => { e.stopPropagation(); onDone(t); }}><Ic n="check" s={11} /></button>
                )}
                <div className="tk-t">{t.title}</div>
              </div>
              <div className="tk-meta">
                  <span className="tk-id">#{t.id}</span>
                  {st !== "none" && <span className={"tk-chip " + st}><Ic n={st === "done" ? "check" : "cal"} s={12} />{DUE_TXT[st](t.dueDate)}</span>}
                  {t.checkTotal > 0 && (
                    <span className={"tk-chip" + (t.checkDone === t.checkTotal ? " full" : "")} title="Чек-лист"><Ic n="list" s={12} />{t.checkDone}/{t.checkTotal}</span>
                  )}
                  {t.msgCount > 0 && <span className="tk-chip bare" title="Сообщения в задаче"><Ic n="chat" s={12} />{t.msgCount}</span>}
                  {t.hasDescription && <span className="tk-chip bare" title="Есть описание"><Ic n="text" s={12} /></span>}
                  {who ? <Ava m={who} size="s" /> : <span className="tk-ava s none" title="Исполнитель не назначен"><Ic n="user" s={11} /></span>}
              </div>
            </article>
          );
        })}
        <div className={"tk-end" + (dragging && over === null ? (tasks.length ? " ins" : " hot") : tasks.length ? "" : dragging ? " hot" : " empty")}>
          {tasks.length === 0 && (dragging ? "Перетащите сюда" : filtered ? "Ничего не найдено" : <><Ic n="cols" s={22} /><span>Задач пока нет</span></>)}
        </div>
      </div>
      {canEdit && (
        <div className="tk-colf">
          {adding ? (
            <form className="tk-new" onSubmit={async (e) => {
              e.preventDefault(); if (!title.trim()) return;
              if (await onCreate(col.id, title)) setTitle("");
            }}>
              <textarea id={`tk-new-${col.id}`} className="tk-in" rows={2} autoFocus value={title} maxLength={LIMITS.title}
                placeholder="Что нужно сделать" onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form.requestSubmit(); }
                  if (e.key === "Escape") stopAdd();
                }}
                onBlur={() => { if (!title.trim()) stopAdd(); }} />
              <div className="tk-row">
                <button type="button" className="tk-btn ghost" onMouseDown={hold} onClick={stopAdd}>Отмена</button>
                <button className="tk-btn pri" onMouseDown={hold} disabled={!title.trim()}>Добавить</button>
              </div>
            </form>
          ) : <button type="button" className="tk-add" onClick={() => setAdding(true)}><Ic n="plus" s={15} />Добавить задачу</button>}
        </div>
      )}
    </section>
  );
}

function ColumnMenu({ col, idx, total, onClose, act }) {
  const [name, setName] = useState(col.name);
  const [ask, setAsk] = useState(false);
  const save = (patch) => act({ action: "column_update", id: col.id, name: name.trim() || col.name, color: col.color, is_done: col.isDone, ...patch });
  // Закрытие (клик мимо, Esc) сохраняет набранное имя: blur при размонтировании не срабатывает.
  const close = () => { if (name.trim() && name.trim() !== col.name) save({}); onClose(); };
  return (
    <Pop onClose={close} className="tk-cm">
      <form className="f" onSubmit={(e) => { e.preventDefault(); close(); }}>
        <input id={`tk-colname-${col.id}`} type="text" className="tk-in" value={name} maxLength={LIMITS.name} aria-label="Название колонки"
          onChange={(e) => setName(e.target.value)} />
        <div className="tk-sw">{BOARD_COLORS.map((c) => (
          <button type="button" key={c} className={c === col.color ? "on" : ""} style={{ background: c, width: 20, height: 20 }}
            aria-label={`Цвет ${c}`} onClick={() => save({ color: c })} />))}</div>
      </form>
      <label><input id={`tk-coldone-${col.id}`} type="checkbox" checked={col.isDone}
        onChange={(e) => save({ is_done: e.target.checked })} /><span>Колонка «готово»<small>срок у задач здесь не горит</small></span></label>
      <hr />
      {idx > 0 && <button type="button" onClick={() => { act({ action: "column_move", id: col.id, dir: -1 }); onClose(); }}><Ic n="left" />Сдвинуть влево</button>}
      {idx < total - 1 && <button type="button" onClick={() => { act({ action: "column_move", id: col.id, dir: 1 }); onClose(); }}><Ic n="right" />Сдвинуть вправо</button>}
      {ask ? (<>
        <div className="q">Удалить колонку «{col.name}»?</div>
        <div className="tk-row">
          <button type="button" className="tk-btn ghost" onClick={() => setAsk(false)}>Отмена</button>
          <button type="button" className="tk-btn danger" onClick={() => { act({ action: "column_delete", id: col.id }); onClose(); }}>Удалить</button>
        </div>
      </>) : <button type="button" className="neg" onClick={() => setAsk(true)}><Ic n="trash" />Удалить колонку</button>}
    </Pop>
  );
}

// ── Свойства задачи: исполнитель и метки ──────────────────────────────────
function WhoPick({ value, members, me, disabled, onPick }) {
  const [open, setOpen] = useState(false);
  const cur = members.find((m) => m.id === value);
  const pick = (id) => { setOpen(false); if (id !== (value ?? null)) onPick(id); };
  return (
    <span className="tk-popw">
      <button id="tk-who" type="button" className={"tk-pick" + (cur ? "" : " none")} disabled={disabled} aria-haspopup="listbox"
        onClick={() => setOpen((v) => !v)}>
        {cur ? <><Ava m={cur} />{cur.name}</>
          : <><span className="tk-ava none"><Ic n="user" s={13} /></span>{value != null ? "Бывший сотрудник" : "Не назначен"}</>}
      </button>
      {open && (
        <Pop onClose={() => setOpen(false)} className="left">
          {members.map((m) => (
            <button type="button" key={m.id} className={m.id === value ? "on" : ""} onClick={() => pick(m.id)}>
              <Ava m={m} />{m.name}{m.id === me && <small>это вы</small>}
            </button>
          ))}
          {value != null && <><hr /><button type="button" onClick={() => pick(null)}><span className="tk-ava none"><Ic n="x" s={11} /></span>Снять исполнителя</button></>}
        </Pop>
      )}
    </span>
  );
}

function LabelsEdit({ value, disabled, onChange }) {
  const [v, setV] = useState("");
  const add = () => {
    const s = v.replace(/,/g, " ").trim(); setV("");
    if (s && !value.some((x) => x.toLowerCase() === s.toLowerCase())) onChange([...value, s]);
  };
  return (
    <div className="tk-lbls">
      {value.map((l) => (
        <span key={l} className="tk-lbl" style={{ "--lc": labelColor(l) }}>{l}
          {!disabled && <button type="button" aria-label={`Убрать метку ${l}`} onClick={() => onChange(value.filter((x) => x !== l))}><Ic n="x" s={11} /></button>}
        </span>
      ))}
      {!disabled && value.length < LIMITS.labels && (
        <input id="tk-labels" value={v} maxLength={LIMITS.label} placeholder={value.length ? "Ещё метка" : "Добавить метку"}
          aria-label="Новая метка" onChange={(e) => setV(e.target.value)} onBlur={add}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); }
            else if (e.key === "Backspace" && !v && value.length) onChange(value.slice(0, -1));
          }} />
      )}
      {disabled && value.length === 0 && <span className="tk-none">нет</span>}
    </div>
  );
}

// ── Панель задачи ─────────────────────────────────────────────────────────
export function TaskPanel({ cabinetId, taskId, board, columns, members, me, today, canEdit, onClose, onChanged, setError }) {
  const [d, setD] = useState(null);
  const [msg, setMsg] = useState("");
  const [check, setCheck] = useState("");
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [menu, setMenu] = useState(false);
  const [askDel, setAskDel] = useState(false);
  const msgsRef = useRef(null);
  const titleRef = useRef(null);
  const descRef = useRef(null);
  const msgRef = useRef(null);
  const panelRef = useRef(null);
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
        setTitle(x.task.title); setDesc(x.task.description || "");
      }
      setD(x);
    } catch (e) { if (!silent) setError(String(e.message || e)); }
  }, [cabinetId, taskId, setError]);

  useEffect(() => { loadedRef.current = false; setD(null); load(false); }, [load]);
  useEffect(() => { const t = setInterval(() => load(true), 15000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (msgsRef.current) msgsRef.current.scrollTop = msgsRef.current.scrollHeight; }, [d?.messages?.length]);
  useEffect(() => { grow(titleRef.current, 220); }, [title, d === null]);
  useEffect(() => { grow(descRef.current, 460); }, [desc, d === null]);
  useEffect(() => { grow(msgRef.current, 140); }, [msg]);
  useEffect(() => { panelRef.current?.focus(); }, []);
  // Esc: сначала снимает фокус с поля (правка сохраняется), потом закрывает панель.
  useEffect(() => {
    const kd = (e) => {
      if (e.key !== "Escape") return;
      const a = document.activeElement;
      if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) a.blur(); else onClose();
    };
    document.addEventListener("keydown", kd);
    return () => document.removeEventListener("keydown", kd);
  }, [onClose]);

  // Лента чата: разделители дней, подряд идущие сообщения одного человека — без повтора имени.
  const feed = useMemo(() => {
    const out = []; let day = null, user = null;
    for (const m of d?.messages || []) {
      const dm = m.at.slice(0, 5);
      if (dm !== day) { out.push({ key: `d${m.id}`, day: dayLabel(dm, today) }); day = dm; user = null; }
      if (m.kind === "sys") { out.push({ key: m.id, sys: m }); user = null; }
      else { out.push({ key: m.id, m, first: m.userId !== user }); user = m.userId; }
    }
    return out;
  }, [d, today]);

  const run = async (body) => {
    try { await api(cabinetId, body); await load(true); onChanged(); return true; }
    catch (e) { setError(e.message); return false; }
  };
  const patch = (p) => run({ action: "task_update", id: taskId, ...p });

  const t = d?.task;
  const col = t && columns.find((c) => c.id === t.columnId);
  const doneCol = columns.find((c) => c.isDone);
  const st = t ? dueState(t.dueDate, today, t.isDone) : "none";
  const ckDone = d ? d.checklist.filter((k) => k.done).length : 0;
  const msgN = d ? d.messages.filter((m) => m.kind !== "sys").length : 0;

  return (
    <div className="tk-ov" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="tk-task" ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Задача"
        style={{ height: "auto", minHeight: 0, gap: 0, "--bc": board.color }}>
        <div className="tk-th">
          <span className="tk-emb sm">{emb(board.name)}</span>
          <span className="bn">{t?.boardName || board.name}</span>
          {col && <span className="tk-cnt" style={{ "--cc": col.color, fontSize: 12, padding: "2px 9px" }}>{col.name}</span>}
          {t && <span className="id">#{t.id}</span>}
          <span className="tk-sp" />
          {t && canEdit && (
            <span className="tk-popw">
              <button type="button" className={"tk-ib" + (menu ? " on" : "")} title="Действия с задачей" aria-label="Действия с задачей"
                onClick={() => { setMenu((v) => !v); setAskDel(false); }}><Ic n="dots" s={18} /></button>
              {menu && (
                <Pop onClose={() => setMenu(false)}>
                  {askDel ? (<>
                    <div className="q">Удалить задачу вместе с чек-листом и чатом? Вернуть будет нельзя.</div>
                    <div className="tk-row">
                      <button type="button" className="tk-btn ghost" onClick={() => setAskDel(false)}>Отмена</button>
                      <button type="button" className="tk-btn danger" onClick={async () => { if (await run({ action: "task_delete", id: t.id })) onClose(); }}>Удалить</button>
                    </div>
                  </>) : <button type="button" className="neg" onClick={() => setAskDel(true)}><Ic n="trash" />Удалить задачу</button>}
                </Pop>
              )}
            </span>
          )}
          <button type="button" className="tk-ib" title="Закрыть (Esc)" aria-label="Закрыть" onClick={onClose}><Ic n="x" s={18} /></button>
        </div>

        {!t ? <div className="tk-quiet">Загрузка…</div> : (
          <div className="tk-tb">
            <div className="tk-tl">
              <div className="tk-tt">
                {canEdit && doneCol && (
                  <button type="button" className={"tk-dn lg" + (t.isDone ? " on" : "")}
                    title={t.isDone ? "Вернуть в работу" : "Отметить выполненной"} aria-label={t.isDone ? "Вернуть в работу" : "Отметить выполненной"}
                    onClick={() => {
                      const to = t.isDone ? columns.find((c) => !c.isDone) : doneCol;
                      if (to) run({ action: "task_move", id: t.id, column_id: to.id });
                    }}><Ic n="check" s={14} /></button>
                )}
                <textarea id="tk-title" ref={titleRef} className={"tk-title" + (t.isDone ? " done" : "")} rows={1} value={title}
                  readOnly={!canEdit} maxLength={LIMITS.title} aria-label="Название задачи"
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
                  onBlur={() => { if (title.trim() && title !== t.title) patch({ title }); else setTitle(t.title); }} />
              </div>

              <dl className="tk-props">
                <dt><Ic n="cols" />Этап</dt>
                <dd id="tk-col">{columns.map((c) => (
                  <button type="button" key={c.id} className={"tk-stage" + (c.id === t.columnId ? " on" : "")} style={{ "--cc": c.color }}
                    disabled={!canEdit} aria-pressed={c.id === t.columnId}
                    onClick={() => { if (c.id !== t.columnId) run({ action: "task_move", id: t.id, column_id: c.id }); }}><i />{c.name}</button>
                ))}</dd>
                <dt><Ic n="user" />Исполнитель</dt>
                <dd><WhoPick value={t.assigneeId} members={members} me={me} disabled={!canEdit}
                  onPick={(id) => patch({ assignee_id: id })} /></dd>
                <dt><Ic n="cal" />Срок</dt>
                <dd>
                  <input id="tk-due" type="date" className="tk-in" disabled={!canEdit} value={t.dueDate || ""} aria-label="Срок"
                    onChange={(e) => patch({ due_date: e.target.value || null })} />
                  {st !== "none" && <span className={"tk-chip " + st} style={{ fontSize: 12, padding: "3px 9px 3px 7px" }}>
                    <Ic n={st === "done" ? "check" : "cal"} s={12} />{st === "done" ? "выполнена" : DUE_TXT[st](t.dueDate)}</span>}
                </dd>
                <dt><Ic n="tag" />Метки</dt>
                <dd><LabelsEdit value={t.labels} disabled={!canEdit} onChange={(labels) => patch({ labels })} /></dd>
              </dl>

              <div className="tk-sec">
                <h4>Описание</h4>
                <textarea id="tk-desc" ref={descRef} className="tk-in tk-desc" readOnly={!canEdit} value={desc} maxLength={LIMITS.description}
                  placeholder={canEdit ? "Что нужно сделать, ссылки, детали" : "Описания нет"}
                  onChange={(e) => setDesc(e.target.value)}
                  onBlur={() => { if (desc !== (t.description || "")) patch({ description: desc }); }} />
              </div>

              <div className="tk-sec">
                <h4>Чек-лист{d.checklist.length > 0 && <span>{ckDone} из {d.checklist.length}</span>}</h4>
                {d.checklist.length > 0 && <div className="tk-bar"><i style={{ width: `${Math.round((ckDone / d.checklist.length) * 100)}%` }} /></div>}
                <div className="tk-cks">
                  {d.checklist.map((k) => (
                    <div key={k.id} className={"tk-ck" + (k.done ? " d" : "")}>
                      <button id={`tk-ck-${k.id}`} type="button" role="checkbox" aria-checked={k.done} aria-label={k.text} className="tk-box"
                        disabled={!canEdit} onClick={() => run({ action: "check_toggle", id: k.id, done: !k.done })}>
                        {k.done && <Ic n="check" s={12} />}</button>
                      <span>{k.text}</span>
                      {canEdit && <button type="button" className="tk-ib sm" title="Удалить пункт" aria-label="Удалить пункт"
                        onClick={() => run({ action: "check_delete", id: k.id })}><Ic n="x" s={13} /></button>}
                    </div>
                  ))}
                  {canEdit && (
                    <form className="tk-ckn" onSubmit={async (e) => {
                      e.preventDefault(); if (check.trim() && await run({ action: "check_add", task_id: t.id, text: check })) setCheck("");
                    }}>
                      <Ic n="plus" s={18} />
                      <input id="tk-check-new" value={check} maxLength={LIMITS.checklist} aria-label="Новый пункт чек-листа"
                        placeholder="Добавить пункт" onChange={(e) => setCheck(e.target.value)} />
                    </form>
                  )}
                  {!canEdit && d.checklist.length === 0 && <span className="tk-none">Пунктов нет</span>}
                </div>
              </div>

              <div className="tk-by">Поставил {byId[t.createdBy]?.name || "бывший сотрудник"}, {t.createdAt}</div>
            </div>

            <div className="tk-tr">
              <div className="tk-chh">Обсуждение{msgN > 0 && <span>{msgN}</span>}</div>
              <div className="tk-msgs" ref={msgsRef}>
                {feed.length === 0 && (
                  <div className="tk-quiet"><Ic n="chat" s={26} />{canEdit ? "Здесь пока тихо. Напишите, что уточнить или что уже сделано." : "Сообщений пока нет."}</div>
                )}
                {feed.map((r) => {
                  if (r.day) return <div key={r.key} className="tk-day">{r.day}</div>;
                  if (r.sys) return <div key={r.key} className="tk-sys"><b>{byId[r.sys.userId]?.name || "Кто-то"}</b> {r.sys.body}, {r.sys.at.slice(6)}</div>;
                  const m = r.m, mine = m.userId === me, who = byId[m.userId];
                  return (
                    <div key={r.key} className={"tk-m" + (mine ? " me" : "") + (r.first ? " first" : "")}>
                      {!mine && (r.first ? <Ava m={who || { id: m.userId, name: "?" }} /> : <span className="gap" />)}
                      <div className="tk-bub" style={{ "--ac": byId[m.userId]?.color || avaColor(m.userId) }}>
                        {!mine && r.first && <span className="who">{who?.name || "Бывший сотрудник"}</span>}
                        <span className="x">{m.body}</span><time>{m.at.slice(6)}</time>
                      </div>
                    </div>
                  );
                })}
              </div>
              {canEdit && (
                <form className="tk-compose" onSubmit={async (e) => {
                  e.preventDefault(); if (!msg.trim()) return;
                  if (await run({ action: "message_add", task_id: t.id, body: msg })) setMsg("");
                }}>
                  <textarea id="tk-msg" ref={msgRef} className="tk-in" value={msg} maxLength={LIMITS.message} rows={1}
                    placeholder="Написать в задачу" aria-label="Сообщение" title="Enter — отправить, Shift+Enter — новая строка"
                    onChange={(e) => setMsg(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form.requestSubmit(); } }} />
                  <button className="tk-snd" disabled={!msg.trim()} title="Отправить" aria-label="Отправить" onMouseDown={hold}><Ic n="send" s={17} /></button>
                </form>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

// ── Страница ──────────────────────────────────────────────────────────────
export default function TasksPage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [boardId, setBoardId] = useState(null);
  const [selId, setSelId] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState("");
  const [who, setWho] = useState(null);   // фильтр по исполнителю (id участника)
  const [flt, setFlt] = useState(null);   // null | "late" | "today"
  const [dialog, setDialog] = useState(null); // "new" | "edit"
  const [menu, setMenu] = useState(false);
  const [askArchive, setAskArchive] = useState(false);
  const [dragId, setDragId] = useState(null);
  const [newCol, setNewCol] = useState("");
  const rootRef = useRef(null);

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
  // Доска занимает экран до низа, колонки прокручиваются внутри: меряем, сколько места съела шапка панели.
  const ready = !!data;
  useEffect(() => {
    const fit = () => {
      const el = rootRef.current;
      if (el) el.style.setProperty("--tk-top", `${Math.round(el.getBoundingClientRect().top + window.scrollY)}px`);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [ready]);
  useEffect(() => { if (!error) return; const t = setTimeout(() => setError(null), 8000); return () => clearTimeout(t); }, [error]);

  const act = useCallback(async (body) => {
    try { const r = await api(cabinetId, body); await load(boardId); return r; }
    catch (e) { setError(e.message); return null; }
  }, [cabinetId, load, boardId]);

  const canEdit = !!data && data.role !== "viewer";
  const columns = useMemo(() => data?.columns || [], [data]);
  const doneIds = useMemo(() => new Set(columns.filter((c) => c.isDone).map((c) => c.id)), [columns]);
  const stats = useMemo(() => {
    const s = { open: 0, late: 0, today: 0, total: 0 };
    for (const t of data?.tasks || []) {
      s.total++;
      if (doneIds.has(t.columnId)) continue;
      s.open++;
      const st = dueState(t.dueDate, data.today, false);
      if (st === "late") s.late++; else if (st === "today") s.today++;
    }
    return s;
  }, [data, doneIds]);
  const tasks = useMemo(() => {
    let list = data?.tasks || [];
    const s = q.trim().toLowerCase();
    if (s) list = list.filter((t) => t.title.toLowerCase().includes(s) || t.labels.some((l) => l.toLowerCase().includes(s)));
    if (who != null) list = list.filter((t) => t.assigneeId === who);
    if (flt) list = list.filter((t) => dueState(t.dueDate, data.today, doneIds.has(t.columnId)) === flt);
    return list;
  }, [data, q, who, flt, doneIds]);
  const people = useMemo(() => {
    const list = data?.members || [];
    return [...list.filter((m) => m.id === data?.me), ...list.filter((m) => m.id !== data?.me)].slice(0, 8);
  }, [data]);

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

  // Кружок на карточке: в первую колонку «готово», из неё — обратно в первую рабочую.
  const onDone = useCallback((t) => {
    const to = doneIds.has(t.columnId) ? columns.find((c) => !c.isDone) : columns.find((c) => c.isDone);
    if (to) onMove(t.id, to.id, null);
  }, [columns, doneIds, onMove]);

  const onCreate = useCallback(async (columnId, title) => {
    const r = await act({ action: "task_create", board_id: data.board.id, column_id: columnId, title });
    return !!r;
  }, [act, data]);

  const closeTask = useCallback(() => setSelId(null), []);
  const closeDialog = useCallback(() => setDialog(null), []);
  const reloadBoard = useCallback(() => load(boardId), [load, boardId]);

  const toast = error && (
    <div className="tk-toast" role="alert">{error}
      <button type="button" className="tk-ib sm" aria-label="Скрыть" onClick={() => setError(null)}><Ic n="x" s={13} /></button></div>
  );
  if (!data) return (
    <div style={{ padding: 24, color: "var(--muted)" }}><style dangerouslySetInnerHTML={{ __html: CSS }} />{error ? toast : "Загрузка…"}</div>
  );
  const board = data.board;
  const filtered = !!(q.trim() || who != null || flt);
  const pickBoard = (id) => { setBoardId(id); setSelId(null); setWho(null); setFlt(null); setQ(""); setMenu(false); };

  return (
    <div className="tk" ref={rootRef} style={board ? { "--bc": board.color } : undefined}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <nav className="tk-rail" aria-label="Доски">
        <div className="tk-cap">Доски</div>
        {data.boards.map((b) => (
          <button type="button" key={b.id} className={"tk-bd" + (board?.id === b.id ? " on" : "")} style={{ "--bc": b.color }}
            onClick={() => pickBoard(b.id)}>
            <span className="tk-emb">{emb(b.name)}</span>
            <span className="nm">{b.name}</span>
            {b.openCount > 0 && <span className="n" title="Открытых задач">{b.openCount}</span>}
          </button>
        ))}
        {canEdit && (
          <button type="button" className="tk-bd new" onClick={() => setDialog("new")}>
            <span className="tk-emb"><Ic n="plus" s={14} /></span><span className="nm">Новая доска</span>
          </button>
        )}
      </nav>

      <div className="tk-main">
        {!board ? (
          <div className="tk-empty">
            <div className="tk-sk"><i style={{ height: 64 }} /><i style={{ height: 92 }} /><i style={{ height: 46 }} /></div>
            <b>Досок пока нет</b>
            <div>Заведите доску под тему — закупки, контент, реклама. У каждой свои колонки и свои задачи.</div>
            {canEdit && <button type="button" className="tk-btn pri" onClick={() => setDialog("new")}>Создать первую доску</button>}
          </div>
        ) : (<>
          <header className="tk-head">
            <span className="tk-emb lg">{emb(board.name)}</span>
            <div className="tk-ttl">
              <h1>{board.name}</h1>
              <div className="tk-prog">
                {doneIds.size > 0 && stats.total > 0 && <span className="tk-pbar"><i style={{ width: `${Math.round(((stats.total - stats.open) / stats.total) * 100)}%` }} /></span>}
                <span>{stats.total === 0 ? "Задач пока нет"
                  : doneIds.size > 0 ? `Готово ${stats.total - stats.open} из ${stats.total}`
                  : `${stats.open} ${plural(stats.open, "открытая задача", "открытые задачи", "открытых задач")}`}</span>
              </div>
            </div>
            {(stats.late > 0 || flt === "late") && (
              <button type="button" className={"tk-stat late" + (flt === "late" ? " on" : "")} aria-pressed={flt === "late"}
                title="Показать только просроченные" onClick={() => setFlt((v) => (v === "late" ? null : "late"))}>Просрочено <b>{stats.late}</b></button>
            )}
            {(stats.today > 0 || flt === "today") && (
              <button type="button" className={"tk-stat today" + (flt === "today" ? " on" : "")} aria-pressed={flt === "today"}
                title="Показать только со сроком сегодня" onClick={() => setFlt((v) => (v === "today" ? null : "today"))}>Сегодня <b>{stats.today}</b></button>
            )}
            {filtered && <button type="button" className="tk-stat reset" onClick={() => { setQ(""); setWho(null); setFlt(null); }}>Сбросить</button>}
            <span className="tk-sp" />
            <div className={"tk-people" + (who != null ? " pick" : "")}>
              {people.map((m) => (
                <button type="button" key={m.id} className={who === m.id ? "on" : ""} aria-pressed={who === m.id}
                  title={m.id === data.me ? "Мои задачи" : `Задачи: ${m.name}`} aria-label={m.id === data.me ? "Мои задачи" : `Задачи: ${m.name}`}
                  onClick={() => setWho((v) => (v === m.id ? null : m.id))}><Ava m={m} size="l" /></button>
              ))}
            </div>
            <label className="tk-search"><Ic n="search" s={15} />
              <input id="tk-search" value={q} placeholder="Поиск по задачам и меткам" aria-label="Поиск по задачам и меткам" onChange={(e) => setQ(e.target.value)} />
            </label>
            {canEdit && (
              <span className="tk-popw">
                <button type="button" className={"tk-ib" + (menu ? " on" : "")} title="Настройки доски" aria-label="Настройки доски"
                  onClick={() => { setMenu((v) => !v); setAskArchive(false); }}><Ic n="dots" s={18} /></button>
                {menu && (
                  <Pop onClose={() => setMenu(false)}>
                    <button type="button" onClick={() => { setMenu(false); setDialog("edit"); }}><Ic n="edit" />Название и цвет</button>
                    {askArchive ? (<>
                      <div className="q">Убрать доску «{board.name}» в архив? Задачи сохранятся, но доска пропадёт из списка.</div>
                      <div className="tk-row">
                        <button type="button" className="tk-btn ghost" onClick={() => setAskArchive(false)}>Отмена</button>
                        <button type="button" className="tk-btn danger" onClick={async () => {
                          setMenu(false); setAskArchive(false);
                          if (await act({ action: "board_archive", id: board.id })) { setBoardId(null); setSelId(null); }
                        }}>В архив</button>
                      </div>
                    </>) : <button type="button" className="neg" onClick={() => setAskArchive(true)}><Ic n="archive" />Убрать в архив</button>}
                  </Pop>
                )}
              </span>
            )}
          </header>

          <div className="tk-board">
            {columns.map((c, i) => (
              <Column key={c.id} col={c} idx={i} total={columns.length} members={data.members} today={data.today}
                tasks={tasks.filter((t) => t.columnId === c.id)} selId={selId} canEdit={canEdit} filtered={filtered}
                hasDone={doneIds.size > 0} dragId={dragId} setDragId={setDragId} onOpen={setSelId} onMove={onMove}
                onDone={onDone} onCreate={onCreate} act={act} />
            ))}
            {canEdit && (
              <form className="tk-newcol" onSubmit={async (e) => {
                e.preventDefault(); if (!newCol.trim()) return;
                if (await act({ action: "column_create", board_id: board.id, name: newCol })) setNewCol("");
              }}>
                <Ic n="plus" s={15} />
                <input id="tk-newcol" value={newCol} maxLength={LIMITS.name} placeholder="Новая колонка" aria-label="Название новой колонки"
                  onChange={(e) => setNewCol(e.target.value)} />
              </form>
            )}
          </div>
        </>)}
      </div>

      {selId && board && (
        <TaskPanel key={selId} cabinetId={cabinetId} taskId={selId} board={board} columns={columns} members={data.members}
          me={data.me} today={data.today} canEdit={canEdit} onClose={closeTask} onChanged={reloadBoard} setError={setError} />
      )}
      {dialog && (
        <BoardDialog initial={dialog === "edit" ? board : null} onClose={closeDialog}
          onSave={async (v) => {
            if (dialog === "edit") { if (await act({ action: "board_update", id: board.id, name: v.name, color: v.color })) setDialog(null); return; }
            const r = await act({ action: "board_create", ...v });
            if (r?.id) { setDialog(null); pickBoard(r.id); }
          }} />
      )}
      {toast}
    </div>
  );
}
