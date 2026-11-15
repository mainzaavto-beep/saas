// /api/cabinets/[id]/supplier-articles — справочник «артикул поставщика ↔ наши артикулы на площадках»
// (15.11.2026, миграция 078). У поставщика артикул один, у нас на WB/Ozon их может быть несколько — привязка
// здесь. Справочник ничего не считает и никуда не пишет, кроме своих двух таблиц: по нему «Товары в закупке»
// собирают позиции разных заказов в один товар. Правила — lib/purchaseItems.js, БД — lib/purchaseItemsData.js.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { tenantQuery } from "@/lib/db.js";
import { loadAllBundles } from "@/lib/purchaseOrdersData.js";
import { loadDirectory } from "@/lib/purchaseItemsData.js";
import { directoryUsage, validateArticleInput, validateLinkInput } from "@/lib/purchaseItems.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });
const ok = (extra = {}) => NextResponse.json({ ok: true, ...extra });
const posId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

export const GET = withCabinet(async (req, { cabinet }) => {
  const directory = await loadDirectory();
  const bundles = await loadAllBundles();
  const { usage, unbound } = directoryUsage(directory, bundles);
  const items = directory.map((a) => ({ ...a, usage: usage.get(a.id) || { lines: 0, qty: 0, orders: 0 } }));
  const suppliers = [...new Set(bundles.map((b) => b.order.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  return NextResponse.json({ ok: true, items, unbound, suppliers, role: cabinet.role });
});

// Живой артикул с тем же кодом (без учёта регистра и пробелов по краям) — кроме самого себя.
async function codeTaken(code, exceptId = null) {
  const rows = await tenantQuery(
    `SELECT id FROM tenant.supplier_articles
      WHERE deleted_at IS NULL AND lower(btrim(code)) = lower(btrim($1)) AND ($2::bigint IS NULL OR id <> $2)`,
    [code, exceptId]);
  return rows.length > 0;
}

export const POST = withCabinet(async (req, { cabinet }) => {
  const b = await req.json().catch(() => ({}));
  const action = b?.action;

  // Действия без id артикула — до проверки id.
  if (action === "create") {
    const v = validateArticleInput(b);
    if (!v.ok) return bad(v.error);
    if (await codeTaken(v.value.code)) return bad(`артикул «${v.value.code}» уже есть в справочнике`);
    const r = await tenantQuery(
      `INSERT INTO tenant.supplier_articles (cabinet_id, supplier, code, name, note)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4) RETURNING id`,
      [v.value.supplier, v.value.code, v.value.name, v.value.note]);
    return ok({ id: Number(r[0].id) });
  }

  if (action === "link_delete") {
    const linkId = posId(b.link_id);
    if (!linkId) return bad("link_id обязателен");
    const r = await tenantQuery(`DELETE FROM tenant.supplier_article_links WHERE id = $1 RETURNING id`, [linkId]);
    if (!r.length) return bad("привязка не найдена", 404);
    return ok();
  }

  const id = posId(b?.id);
  if (!id) return bad("id обязателен");
  const cur = (await tenantQuery(
    `SELECT id, supplier, code, name, note FROM tenant.supplier_articles WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]))[0];
  if (!cur) return bad("артикул не найден", 404);

  if (action === "update") {
    const v = validateArticleInput({ ...cur, ...b });
    if (!v.ok) return bad(v.error);
    if (await codeTaken(v.value.code, id)) return bad(`артикул «${v.value.code}» уже есть в справочнике`);
    await tenantQuery(
      `UPDATE tenant.supplier_articles SET supplier = $2, code = $3, name = $4, note = $5, updated_at = now() WHERE id = $1`,
      [id, v.value.supplier, v.value.code, v.value.name, v.value.note]);
    return ok();
  }

  // Удаление мягкое: строка и её привязки остаются в БД, из справочника пропадают.
  if (action === "delete") {
    await tenantQuery(`UPDATE tenant.supplier_articles SET deleted_at = now(), updated_at = now() WHERE id = $1`, [id]);
    return ok();
  }

  if (action === "link_add") {
    const v = validateLinkInput(b);
    if (!v.ok) return bad(v.error);
    const l = v.value;
    // Один наш артикул — один артикул поставщика: иначе непонятно, к какому товару относить позицию заказа.
    const other = (await tenantQuery(
      `SELECT sa.code FROM tenant.supplier_article_links k
         JOIN tenant.supplier_articles sa ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
        WHERE k.platform = $1 AND COALESCE(k.nm_id, k.product_id) = $2 AND k.supplier_article_id <> $3 LIMIT 1`,
      [l.platform, l.platform === "wb" ? l.nm_id : l.product_id, id]))[0];
    if (other) return bad(`этот артикул уже привязан к «${other.code}» — сначала отвяжите его там`);
    const r = await tenantQuery(
      `INSERT INTO tenant.supplier_article_links (cabinet_id, supplier_article_id, platform, nm_id, product_id, variant)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING RETURNING id`,
      [id, l.platform, l.nm_id, l.product_id, l.variant]);
    return ok({ link_id: r.length ? Number(r[0].id) : null, duplicate: !r.length });
  }

  return bad("неизвестное действие");
}, { requireRole: "manager" });
