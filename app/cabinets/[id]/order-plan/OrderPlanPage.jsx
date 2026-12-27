"use client";
// «План заказов» (20.11.2026): модели справочника × даты заказов с шагом N дней. В ячейке — сколько заказать в этот
// день, чтобы к приезду (заказ + производство + доставка) хватило на спрос окна до следующего приезда + запас.
// Спрос — план продаж, остаток — МП + свой склад + ФФ «пришло − ушло на МП», уже заказанное и партии плана — поступления.
// Кнопка «В план» (только владелец) ставит партии по размерам ячейки в «Производственный план». Расчёт — lib/orderPlan.js,
// данные — роут order-plan. Параметры — в URL и localStorage, сервер их не хранит.
// scenario="year" — вторая страница /order-plan-year (27.11.2026): спрос «2027 год как 1-й квартал плана продаж».
import { useCallback, useEffect, useRef, useState } from "react";
import { C, soft } from "@/lib/palette.js";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "—");
const inp = { padding: "5px 8px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, fontSize: 13 };
const td = { padding: "6px 8px", borderBottom: `1px solid ${soft("line", 40)}` };
const th = { ...td, color: C.muted, fontWeight: 500, textAlign: "right", whiteSpace: "nowrap", position: "sticky", top: 0, background: C.surface };
const LS_KEY = "saas.orderPlan.params";
const KEYS = ["cadence", "prodDays", "deliveryDays", "safetyDays", "firstOrder"];

function readPrefs() {
  const out = {};
  try {
    const ls = JSON.parse(window.localStorage.getItem(LS_KEY) || "{}");
    for (const k of KEYS) if (ls[k] != null && ls[k] !== "") out[k] = String(ls[k]);
  } catch (e) { console.error("[order-plan] localStorage read", e); }
  try {
    const qp = new URLSearchParams(window.location.search);
    for (const k of KEYS) if (qp.get(k)) out[k] = qp.get(k);
  } catch (e) { console.error("[order-plan] url read", e); }
  return out;
}
function writePrefs(p) {
  try { window.localStorage.setItem(LS_KEY, JSON.stringify(p)); } catch (e) { console.error("[order-plan] localStorage write", e); }
  try {
    const u = new URL(window.location.href);
    for (const k of KEYS) if (p[k]) u.searchParams.set(k, p[k]); else u.searchParams.delete(k);
    window.history.replaceState(null, "", u.toString());
  } catch (e) { console.error("[order-plan] url write", e); }
}

const explainText = (c) => {
  const e = c.explain || {};
  return [`Спрос окна: ${nf1.format(e.demand || 0)} шт`, `Запас: ${nf1.format(e.safety || 0)} шт`,
    `Остаток на приезд: ${nf1.format(e.stockAtArrival || 0)} шт`, `Поступления в окне: ${nf0.format(e.incomingInWindow || 0)} шт`,
    `Заказать: ${nf0.format(c.qty)} шт`].join("\n");
};

export default function OrderPlanPage({ cabinetId, scenario = null }) {
  const year = scenario === "year";
  const [prefs, setPrefs] = useState(null); // null — ещё не прочитаны (localStorage только в браузере)
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(() => new Set());

  useEffect(() => { setPrefs(readPrefs()); }, []);

  // Ответы могут прийти не по порядку: учитываем только последний запрос (счётчик + отмена предыдущего).
  const seq = useRef(0);
  const ctrl = useRef(null);
  const load = useCallback(async () => {
    if (!prefs) return;
    const my = ++seq.current;
    if (ctrl.current) ctrl.current.abort();
    const ac = new AbortController();
    ctrl.current = ac;
    try {
      const qs = new URLSearchParams();
      for (const k of KEYS) if (prefs[k]) qs.set(k, prefs[k]);
      if (year) qs.set("scenario", "year");
      const r = await fetch(`/api/cabinets/${cabinetId}/order-plan?${qs}`, { cache: "no-store", signal: ac.signal });
      const j = await r.json();
      if (my !== seq.current) return;
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setData(j); setErr("");
    } catch (e) {
      if (e?.name === "AbortError" || my !== seq.current) return; // устаревший запрос отменён — не ошибка
      console.error("order-plan load", e);
      setErr(String(e.message || e));
    }
  }, [cabinetId, prefs, year]);
  // Поля параметров меняют prefs на каждое нажатие — запрос через 400 мс тишины (первый — сразу).
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!prefs) return undefined;
    const delay = loadedOnce.current ? 400 : 0;
    loadedOnce.current = true;
    const t = setTimeout(() => { load(); }, delay);
    return () => clearTimeout(t);
  }, [load, prefs]);
  useEffect(() => () => { if (ctrl.current) ctrl.current.abort(); }, []);

  const setParam = (k, v) => {
    const next = { ...prefs, [k]: v };
    setPrefs(next);
    writePrefs(next);
  };

  const place = async (row, cell) => {
    const sizes = (cell.sizes || []).filter((s) => s.qty > 0);
    if (!sizes.length) return;
    const p = data.params;
    const text = sizes.map((s) => `${s.variant || "без размера"}: ${s.qty}`).join(", ");
    if (!confirm(`Поставить в производственный план ${row.code}, заказ ≈ ${ddmm(cell.orderDt)}?\n${text}`)) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/order-plan`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "place", ...(year ? { scenario: "year" } : {}), articleId: row.articleId, orderDt: cell.orderDt,
          rows: sizes.map((s) => ({ variant: s.variant, qty: s.qty })),
          cadence: p.cadence, prodDays: p.prodDays, deliveryDays: p.deliveryDays, safetyDays: p.safetyDays, firstOrder: p.firstOrder }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      await load();
    } catch (e) {
      console.error("order-plan place", e);
      alert(`Не удалось: ${e.message || e}`);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const p = data?.params;
  const slots = data?.slots || [];
  const rows = data?.rows || [];
  const owner = data?.role === "owner";
  const deficits = rows.filter((r) => r.deficit);
  const noCards = rows.filter((r) => !r.hasCards);
  const dups = rows.filter((r) => r.dupWarning);
  const unmatched = data?.unmatched || [];

  const numInput = (k, w = 52) => (
    <input type="number" value={prefs?.[k] ?? p?.[k] ?? ""} onChange={(e) => setParam(k, e.target.value)}
      style={{ ...inp, width: w }} />
  );
  const warnBox = (tone, children, key) => (
    <div key={key} style={{ padding: "8px 12px", borderRadius: 8, marginBottom: 8, fontSize: 13, border: `1px solid ${soft(tone, 45)}`,
      background: soft(tone, 10), color: C.ink }}>{children}</div>
  );

  return (
    <div style={{ fontFamily: FONT, color: C.ink, padding: "20px 28px" }}>
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>{year ? "План заказов на 2027 год" : "План заказов"}</h1>
      {year && warnBox("accent", <>Сценарий: <b>весь 2027 год продаём как в 1-м квартале плана продаж</b>. Январь–март — план как есть,
        апрель–декабрь — каждый месяц равен мартовскому плану модели; реальный план после марта здесь не учитывается.
        Декабрь 2026 — из плана продаж (от него зависит остаток к январю).</>, "scn")}
      <div style={{ color: C.muted, fontSize: 13, marginBottom: 14, maxWidth: 980 }}>
        Сколько заказывать в каждую дату, чтобы к приезду хватило на продажи до следующего приезда плюс запас. Спрос — «План продаж»
        по модели, остаток — на маркетплейсах, на своём складе и на ФФ; уже заказанное и партии производственного плана вычитаются.
        {owner ? " Кнопка «В план» ставит партию по размерам ячейки в «Производственный план»." : ""}
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 14, fontSize: 13 }}>
        <span>Заказ каждые</span>{numInput("cadence")}<span>дн · производство</span>{numInput("prodDays")}
        <span>+ доставка</span>{numInput("deliveryDays")}<span>дн · запас</span>{numInput("safetyDays")}
        <span>дн · первый заказ</span>
        <input type="date" value={prefs?.firstOrder || p?.firstOrder || ""} onChange={(e) => setParam("firstOrder", e.target.value)} style={inp} />
        {prefs && KEYS.some((k) => prefs[k]) && (
          <button onClick={() => { setPrefs({}); writePrefs({}); }} style={{ ...inp, cursor: "pointer", color: C.muted }}>По умолчанию</button>
        )}
      </div>

      {err && warnBox("neg", `Ошибка: ${err}`)}
      {!data && !err && <div style={{ color: C.muted }}>Загрузка…</div>}

      {data && (
        <>
          {deficits.map((r) => warnBox("neg", <span>⚠ <b>{r.code}</b>: дефицит {ddmm(r.deficit.from)}–{ddmm(r.deficit.to)}:{" "}
            {nf0.format(r.deficit.qty)} шт (новым заказом не успеть)</span>, r.articleId))}
          {dups.length > 0 && warnBox("warn", <>Возможно задвоено (партия плана и заказ приезжают ближе {Math.ceil((data.params?.cadence || 14) / 2)} дн): {dups.map((r) => r.code).join(", ")} —
            партию заказали? Уберите её из производственного плана.</>)}
          {noCards.length > 0 && warnBox("warn", <>Нет карточек WB/Ozon: {noCards.map((r) => r.code).join(", ")} — остаток на маркетплейсах не
            учтён. Привяжите карточки в «Справочнике артикулов».</>)}

          {!slots.length
            ? <div style={{ color: C.muted, margin: "12px 0" }}>Нет дат заказа: приезд первого заказа позже конца плана продаж. Продлите план продаж
              или сократите сроки.</div>
            : (
              <div style={{ overflowX: "auto", border: `1px solid ${C.line}`, borderRadius: 10, background: C.surface }}>
                <table style={{ borderCollapse: "collapse", fontSize: 13, width: "100%" }}>
                  <thead>
                    <tr>
                      <th style={{ ...th, textAlign: "left" }}>Модель</th>
                      <th style={th}>Остаток</th>
                      <th style={th} title="заказано и в производственном плане, ещё не приехало">Заказано/в плане</th>
                      {slots.map((s) => (
                        <th key={s.orderDt} style={{ ...th, textAlign: "center", borderLeft: `1px solid ${soft("line", 40)}` }}
                          title={`заказ ${ddmm(s.orderDt)} → приезд ${ddmm(s.arrivalDt)}, окно до ${ddmm(s.windowEnd)}`}>
                          {ddmm(s.orderDt)}<div style={{ fontSize: 11, color: C.faint }}>приезд {ddmm(s.arrivalDt)}</div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const isOpen = open.has(r.articleId);
                      const variants = r.cells[0]?.sizes || [];
                      const sized = variants.length > 1 || (variants[0] && variants[0].variant);
                      return [
                        <tr key={r.articleId}>
                          <td style={{ ...td, minWidth: 220 }}>
                            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                              {r.photo
                                ? <img src={r.photo} alt="" style={{ width: 32, height: 32, objectFit: "cover", borderRadius: 6 }} />
                                : <div style={{ width: 32, height: 32, borderRadius: 6, border: `1px dashed ${C.line}` }} />}
                              <div>
                                <span onClick={sized ? () => toggle(r.articleId) : undefined}
                                  style={{ cursor: sized ? "pointer" : "default", fontWeight: 600 }}>
                                  {sized ? (isOpen ? "▾ " : "▸ ") : ""}{r.code}
                                </span>
                                {!r.hasCards && <span style={{ marginLeft: 6, fontSize: 11, padding: "1px 6px", borderRadius: 6,
                                  background: soft("warn", 18), color: C.warn }}>нет карточек</span>}
                                {r.name && r.name !== r.code && <div style={{ fontSize: 12, color: C.muted }}>{r.name}</div>}
                              </div>
                            </div>
                          </td>
                          <td style={{ ...td, textAlign: "right" }}
                            title={`МП/склад: ${nf0.format(r.stockNow - Math.max(0, (r.ffNew?.arrived || 0) - (r.ffNew?.toMp || 0)))}; ФФ: пришло ${nf0.format(r.ffNew?.arrived || 0)} − ушло на МП ${nf0.format(r.ffNew?.toMp || 0)}`}>
                            {nf0.format(r.stockNow)}
                          </td>
                          <td style={{ ...td, textAlign: "right", color: r.incomingTotal ? C.ink : C.faint }}>
                            {r.incomingTotal ? nf0.format(r.incomingTotal) : "—"}{r.dupWarning && <span title="возможно задвоено" style={{ color: C.warn }}> ⚠</span>}
                          </td>
                          {r.cells.map((c) => (
                            <td key={c.orderDt} title={explainText(c)}
                              style={{ ...td, textAlign: "center", borderLeft: `1px solid ${soft("line", 40)}`, whiteSpace: "nowrap" }}>
                              {c.qty > 0 ? <b>{nf0.format(c.qty)}</b> : <span style={{ color: C.faint }}>0</span>}
                              {owner && c.qty > 0 && (
                                <button disabled={busy} onClick={() => place(r, c)} title="Поставить партию в производственный план"
                                  style={{ marginLeft: 6, fontSize: 11, padding: "1px 6px", borderRadius: 6, cursor: busy ? "default" : "pointer",
                                    border: `1px solid ${soft("accent", 50)}`, background: soft("accent", 12), color: C.ink }}>В план</button>
                              )}
                            </td>
                          ))}
                        </tr>,
                        ...(isOpen ? variants.map((v, vi) => (
                          <tr key={`${r.articleId}|${vi}`} style={{ color: C.muted, fontSize: 12 }}>
                            <td style={{ ...td, paddingLeft: 48 }}>{v.variant || "без размера"}</td>
                            <td style={td} /><td style={td} />
                            {r.cells.map((c) => (
                              <td key={c.orderDt} style={{ ...td, textAlign: "center", borderLeft: `1px solid ${soft("line", 40)}` }}>
                                {c.sizes?.[vi]?.qty ? nf0.format(c.sizes[vi].qty) : "—"}
                              </td>
                            ))}
                          </tr>
                        )) : []),
                      ];
                    })}
                    <tr style={{ fontWeight: 600 }}>
                      <td style={td}>Итого, шт</td><td style={td} /><td style={td} />
                      {(data.totals?.bySlot || []).map((q, i) => (
                        <td key={slots[i]?.orderDt || i} style={{ ...td, textAlign: "center", borderLeft: `1px solid ${soft("line", 40)}` }}>{nf0.format(q)}</td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            )}

          {rows.length === 0 && <div style={{ color: C.muted, marginTop: 10 }}>Нет моделей с планом продаж в горизонте.</div>}

          {unmatched.length > 0 && (
            <div style={{ marginTop: 14 }}>
              {warnBox("warn", <>
                <b>Не сопоставлено с моделями</b> (в расчёт не вошло — заведите модель или выберите её в позиции заказа):
                <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                  {unmatched.map((u, i) => <li key={i}>«{u.label}» — {nf0.format(u.qty)} шт ({u.source === "plan" ? "партия плана" : "заказ"})</li>)}
                </ul>
              </>)}
            </div>
          )}
          {p && <div style={{ color: C.faint, fontSize: 12, marginTop: 10 }}>Данные на {ddmm(data.today)}; шаг {p.cadence} дн, производство {p.prodDays} +
            доставка {p.deliveryDays} дн, запас {p.safetyDays} дн.</div>}
        </>
      )}
    </div>
  );
}
