// lib/purchaseItemsData.js — БД справочника «артикул поставщика ↔ наши артикулы на площадках» (миграция 078).
// Всё внутри withTenant (одна транзакция роута), запросы последовательно. Правила — lib/purchaseItems.js.
import { tenantQuery } from "./db.js";

// Живые артикулы поставщика с привязками; имя/фото привязки — из каталога площадки.
export async function loadDirectory() {
  const articles = await tenantQuery(
    `SELECT id, supplier, code, name, note, created_at::text AS created_at
       FROM tenant.supplier_articles WHERE deleted_at IS NULL ORDER BY lower(code), id`);
  const links = await tenantQuery(
    `SELECT k.id, k.supplier_article_id, k.platform, k.nm_id, k.product_id, k.variant,
            COALESCE(a.name, o.name) AS name, COALESCE(a.im_url, o.im_url) AS photo, o.offer_id AS article
       FROM tenant.supplier_article_links k
       JOIN tenant.supplier_articles sa ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
       LEFT JOIN tenant.wb_articles a ON k.platform = 'wb' AND a.cabinet_id = k.cabinet_id AND a.nm_id = k.nm_id
       LEFT JOIN tenant.ozon_products o ON k.platform = 'ozon' AND o.cabinet_id = k.cabinet_id AND o.product_id = k.product_id
      ORDER BY k.id`);
  const by = new Map();
  for (const k of links) {
    const id = Number(k.supplier_article_id);
    if (!by.has(id)) by.set(id, []);
    by.get(id).push({ id: Number(k.id), platform: k.platform, nm_id: k.nm_id == null ? null : Number(k.nm_id),
      product_id: k.product_id == null ? null : Number(k.product_id), variant: k.variant || null,
      name: k.name || null, photo: k.photo || null, article: k.article || null });
  }
  return articles.map((a) => ({ id: Number(a.id), supplier: a.supplier || null, code: a.code, name: a.name || null,
    note: a.note || null, created_at: a.created_at, links: by.get(Number(a.id)) || [] }));
}
