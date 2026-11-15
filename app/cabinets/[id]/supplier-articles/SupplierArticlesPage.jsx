"use client";
// «Справочник артикулов» (15.11.2026): у поставщика артикул один, у нас на WB/Ozon их может быть несколько —
// привязка здесь. По справочнику «Товары в закупке» собирают позиции разных заказов в один товар.
// Данные и запись — роут supplier-articles (owner/manager), правила — lib/purchaseItems.js.
import { useCallback, useEffect, useMemo, useState } from "react";
import { C, soft } from "@/lib/palette.js";
import CatalogPicker from "../fin-purchases/[orderId]/CatalogPicker";

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const inp = { padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.ink, fontSize: 13 };
const btn = { ...inp, cursor: "pointer", background: "transparent" };
const td = { padding: "6px 8px", verticalAlign: "top" };
const EMPTY = { code: "", supplier: "", name: "", note: "" };

export default function SupplierArticlesPage({ cabinetId }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [add, setAdd] = useState(EMPTY);
  const [picking, setPicking] = useState(null); // id артикула, к которому привязываем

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
    return all.filter((a) => [a.code, a.supplier, a.name, a.note,
      ...a.links.flatMap((k) => [k.nm_id, k.product_id, k.article, k.name, k.variant])]
      .some((v) => v != null && String(v).toLowerCase().includes(s)));
  }, [data, q]);

  const canEdit = !!data && data.role !== "viewer";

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

  async function create(e) {
    e?.preventDefault();
    if (!add.code.trim()) return;
    if (await post("create", add)) setAdd(EMPTY);
  }
  const cell = (a, k, w, placeholder) => (
    <input key={`${a.id}:${k}:${a[k] ?? ""}`} defaultValue={a[k] ?? ""} disabled={!canEdit || busy} placeholder={placeholder}
      style={{ ...inp, padding: "4px 8px", width: w }}
      onBlur={(e) => { if (e.target.value !== String(a[k] ?? "")) post("update", { id: a.id, [k]: e.target.value }); }} />
  );
  const linkLabel = (k) => (k.platform === "wb" ? `WB ${k.nm_id}` : `Ozon ${k.article || k.product_id}`);

  return (
    <div style={{ fontFamily: FONT, color: C.ink, padding: "20px 28px" }}>
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>Справочник артикулов</h1>
      <div style={{ color: C.muted, fontSize: 13, marginBottom: 14, maxWidth: 900 }}>
        Артикул поставщика — один, наших артикулов на площадках может быть несколько (WB, Ozon, дубли карточек). Привяжите их здесь —
        и в «Товарах в закупке» позиции разных заказов соберутся в один товар: по названию позиции, совпадающему с артикулом
        поставщика, либо по артикулу площадки, выбранному в позиции заказа.
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск: артикул, поставщик, название" style={{ ...inp, minWidth: 260 }} />
        <a href={`/cabinets/${cabinetId}/purchase-items`} style={{ marginLeft: "auto", color: C.accent, fontSize: 13, textDecoration: "none" }}>📦 Товары в закупке</a>
      </div>

      {err && <div style={{ color: C.neg, marginBottom: 12 }}>Ошибка: {err}</div>}
      {!data && !err && <div style={{ color: C.muted }}>Загрузка…</div>}

      {data && (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr style={{ color: C.muted, textAlign: "left", borderBottom: `1px solid ${C.line}` }}>
            <th style={td}>Артикул поставщика</th><th style={td}>Поставщик</th><th style={td}>Название</th>
            <th style={td}>Наши артикулы на площадках</th><th style={{ ...td, textAlign: "right" }}>В заказах</th><th />
          </tr></thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id} style={{ borderBottom: `1px solid ${soft("line", 50)}` }}>
                <td style={td}>{cell(a, "code", 170)}</td>
                <td style={td}>{cell(a, "supplier", 150, "—")}</td>
                <td style={td}>{cell(a, "name", 220, "—")}</td>
                <td style={{ ...td, position: "relative" }}>
                  {a.links.map((k) => (
                    <span key={k.id} title={k.name || ""} style={{ display: "inline-flex", alignItems: "center", gap: 4, margin: "0 6px 4px 0", padding: "2px 8px",
                      borderRadius: 10, fontSize: 12, background: soft(k.platform === "wb" ? "pink" : "blue", 18), whiteSpace: "nowrap" }}>
                      {k.photo && <img src={k.photo} alt="" style={{ width: 18, height: 18, objectFit: "cover", borderRadius: 3 }} />}
                      {linkLabel(k)}{k.variant ? ` · ${k.variant}` : ""}
                      {canEdit && <span title="Отвязать" style={{ cursor: "pointer", color: C.muted }}
                        onClick={() => !busy && confirm(`Отвязать ${linkLabel(k)} от «${a.code}»?`) && post("link_delete", { link_id: k.id })}>✕</span>}
                    </span>
                  ))}
                  {!a.links.length && !canEdit && <span style={{ color: C.muted }}>—</span>}
                  {canEdit && <span style={{ color: C.accent, cursor: "pointer", fontSize: 12, whiteSpace: "nowrap" }} onClick={() => setPicking(a.id)}>＋ привязать</span>}
                  {picking === a.id && (
                    <div style={{ position: "absolute", zIndex: 5, top: "100%", left: 0 }}>
                      <CatalogPicker cabinetId={cabinetId} onCancel={() => setPicking(null)}
                        onPick={async (p) => {
                          setPicking(null);
                          const variant = prompt("Размер/вариант у этого артикула (можно оставить пустым)", "");
                          if (variant == null) return;
                          const r = await post("link_add", { id: a.id, platform: p.platform, nm_id: p.nm_id, product_id: p.product_id, variant });
                          if (r?.duplicate) alert("Этот артикул уже привязан.");
                        }} />
                    </div>
                  )}
                </td>
                <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>
                  {a.usage.lines ? <>{nf0.format(a.usage.qty)} шт<div style={{ color: C.muted, fontSize: 12 }}>позиций {a.usage.lines} · заказов {a.usage.orders}</div></>
                    : <span style={{ color: C.muted }}>—</span>}
                </td>
                <td style={{ ...td, whiteSpace: "nowrap" }}>
                  {canEdit && <button title="Убрать из справочника" style={{ ...btn, padding: "3px 8px" }} disabled={busy}
                    onClick={() => confirm(`Убрать «${a.code}» из справочника? Заказы и их позиции не изменятся.`) && post("delete", { id: a.id })}>✕</button>}
                </td>
              </tr>
            ))}
            {!items.length && (
              <tr><td colSpan={6} style={{ ...td, color: C.muted }}>{data.items.length ? "Ничего не найдено." : "Справочник пуст — добавьте первый артикул поставщика ниже."}</td></tr>
            )}
            {canEdit && (
              <tr>
                <td style={td}><input value={add.code} onChange={(e) => setAdd({ ...add, code: e.target.value })} placeholder="Артикул поставщика" style={{ ...inp, width: 170 }}
                  onKeyDown={(e) => e.key === "Enter" && create(e)} /></td>
                <td style={td}>
                  <input value={add.supplier} onChange={(e) => setAdd({ ...add, supplier: e.target.value })} placeholder="Поставщик" list="sa-suppliers" style={{ ...inp, width: 150 }} />
                  <datalist id="sa-suppliers">{(data.suppliers || []).map((s) => <option key={s} value={s} />)}</datalist>
                </td>
                <td style={td}><input value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} placeholder="Название (для себя)" style={{ ...inp, width: 220 }}
                  onKeyDown={(e) => e.key === "Enter" && create(e)} /></td>
                <td style={td} colSpan={3}>
                  <button style={{ ...btn, borderColor: C.accent }} disabled={busy || !add.code.trim()} onClick={create}>+ Добавить артикул</button>
                  <span style={{ color: C.muted, fontSize: 12, marginLeft: 8 }}>площадки привязываются после добавления</span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      {data && data.unbound?.length > 0 && (
        <section style={{ marginTop: 26 }}>
          <h2 style={{ fontSize: 16, margin: "0 0 4px" }}>Из заказов, ещё нет в справочнике ({data.unbound.length})</h2>
          <div style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>
            Названия позиций заказов без пары в справочнике. «В справочник» заведёт артикул поставщика с таким же названием — останется привязать площадки.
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
                  <td style={td}>
                    {canEdit && <button style={{ ...btn, padding: "3px 8px" }} disabled={busy}
                      onClick={() => post("create", { code: u.label, supplier: (u.suppliers || []).length === 1 ? u.suppliers[0] : "" })}>В справочник</button>}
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
