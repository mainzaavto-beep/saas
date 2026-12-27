"use client";
import { C, soft } from "@/lib/palette.js";
import { useEffect, useMemo, useState } from "react";
import CatalogPicker from "./CatalogPicker";
import ModelPicker, { filterModels } from "./ModelPicker";
import { ZoomThumb, bigPhotoUrl, modelFullPhoto } from "../../PhotoZoom";
import { inp, btn } from "./styles";
import { lineDates, articleMatcher, normLabel, PROD_DAYS_DEFAULT, DELIVERY_DAYS_DEFAULT, LINE_STAGES, autoStage, ITEM_STATUS_LABELS, ITEM_STATUS_TONE } from "@/lib/purchaseItems.js";

const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const EMPTY = { label: "", variant: "", qty: "", price_cny: "", weight_kg: "" };

// Позиции заказа: товар (артикул WB/Ozon или текст), вариант, кол-во, цена ¥, вес; себестоимость — из calc.
export default function OrderLines({ cabinetId, d, post, busy, canEdit, isOwner }) {
  // Состав позиций (текст, модель, артикул, цена, добавить/копировать/удалить) ведут владельцы (16.11.2026):
  // сотрудник видит текст позиции замаскированным (модель или «Товар без модели»), правит этапы, даты, кол-во.
  const canLine = canEdit && isOwner;
  const [add, setAdd] = useState(EMPTY);
  const [pick, setPick] = useState(null);      // выбранный артикул для новой строки
  const [picking, setPicking] = useState(null); // 'new' | line id
  const [bulk, setBulk] = useState({ prod_dt: "", delivery_dt: "" }); // даты сразу всем позициям
  const [models, setModels] = useState(null);  // справочник моделей (внутренний артикул), для выбора и меток
  const [model, setModel] = useState(null);    // выбранная модель для новой строки
  const [modeling, setModeling] = useState(null); // 'new' | line id — открыт выбор модели
  const [sug, setSug] = useState({ open: false, i: 0 }); // подсказки моделей при вводе названия новой позиции
  const calcBy = new Map(d.calc.lines.map((l) => [l.id, l]));

  useEffect(() => {
    let live = true;
    fetch(`/api/cabinets/${cabinetId}/supplier-articles`).then((r) => r.json())
      .then((j) => { if (live) setModels(j.items || []); })
      .catch((e) => { console.error("supplier-articles", e); if (live) setModels([]); });
    return () => { live = false; };
  }, [cabinetId]);
  const byId = useMemo(() => new Map((models || []).map((m) => [Number(m.id), m])), [models]);
  const match = useMemo(() => articleMatcher(models || []), [models]);
  const suggestions = useMemo(() => (add.label.trim() ? filterModels(models, add.label, 12) : []), [models, add.label]);
  // Текст позиции для выбранной модели: название у поставщика этого заказа, иначе внутренний артикул.
  const labelFor = (m) => (m.aliases || []).find((a) => a.supplier && normLabel(a.supplier) === normLabel(d.order.supplier))?.code || m.code;

  // Выбор модели из подсказки: модель ставится на позицию, текст — название у поставщика этого заказа либо артикул.
  const pickSuggestion = (m) => { setModel(m); setAdd((a) => ({ ...a, label: labelFor(m) })); setSug({ open: false, i: 0 }); };
  const onLabelKey = (e) => {
    const open = sug.open && suggestions.length > 0;
    if (e.key === "ArrowDown" && open) { e.preventDefault(); setSug({ open: true, i: (sug.i + 1) % suggestions.length }); }
    else if (e.key === "ArrowUp" && open) { e.preventDefault(); setSug({ open: true, i: (sug.i - 1 + suggestions.length) % suggestions.length }); }
    else if (e.key === "Enter" && open) { e.preventDefault(); pickSuggestion(suggestions[sug.i] || suggestions[0]); }
    else if (e.key === "Escape") setSug({ open: false, i: 0 });
  };

  async function addLine() {
    const body = { ...add, label: add.label || pick?.label || (model ? labelFor(model) : ""), platform: pick?.platform || null,
      nm_id: pick?.nm_id, product_id: pick?.product_id, article_id: model?.id || null };
    if (await post("line_add", body)) { setAdd(EMPTY); setPick(null); setModel(null); }
  }
  // Метка модели у позиции: выбрана из списка (можно снять) либо найдена по названию/карточке (подсказка).
  const lineModel = (l) => (l.article_id ? byId.get(Number(l.article_id)) : null) || match(l);
  const modelName = (m) => m.name && <span style={{ color: C.ink, fontWeight: 400 }}> · {m.name}</span>;
  // Фото позиции (21.12.2026): фото модели справочника, иначе карточки WB/Ozon; по клику — крупно.
  const thumb = (m, cardPhoto, caption) => {
    const src = m?.photo || cardPhoto;
    if (!src) return <span style={{ width: 40, height: 40, borderRadius: 4, background: soft("line", 40), flex: "none" }} />;
    const full = m?.photo ? (m.has_full ? modelFullPhoto(cabinetId, m.id) : null) : bigPhotoUrl(cardPhoto);
    return <ZoomThumb src={src} full={full} size={40} caption={caption} style={{ flex: "none" }} />;
  };
  const modelTag = (l) => {
    const chosen = l.article_id ? byId.get(Number(l.article_id)) : null;
    const found = chosen || match(l);
    const open = () => canLine && setModeling(l.id);
    return (
      <span style={{ fontSize: 12 }}>
        {chosen ? (
          <span title="модель выбрана из справочника" style={{ color: C.accent, fontWeight: 600, cursor: canLine ? "pointer" : "default" }} onClick={open}>◆ {chosen.code}{modelName(chosen)}</span>
        ) : found ? (
          <span title="модель найдена по названию или карточке — нажмите, чтобы выбрать явно" style={{ color: C.muted, cursor: canLine ? "pointer" : "default" }} onClick={open}>≈ {found.code}{modelName(found)}</span>
        ) : models ? (
          <span style={{ color: C.muted, cursor: canLine ? "pointer" : "default" }} onClick={open}>＋ модель</span>
        ) : null}
        {chosen && canLine && <span title="не из справочника — сопоставлять по названию" style={{ color: C.muted, cursor: "pointer", marginLeft: 4 }}
          onClick={() => post("line_update", { id: l.id, article_id: null })}>×</span>}
      </span>
    );
  };
  const cell = (l, k, w = 70, type = "text") => (
    <input key={`${k}:${l[k] ?? ""}`} type={type} defaultValue={l[k] ?? ""} disabled={!canEdit || busy} style={{ ...inp, width: w, textAlign: type === "number" ? "right" : "left" }}
      onBlur={(e) => { if (e.target.value !== String(l[k] ?? "")) post("line_update", { id: l.id, [k]: e.target.value }); }} />
  );

  // Ориентировочная дата позиции: своя либо расчётная (заказ + 30 дн производство, + 25 дн доставка) — расчётная
  // показана серым и в БД не пишется; стёрли свою → вернулась расчётная.
  const dateCell = (l, k, value, isDefault) => (
    <input key={`${k}:${value ?? ""}`} type="date" defaultValue={value ?? ""} disabled={!canEdit || busy}
      title={isDefault ? "расчётная дата — поставьте свою, если знаете точнее" : "своя дата — сотрите, чтобы вернуть расчётную"}
      style={{ ...inp, width: 128, color: isDefault ? C.muted : C.ink }}
      onBlur={(e) => {
        const v = e.target.value || null;
        if (v === (value ?? null) && (v == null || isDefault)) return;      // расчётную не трогали
        if (v === (l[k] ?? null)) { if (!v) e.target.value = value ?? ""; return; } // своя не изменилась (стёрли расчётную — вернули)
        post("line_update", { id: l.id, [k]: v });
      }} />
  );
  // Этап неотправленного остатка (как на «Товарах в закупке»): пусто = по статусу заказа.
  const auto = autoStage(d.order.status);
  const stageCell = (l, c) => {
    const rest = (Number(l.qty) || 0) - (c.shipped || 0);
    if (rest <= 0) return <span style={{ color: C.muted, fontSize: 12 }}>всё отправлено</span>;
    if (!auto) return <span style={{ color: C.muted, fontSize: 12 }}>заказ закрыт</span>;
    const cur = LINE_STAGES.includes(l.stage) ? l.stage : auto;
    const sel = (
      <select value={LINE_STAGES.includes(l.stage) ? l.stage : ""} disabled={!canEdit || busy}
        onChange={(e) => post("line_update", { id: l.id, stage: e.target.value || null })}
        style={{ ...inp, padding: "3px 6px", fontSize: 12, background: soft(ITEM_STATUS_TONE[cur] || "muted", 20) }}>
        <option value="">{ITEM_STATUS_LABELS[auto] || "—"} (по заказу)</option>
        {LINE_STAGES.map((st) => <option key={st} value={st}>{ITEM_STATUS_LABELS[st]}</option>)}
      </select>
    );
    return <span style={{ whiteSpace: "nowrap" }}>{sel}{c.shipped > 0 && <span style={{ fontSize: 11, color: C.muted }}> · {rest} шт</span>}</span>;
  };
  async function bulkDates() {
    if (!bulk.prod_dt && !bulk.delivery_dt) return;
    if (!confirm(`Поставить эти даты всем позициям заказа (${d.lines.length})? Даты, введённые у отдельных позиций, заменятся.`)) return;
    const body = {};
    if (bulk.prod_dt) body.prod_dt = bulk.prod_dt;
    if (bulk.delivery_dt) body.delivery_dt = bulk.delivery_dt;
    if (await post("lines_dates", body)) setBulk({ prod_dt: "", delivery_dt: "" });
  }

  return (
    <section style={{ marginBottom: 22 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", margin: "0 0 8px" }}>
        <h2 style={{ fontSize: 16, margin: 0 }}>Позиции</h2>
        <span style={{ color: C.muted, fontSize: 12 }}>
          сроки по умолчанию: производство {PROD_DAYS_DEFAULT} дн от даты заказа, доставка ещё {DELIVERY_DAYS_DEFAULT} дн
        </span>
        {canEdit && d.lines.length > 0 && (
          <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.muted }}>
            всем позициям: произв. до
            <input type="date" value={bulk.prod_dt} onChange={(e) => setBulk({ ...bulk, prod_dt: e.target.value })} style={{ ...inp, width: 128 }} />
            доставка
            <input type="date" value={bulk.delivery_dt} onChange={(e) => setBulk({ ...bulk, delivery_dt: e.target.value })} style={{ ...inp, width: 128 }} />
            <button style={btn} disabled={busy || (!bulk.prod_dt && !bulk.delivery_dt)} onClick={bulkDates}>Применить</button>
          </span>
        )}
      </div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead><tr style={{ color: C.muted, textAlign: "left", borderBottom: `1px solid ${C.line}` }}>
          <th style={{ padding: 6 }}>Товар</th><th style={{ padding: 6 }}>Вариант</th>
          <th style={{ padding: 6, textAlign: "right" }}>Кол-во</th><th style={{ padding: 6, textAlign: "right" }}>Цена ¥</th>
          <th style={{ padding: 6, textAlign: "right" }}>Вес ед., кг</th>
          <th style={{ padding: 6 }} title="Этап ещё не отправленных штук (отправленные — в блоке «Отправки»)">Этап</th>
          <th style={{ padding: 6 }} title="Ориентировочный срок окончания производства">Произв. до</th>
          <th style={{ padding: 6 }} title="Примерная дата доставки">Доставка ≈</th>
          <th style={{ padding: 6, textAlign: "right" }}>Сумма ¥</th>
          <th style={{ padding: 6, textAlign: "right" }}>Себест. ₽/шт</th><th style={{ padding: 6, textAlign: "right" }}>Отпр. / принято</th><th />
        </tr></thead>
        <tbody>
          {d.lines.map((l) => {
            const c = calcBy.get(Number(l.id)) || {};
            const dt = lineDates(d.order, l);
            const tip = `товар ${nf2.format(c.goodsUnit || 0)} + прочее ${nf2.format(c.otherUnit || 0)} + логистика ${c.logisticsUnit == null ? "ещё не известна" : nf2.format(c.logisticsUnit)}`;
            return (
              <tr key={l.id} style={{ borderBottom: `1px solid ${soft("line", 50)}` }}>
                <td style={{ padding: 6, position: "relative" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                    {thumb(lineModel(l), l.photo, [lineModel(l)?.code, lineModel(l)?.name || l.label, l.variant].filter(Boolean).join(" · "))}
                    <div>
                      <div style={{ whiteSpace: "nowrap" }}>
                        {canLine ? cell(l, "label", 220) : <span style={{ display: "inline-block", minWidth: 220 }}>{l.label}</span>}
                        <span style={{ color: C.muted, marginLeft: 6, cursor: canLine ? "pointer" : "default" }} onClick={() => canLine && setPicking(l.id)}>
                          {l.platform === "wb" ? `WB ${l.nm_id}` : l.platform === "ozon" ? `Ozon ${l.article || l.product_id}` : "＋ артикул"}
                        </span>
                      </div>
                      <div style={{ marginTop: 3 }}>{modelTag(l)}</div>
                    </div>
                  </div>
                  {modeling === l.id && (
                    <div style={{ position: "absolute", zIndex: 6, top: "100%", left: 0 }}>
                      <ModelPicker models={models} onCancel={() => setModeling(null)}
                        onPick={async (m) => { if (await post("line_update", { id: l.id, article_id: m.id, label: l.label || labelFor(m) })) setModeling(null); }} />
                    </div>
                  )}
                  {picking === l.id && (
                    <div style={{ position: "absolute", zIndex: 5, top: "100%", left: 0 }}>
                      <CatalogPicker cabinetId={cabinetId} onCancel={() => setPicking(null)}
                        onPick={async (p) => { if (await post("line_update", { id: l.id, platform: p.platform, nm_id: p.nm_id, product_id: p.product_id, label: l.label })) setPicking(null); }} />
                    </div>
                  )}
                </td>
                <td style={{ padding: 6 }}>{cell(l, "variant", 80)}</td>
                <td style={{ padding: 6, textAlign: "right" }}>{cell(l, "qty", 70, "number")}</td>
                <td style={{ padding: 6, textAlign: "right" }}>{canLine ? cell(l, "price_cny", 80) : nf2.format(l.price_cny || 0)}</td>
                <td style={{ padding: 6, textAlign: "right" }}>{cell(l, "weight_kg", 70)}</td>
                <td style={{ padding: 6 }}>{stageCell(l, c)}</td>
                <td style={{ padding: 6 }}>{dateCell(l, "prod_dt", dt.prodDt, dt.prodDefault)}</td>
                <td style={{ padding: 6 }}>{dateCell(l, "delivery_dt", dt.deliveryDt, dt.deliveryDefault)}</td>
                <td style={{ padding: 6, textAlign: "right" }}>{nf2.format(c.sumCny || 0)}</td>
                <td style={{ padding: 6, textAlign: "right" }} title={tip}>
                  <b>{nf0.format(c.unitCost || 0)}</b>{c.logisticsUnit == null && <div style={{ color: C.muted, fontSize: 11 }}>без логистики</div>}
                </td>
                <td style={{ padding: 6, textAlign: "right" }}>
                  {nf0.format(c.shipped || 0)} / {nf0.format(c.accepted || 0)}
                  {c.shortage > 0 && <div style={{ color: C.neg, fontSize: 11 }}>недостача {c.shortage} · {nf0.format(c.shortageRub)} ₽</div>}
                  {c.surplus > 0 && <div style={{ color: C.muted, fontSize: 11 }}>излишек {c.surplus}</div>}
                </td>
                <td style={{ padding: 6, whiteSpace: "nowrap" }}>
                  {canLine && <button title="Ещё размер/цвет" style={btn} disabled={busy}
                    onClick={() => { const v = prompt("Вариант (размер/цвет) новой строки", ""); if (v != null) post("line_copy", { id: l.id, variant: v }); }}>⧉</button>}
                  {canLine && <button title="Удалить" style={{ ...btn, marginLeft: 4 }} disabled={busy}
                    onClick={() => confirm(`Удалить «${l.label}»?`) && post("line_delete", { id: l.id })}>✕</button>}
                </td>
              </tr>
            );
          })}
          {canLine && (
            <tr>
              <td style={{ padding: 6, position: "relative" }}>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  {thumb(model, pick?.photo, [model?.code, model?.name || pick?.label].filter(Boolean).join(" · "))}
                  <div>
                    <div style={{ position: "relative" }}>
                    <input value={add.label} autoComplete="off"
                      onChange={(e) => { setAdd({ ...add, label: e.target.value }); setSug({ open: true, i: 0 }); }}
                      onFocus={() => setSug({ open: true, i: 0 })} onBlur={() => setSug({ open: false, i: 0 })} onKeyDown={onLabelKey}
                      placeholder={model ? labelFor(model) : pick ? pick.label : "Начните писать артикул или название"} style={{ ...inp, width: 220 }} />
                    {sug.open && add.label.trim() && models && (
                      <div style={{ position: "absolute", zIndex: 7, top: "100%", left: 0, marginTop: 2, minWidth: 360, maxHeight: 320, overflowY: "auto",
                        background: C.surface, border: `1px solid ${C.line}`, borderRadius: 8, boxShadow: "0 6px 18px rgba(0,0,0,.25)" }}>
                        {!suggestions.length && <div style={{ color: C.muted, fontSize: 12, padding: "6px 8px" }}>
                          Нет в справочнике — позиция запишется текстом</div>}
                        {suggestions.map((m, i) => (
                          <div key={m.id} onMouseDown={(e) => { e.preventDefault(); pickSuggestion(m); }} onMouseEnter={() => setSug({ open: true, i })}
                            style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 8px", cursor: "pointer", fontSize: 13,
                              background: i === sug.i ? soft("accent", 18) : "transparent" }}>
                            {m.photo ? <img src={m.photo} alt="" style={{ width: 32, height: 32, objectFit: "cover", borderRadius: 4, flex: "none" }} />
                              : <span style={{ width: 32, height: 32, borderRadius: 4, background: soft("line", 40), flex: "none" }} />}
                            <span><b>{m.code}</b>{m.name && <span> · {m.name}</span>}
                              {m.aliases?.length > 0 && <span style={{ color: C.muted, fontSize: 12 }}> · {m.aliases.map((a) => a.code).join(", ")}</span>}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    </div>
                    <div style={{ marginTop: 3, fontSize: 12 }}>
                      <span style={{ color: C.accent, cursor: "pointer", fontWeight: model ? 600 : 400 }} onClick={() => setModeling("new")}>
                        {model ? <>◆ {model.code}{modelName(model)}</> : "＋ модель"}</span>
                      {model && <span title="убрать модель" style={{ color: C.muted, cursor: "pointer", marginLeft: 4 }} onClick={() => setModel(null)}>×</span>}
                      <span style={{ color: C.accent, marginLeft: 8, cursor: "pointer" }} onClick={() => setPicking("new")}>{pick ? `${pick.platform === "wb" ? "WB" : "Ozon"} ✓` : "＋ артикул"}</span>
                    </div>
                  </div>
                </div>
                {modeling === "new" && (
                  <div style={{ position: "absolute", zIndex: 6, top: "100%", left: 0 }}>
                    <ModelPicker models={models} onCancel={() => setModeling(null)} onPick={(m) => { setModel(m); setModeling(null); }} />
                  </div>
                )}
                {picking === "new" && (
                  <div style={{ position: "absolute", zIndex: 5, top: "100%", left: 0 }}>
                    <CatalogPicker cabinetId={cabinetId} onCancel={() => setPicking(null)} onPick={(p) => { setPick(p); setPicking(null); }} />
                  </div>
                )}
              </td>
              <td style={{ padding: 6 }}><input value={add.variant} onChange={(e) => setAdd({ ...add, variant: e.target.value })} style={{ ...inp, width: 80 }} /></td>
              <td style={{ padding: 6, textAlign: "right" }}><input type="number" value={add.qty} onChange={(e) => setAdd({ ...add, qty: e.target.value })} style={{ ...inp, width: 70 }} /></td>
              <td style={{ padding: 6, textAlign: "right" }}><input value={add.price_cny} onChange={(e) => setAdd({ ...add, price_cny: e.target.value })} style={{ ...inp, width: 80 }} /></td>
              <td style={{ padding: 6, textAlign: "right" }}><input value={add.weight_kg} onChange={(e) => setAdd({ ...add, weight_kg: e.target.value })} style={{ ...inp, width: 70 }} /></td>
              <td colSpan={7} style={{ padding: 6 }}><button style={{ ...btn, borderColor: C.accent }} disabled={busy} onClick={addLine}>+ Позиция</button></td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
