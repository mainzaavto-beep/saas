"use client";
// «Справочник артикулов» (16.11.2026, переделка): главная строка — ВНУТРЕННИЙ АРТИКУЛ продавца (модель, размеры
// внутри). К нему привязаны фото, названия/артикулы у поставщиков (несколько поставщиков) и карточки WB/Ozon
// (несколько на площадке). По справочнику «Товары в закупке», план, график денег и «Потребность» собирают позиции
// заказов в один товар. Данные и запись — роут supplier-articles (owner/manager), правила — lib/purchaseItems.js.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { C, soft } from "@/lib/palette.js";
import { shrink } from "@/lib/photoShrink.js";
import { BADGES, STAGE_LABELS } from "@/lib/novelty.js";

// Метка модели (19.11.2026): «Разработка» / «Первый заказ» / «Боевой» — тем же расчётом, что в «Производственном плане».
const BADGE_TONE = { dev: "warn", first_order: "accent", live: "pos" };
import CatalogPicker from "../fin-purchases/[orderId]/CatalogPicker";
import ModelPicker from "../fin-purchases/[orderId]/ModelPicker";
import { ZoomThumb, bigPhotoUrl, modelFullPhoto } from "../PhotoZoom";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const inp = { padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, fontSize: 13 };
const btn = { ...inp, cursor: "pointer", background: "transparent" };
const td = { padding: "6px 8px", verticalAlign: "top" };
const chip = (tone) => ({ display: "inline-flex", alignItems: "center", gap: 4, margin: "0 6px 4px 0", padding: "2px 8px",
  borderRadius: 10, fontSize: 12, background: soft(tone, 18), whiteSpace: "nowrap" });
const EMPTY = { code: "", name: "", note: "" };

export default function SupplierArticlesPage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [add, setAdd] = useState(EMPTY);
  const [picking, setPicking] = useState(null);   // { id, platform } — привязка карточки
  const [attaching, setAttaching] = useState(null); // название из заказов → к существующей модели
  const fileRef = useRef(null);
  const photoFor = useRef(null);                   // id модели, для которой выбираем файл

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/supplier-articles`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setData(j); setErr("");
    } catch (e) {
      console.error("supplier-articles load", e);
      setErr(String(e.message || e));
    }
  }, [cabinetId]);
  useEffect(() => { load(); }, [load]);

  const items = useMemo(() => {
    const s = q.trim().toLowerCase();
    const all = data?.items || [];
    if (!s) return all;
    return all.filter((a) => [a.code, a.name, a.note, ...a.aliases.flatMap((x) => [x.code, x.supplier]),
      ...a.links.flatMap((k) => [k.nm_id, k.product_id, k.article, k.name, k.variant])]
      .some((v) => v != null && String(v).toLowerCase().includes(s)));
  }, [data, q]);

  const canEdit = !!data && data.role !== "viewer";
  // Названия у поставщиков и удаление модели — только владелец (16.11.2026): сотрудникам сервер их не отдаёт.
  const isOwner = data?.role === "owner";

  async function post(action, body) {
    setBusy(true);
    try {
      const r = await fetch(`/api/cabinets/${cabinetId}/supplier-articles`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...body }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      await load();
      return j;
    } catch (e) {
      console.error(`supplier-articles ${action}`, e);
      alert(`Не сохранилось: ${e.message || e}`);
      await load();
      return null;
    } finally { setBusy(false); }
  }

  async function create(e, novelty = false) {
    e?.preventDefault();
    if (!add.code.trim()) return;
    if (await post("create", novelty ? { ...add, novelty: true } : add)) setAdd(EMPTY);
  }
  function choosePhoto(id) { photoFor.current = id; fileRef.current?.click(); }
  async function onFile(e) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f || !photoFor.current) return;
    // Плашка 200 px — для списков и Excel; крупное 1600 px — для просмотра по клику (миграция 095).
    try { await post("photo_set", { id: photoFor.current, photo: await shrink(f), photo_full: await shrink(f, 1600, 0.85) }); }
    catch (er) { console.error("photo shrink", er); alert(String(er.message || er)); }
  }
  function addAlias(a) {
    const code = prompt(`Название или артикул модели «${a.code}» у поставщика (как пишут в заказе)`, "");
    if (!code?.trim()) return;
    const supplier = prompt("Поставщик (можно оставить пустым)", data?.suppliers?.length === 1 ? data.suppliers[0] : "");
    if (supplier == null) return;
    post("alias_add", { id: a.id, code, supplier });
  }
  function createFromOrder(u) {
    const code = prompt(`Внутренний артикул для «${u.label}»`, "");
    if (!code?.trim()) return;
    post("create", { code, alias: { code: u.label, supplier: u.suppliers?.[0] || "" } });
  }

  const cell = (a, k, w, placeholder, bold) => (
    <input key={`${a.id}:${k}:${a[k] ?? ""}`} defaultValue={a[k] ?? ""} disabled={!canEdit || busy} placeholder={placeholder}
      style={{ ...inp, padding: "4px 8px", width: w, fontWeight: bold ? 600 : 400 }}
      onBlur={(e) => { if (e.target.value !== String(a[k] ?? "")) post("update", { id: a.id, [k]: e.target.value }); }} />
  );
  const linkLabel = (k) => (k.platform === "wb" ? `${k.nm_id}` : `${k.article || k.product_id}`);
  const links = (a, platform) => (
    <td style={{ ...td, position: "relative" }}>
      {a.links.filter((k) => k.platform === platform).map((k) => (
        <span key={k.id} title={k.name || ""} style={chip(platform === "wb" ? "pink" : "blue")}>
          {k.photo && <ZoomThumb src={k.photo} full={bigPhotoUrl(k.photo)} size={18} style={{ borderRadius: 3 }}
            caption={`${platform === "wb" ? "WB" : "Ozon"} ${linkLabel(k)}${k.name ? ` · ${k.name}` : ""}`} />}
          {linkLabel(k)}{k.variant ? ` · ${k.variant}` : ""}
          {canEdit && <span title="Отвязать" style={{ cursor: "pointer", color: C.muted }}
            onClick={() => !busy && confirm(`Отвязать ${platform === "wb" ? "WB" : "Ozon"} ${linkLabel(k)} от «${a.code}»?`) && post("link_delete", { link_id: k.id })}>✕</span>}
        </span>
      ))}
      {canEdit && <span style={{ color: C.accent, cursor: "pointer", fontSize: 12 }} onClick={() => setPicking({ id: a.id, platform })}>＋</span>}
      {picking?.id === a.id && picking.platform === platform && (
        <div style={{ position: "absolute", zIndex: 5, top: "100%", left: 0 }}>
          <CatalogPicker cabinetId={cabinetId} onCancel={() => setPicking(null)}
            onPick={async (p) => {
              setPicking(null);
              const variant = prompt("Размер у этой карточки (пусто — все размеры)", "");
              if (variant == null) return;
              const r = await post("link_add", { id: a.id, platform: p.platform, nm_id: p.nm_id, product_id: p.product_id, variant });
              if (r?.duplicate) alert("Эта карточка уже привязана.");
            }} />
        </div>
      )}
    </td>
  );

  return (
    <div style={{ fontFamily: FONT, color: C.ink, padding: "20px 28px" }}>
      <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: "none" }} onChange={onFile} />
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>Справочник артикулов</h1>
      <div style={{ color: C.muted, fontSize: 13, marginBottom: 14, maxWidth: 900 }}>
        Внутренний артикул — ваша модель товара (размеры внутри). К нему привязываются фото, названия у поставщиков (как товар записан
        в заказах) и карточки WB и Ozon. В заказе закупки модель можно выбрать из списка или написать название поставщика — позиции
        соберутся в один товар в «Товарах в закупке», плане и графике денег.
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск: артикул, название, поставщик, nm_id" style={{ ...inp, minWidth: 280 }} />
        {isOwner && <a href={`/api/cabinets/${cabinetId}/supplier-articles?format=xlsx`} download
          title="Все модели с фото, поставщиками и заказанным по размерам" style={{ ...btn, color: C.ink, textDecoration: "none" }}>⬇ Скачать в Excel</a>}
        <a href={`/cabinets/${cabinetId}/purchase-items`} style={{ marginLeft: "auto", color: C.accent, fontSize: 13, textDecoration: "none" }}>📦 Товары в закупке</a>
      </div>

      {err && <div style={{ color: C.neg, marginBottom: 12 }}>Ошибка: {err}</div>}
      {!data && !err && <div style={{ color: C.muted }}>Загрузка…</div>}

      {data && (
        <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr style={{ color: C.muted, textAlign: "left", borderBottom: `1px solid ${C.line}` }}>
            <th style={td}>Внутренний артикул</th><th style={td}>Фото</th><th style={td}>Название</th>
            <th style={td}>У поставщиков</th><th style={td}>WB</th><th style={td}>Ozon</th>
            <th style={{ ...td, textAlign: "right" }}>В заказах</th><th />
          </tr></thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id} style={{ borderBottom: `1px solid ${soft("line", 50)}` }}>
                <td style={td}>
                  {cell(a, "code", 140, "", true)}
                  <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 3, fontSize: 11 }}>
                    {a.badge && <span title={a.badge === "dev" && a.stage ? `${a.stage.roundNo ? `круг ${a.stage.roundNo} · ` : ""}${STAGE_LABELS[a.stage.state]}` : ""}
                      style={{ padding: "0 6px", borderRadius: 6, whiteSpace: "nowrap", background: soft(BADGE_TONE[a.badge], 22) }}>{BADGES[a.badge]}</span>}
                    {isOwner && (a.dev_started_at
                      ? <span style={{ color: C.muted, cursor: "pointer" }} title="Этапы образца перестанут показываться (не удаляются)"
                          onClick={() => !busy && post("dev_clear", { id: a.id })}>убрать из новинок</span>
                      : <span style={{ color: C.accent, cursor: "pointer" }} title="Отслеживать круги образца в «Производственном плане»"
                          onClick={() => !busy && post("dev_set", { id: a.id })}>сделать новинкой</span>)}
                  </div>
                </td>
                <td style={td}>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    {a.photo ? (
                      <ZoomThumb src={a.photo} full={a.has_full ? modelFullPhoto(cabinetId, a.id) : null} size={44} style={{ borderRadius: 6 }}
                        caption={`${a.code}${a.name ? ` · ${a.name}` : ""}${a.has_full ? "" : " · фото загружено мелким: для чёткого вида загрузите его заново (⟳)"}`} />
                    ) : (
                      <div onClick={() => canEdit && !busy && choosePhoto(a.id)} title={canEdit ? "Загрузить фото" : ""}
                        style={{ width: 44, height: 44, borderRadius: 6, border: `1px dashed ${C.line}`, display: "flex", alignItems: "center",
                          justifyContent: "center", cursor: canEdit ? "pointer" : "default", color: C.muted, fontSize: 18 }}>{canEdit ? "＋" : "—"}</div>
                    )}
                    {a.photo && canEdit && <span style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
                      <span title="Заменить фото" style={{ cursor: "pointer", color: C.muted }} onClick={() => !busy && choosePhoto(a.id)}>⟳</span>
                      <span title="Удалить фото" style={{ cursor: "pointer", color: C.muted }}
                        onClick={() => !busy && confirm("Удалить фото модели?") && post("photo_clear", { id: a.id })}>✕</span>
                    </span>}
                  </div>
                </td>
                <td style={td}>{cell(a, "name", 200, "—")}</td>
                <td style={td}>
                  {!isOwner && <span style={{ color: C.muted, fontSize: 12 }}>🔒 видят владельцы</span>}
                  {a.aliases.map((x) => (
                    <span key={x.id} style={chip("accent")}>
                      {x.supplier && <span style={{ color: C.muted }}>{x.supplier} —</span>}{x.code}
                      {isOwner && <span title="Убрать" style={{ cursor: "pointer", color: C.muted }}
                        onClick={() => !busy && confirm(`Убрать «${x.code}» у модели «${a.code}»?`) && post("alias_delete", { alias_id: x.id })}>✕</span>}
                    </span>
                  ))}
                  {isOwner && <span style={{ color: C.accent, cursor: "pointer", fontSize: 12 }} onClick={() => addAlias(a)}>＋</span>}
                </td>
                {links(a, "wb")}
                {links(a, "ozon")}
                <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>
                  {a.usage.lines ? <>{nf0.format(a.usage.qty)} шт<div style={{ color: C.muted, fontSize: 12 }}>позиций {a.usage.lines} · заказов {a.usage.orders}</div></>
                    : <span style={{ color: C.muted }}>—</span>}
                </td>
                <td style={{ ...td, whiteSpace: "nowrap" }}>
                  {isOwner && <button title="Убрать из справочника" style={{ ...btn, padding: "3px 8px" }} disabled={busy}
                    onClick={() => confirm(`Убрать модель «${a.code}» из справочника? Заказы и их позиции не изменятся, названия у поставщиков освободятся.`) && post("delete", { id: a.id })}>✕</button>}
                </td>
              </tr>
            ))}
            {!items.length && (
              <tr><td colSpan={8} style={{ ...td, color: C.muted }}>{data.items.length ? "Ничего не найдено." : "Справочник пуст — добавьте первую модель ниже."}</td></tr>
            )}
            {canEdit && (
              <tr>
                <td style={td}><input value={add.code} onChange={(e) => setAdd({ ...add, code: e.target.value })} placeholder="Внутренний артикул" style={{ ...inp, width: 140 }}
                  onKeyDown={(e) => e.key === "Enter" && create(e)} /></td>
                <td style={td} />
                <td style={td}><input value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} placeholder="Название модели" style={{ ...inp, width: 200 }}
                  onKeyDown={(e) => e.key === "Enter" && create(e)} /></td>
                <td style={td} colSpan={5}>
                  <button style={{ ...btn, borderColor: C.accent }} disabled={busy || !add.code.trim()} onClick={create}>+ Модель</button>
                  {isOwner && <button style={{ ...btn, borderColor: C.warn, marginLeft: 6 }} disabled={busy || !add.code.trim()}
                    title="Модель в разработке: круги образца ведутся в «Производственном плане»" onClick={(e) => create(e, true)}>+ Новинка</button>}
                  <span style={{ color: C.muted, fontSize: 12, marginLeft: 8 }}>фото, поставщики и карточки — после добавления</span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      )}

      {data && data.unbound?.length > 0 && (
        <section style={{ marginTop: 26 }}>
          <h2 style={{ fontSize: 16, margin: "0 0 4px" }}>Из заказов, ещё нет в справочнике ({data.unbound.length})</h2>
          <div style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>
            Названия позиций заказов, которые не нашли свою модель. «Создать модель» заведёт внутренний артикул и запишет это название
            в его поставщиков; «К модели…» добавит название к уже существующей модели.
          </div>
          <table style={{ borderCollapse: "collapse", fontSize: 13, minWidth: 620 }}>
            <thead><tr style={{ color: C.muted, textAlign: "left", borderBottom: `1px solid ${C.line}` }}>
              <th style={td}>Название в заказе</th><th style={td}>Поставщик</th><th style={{ ...td, textAlign: "right" }}>Позиций</th>
              <th style={{ ...td, textAlign: "right" }}>Штук</th><th />
            </tr></thead>
            <tbody>
              {data.unbound.map((u) => (
                <tr key={u.label} style={{ borderBottom: `1px solid ${soft("line", 50)}` }}>
                  <td style={td}><b>{u.label}</b></td>
                  <td style={{ ...td, color: C.muted }}>{(u.suppliers || []).join(", ") || "—"}</td>
                  <td style={{ ...td, textAlign: "right" }}>{nf0.format(u.lines)}</td>
                  <td style={{ ...td, textAlign: "right" }}>{nf0.format(u.qty)}</td>
                  <td style={{ ...td, whiteSpace: "nowrap", position: "relative" }}>
                    {canEdit && <button style={{ ...btn, padding: "3px 8px" }} disabled={busy} onClick={() => createFromOrder(u)}>Создать модель</button>}
                    {canEdit && data.items.length > 0 && <button style={{ ...btn, padding: "3px 8px", marginLeft: 4 }} disabled={busy}
                      onClick={() => setAttaching(u.label)}>К модели…</button>}
                    {attaching === u.label && (
                      <div style={{ position: "absolute", zIndex: 5, top: "100%", right: 0 }}>
                        <ModelPicker models={data.items} onCancel={() => setAttaching(null)}
                          onPick={(m) => { setAttaching(null); post("alias_add", { id: m.id, code: u.label, supplier: u.suppliers?.[0] || "" }); }} />
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
