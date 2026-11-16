// lib/salesPlanDirectory.js — правило плана продаж: в план ставятся только товары из «Справочника артикулов».
//
// История решений владельца:
//  • 16.11.2026 (утро): только артикул площадки, привязанный в справочнике (nm_id WB / product_id Ozon).
//  • 16.11.2026 (вечер): план строится на будущее, карточки WB/Ozon может ещё не быть → строка плана
//    ставится на ВНУТРЕННИЙ АРТИКУЛ продавца (модель справочника, tenant.supplier_articles, миграция 083
//    `sales_plan.article_id`). Артикулы площадки у такой строки пустые; факт считается по привязкам модели
//    к площадке В МОМЕНТ ЧТЕНИЯ (`loadArticleSkus`): привязали карточку позже — факт появился сам.
//    Привязок нет — факта нет, строка помечена «нет карточки».
//
// Строка плана видна, если (а) её модель жива, либо (б) старая строка по артикулу площадки, и этот
// артикул привязан к живой модели. Остальные строки СКРЫТЫ везде, где читается sales_plan (таблица
// плана, план-факт, потребность, план РНП — фрагмент planInDirectorySql), в БД не удаляются.
import { tenantQuery } from "./db.js";

const LIVE_ARTICLE = (expr) => `EXISTS (
    SELECT 1 FROM tenant.supplier_articles sa0
     WHERE sa0.cabinet_id = ${expr}.cabinet_id AND sa0.id = ${expr}.article_id AND sa0.deleted_at IS NULL)`;

// SQL-условие «строка плана есть в справочнике». alias — алиас tenant.sales_plan в запросе
// (или полное имя таблицы). platform в sales_plan — 'WB'|'OZON'|'YA' (регистр не важен).
export function planInDirectorySql(alias = "tenant.sales_plan") {
  return `(${LIVE_ARTICLE(alias)} OR EXISTS (
    SELECT 1 FROM tenant.supplier_article_links k
      JOIN tenant.supplier_articles sa
        ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
     WHERE k.cabinet_id = ${alias}.cabinet_id
       AND ((UPPER(${alias}.platform) = 'WB' AND k.platform = 'wb' AND k.nm_id = ${alias}.nm_id)
        OR (UPPER(${alias}.platform) = 'OZON' AND k.platform = 'ozon' AND k.product_id = ${alias}.product_id))))`;
}

// Чистая проверка новой строки плана по модели. ids — Set id живых моделей. Текст ошибки либо null.
export function planArticleError(articleId, ids) {
  const id = Number(articleId);
  if (articleId == null || articleId === "" || !Number.isFinite(id) || id <= 0) {
    return "Выберите товар из «Справочника артикулов»";
  }
  if (!ids.has(id)) return `Артикул #${id} не найден в «Справочнике артикулов» (удалён?)`;
  return null;
}

// Старая проверка по артикулу площадки (строки, созданные до 083). skus — Set id площадки из справочника.
export function planSkuError(platform, nmId, productId, skus) {
  if (platform === "YA") return "Для Яндекса привязок артикулов нет — выберите внутренний артикул";
  const id = platform === "OZON" ? productId : nmId;
  if (id == null || !Number.isFinite(Number(id)) || Number(id) <= 0) {
    return "Выберите товар из «Справочника артикулов»";
  }
  if (!skus.has(Number(id))) return `Артикул ${id} не привязан в «Справочнике артикулов» — сначала привяжите его там`;
  return null;
}

// Привязки моделей к площадке: Map article_id → [{ sku, variant }]. YA — привязок нет (пустая Map).
export async function loadArticleSkus(platform) {
  const map = new Map();
  if (platform !== "WB" && platform !== "OZON") return map;
  const col = platform === "WB" ? "nm_id" : "product_id";
  const rows = await tenantQuery(
    `SELECT k.supplier_article_id AS aid, k.${col} AS sku, k.variant
       FROM tenant.supplier_article_links k
       JOIN tenant.supplier_articles sa ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
      WHERE k.platform = $1 AND k.${col} IS NOT NULL
      ORDER BY k.supplier_article_id, k.id`, [platform === "WB" ? "wb" : "ozon"]);
  for (const r of rows) {
    const aid = Number(r.aid);
    if (!map.has(aid)) map.set(aid, []);
    const list = map.get(aid);
    if (!list.some((x) => x.sku === Number(r.sku))) list.push({ sku: Number(r.sku), variant: r.variant || null });
  }
  return map;
}

// Артикулы площадки строки плана: прямой (старые строки) либо привязки её модели. Чистая.
export function planRowSkus(row, platform, articleSkus) {
  const direct = platform === "OZON" ? row.product_id : platform === "WB" ? row.nm_id : null;
  if (direct != null) return [Number(direct)];
  if (row.article_id == null) return [];
  return (articleSkus.get(Number(row.article_id)) || []).map((x) => x.sku);
}

// Модели справочника для формы «+ Добавить SKU»: [{ article_id, code, name, photo, skus:[{sku,variant}] }].
// photo — data-URL фото модели (может быть null).
export async function loadPlanDirectory(platform) {
  const rows = await tenantQuery(
    `SELECT id, code, name, photo FROM tenant.supplier_articles WHERE deleted_at IS NULL`);
  const skus = await loadArticleSkus(platform);
  return rows
    .map((r) => ({ article_id: Number(r.id), code: r.code, name: r.name || r.code, photo: r.photo || null,
      skus: skus.get(Number(r.id)) || [] }))
    .sort((a, b) => String(a.code).localeCompare(String(b.code), "ru", { numeric: true }));
}

// Проверка для роута записи по модели: текст ошибки либо null.
export async function checkPlanArticle(articleId) {
  const rows = await tenantQuery(`SELECT id FROM tenant.supplier_articles WHERE deleted_at IS NULL`);
  return planArticleError(articleId, new Set(rows.map((r) => Number(r.id))));
}

// Проверка по артикулу площадки (старые строки без модели): текст ошибки либо null.
export async function checkPlanSku(platform, nmId, productId) {
  const map = await loadArticleSkus(platform);
  const all = new Set();
  for (const list of map.values()) for (const x of list) all.add(x.sku);
  return planSkuError(platform, nmId, productId, all);
}
