// lib/purchaseItemsData.js — БД справочника моделей: внутренний артикул продавца (supplier_articles, 078/082) →
// названия у поставщиков (supplier_article_aliases, 082) и карточки WB/Ozon (supplier_article_links, 078).
// Всё внутри withTenant (одна транзакция роута), запросы последовательно. Правила — lib/purchaseItems.js.
import { tenantQuery } from "./db.js";
import { normLabel } from "./purchaseItems.js";

// Живые артикулы поставщика с привязками; имя/фото привязки — из каталога площадки.
export async function loadDirectory() {
  const articles = await tenantQuery(
    `SELECT id, code, name, note, photo, photo_full IS NOT NULL AS has_full, created_at::text AS created_at, dev_started_at::text AS dev_started_at
       FROM tenant.supplier_articles WHERE deleted_at IS NULL ORDER BY lower(code), id`);
  const aliases = await tenantQuery(
    `SELECT al.id, al.article_id, al.supplier, al.code
       FROM tenant.supplier_article_aliases al
       JOIN tenant.supplier_articles sa ON sa.cabinet_id = al.cabinet_id AND sa.id = al.article_id AND sa.deleted_at IS NULL
      ORDER BY lower(al.code), al.id`);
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
  const alBy = new Map();
  for (const al of aliases) {
    const id = Number(al.article_id);
    if (!alBy.has(id)) alBy.set(id, []);
    alBy.get(id).push({ id: Number(al.id), supplier: al.supplier || null, code: al.code });
  }
  return articles.map((a) => ({ id: Number(a.id), code: a.code, name: a.name || null, note: a.note || null,
    photo: a.photo || null, has_full: !!a.has_full, created_at: a.created_at, dev_started_at: a.dev_started_at || null, aliases: alBy.get(Number(a.id)) || [], links: by.get(Number(a.id)) || [] }));
}

// Название, жившее своей строкой (ключ l:<название>), вошло в модель (ключ a:<id>): переносим сохранённое под
// старым ключом — фото плана (если у модели своего нет) и «₽/шт / дней продажи» графика денег (если у модели своих
// нет). Своё у модели приоритетнее; старые строки удаляются только после переноса. Внутри транзакции роута.
export async function carryOverLabelData(articleId, label) {
  const old = `l:${normLabel(label)}`, key = `a:${Number(articleId)}`;
  if (old === "l:") return;
  await tenantQuery(
    `UPDATE tenant.supplier_articles sa SET photo = p.photo, updated_at = now()
       FROM tenant.production_plan_photos p
      WHERE sa.id = $1 AND sa.photo IS NULL AND p.cabinet_id = sa.cabinet_id AND p.key = $2`, [articleId, old]);
  await tenantQuery(`DELETE FROM tenant.production_plan_photos WHERE key = $1`, [old]);
  await tenantQuery(
    `INSERT INTO tenant.money_schedule_products (cabinet_id, key, unit_payout, sell_days, updated_by, updated_at)
     SELECT cabinet_id, $2, unit_payout, sell_days, updated_by, now() FROM tenant.money_schedule_products WHERE key = $1
     ON CONFLICT (cabinet_id, key) DO NOTHING`, [old, key]);
  await tenantQuery(`DELETE FROM tenant.money_schedule_products WHERE key = $1`, [old]);
}
