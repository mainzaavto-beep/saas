// lib/salesPlanDirectory.js — жёсткое правило плана продаж (решение владельца 16.11.2026):
// в план ставится ТОЛЬКО артикул площадки, привязанный в «Справочнике артикулов»
// (/supplier-articles: tenant.supplier_articles живой + tenant.supplier_article_links).
// WB — nm_id с привязкой platform='wb', Ozon — product_id с привязкой platform='ozon';
// у Яндекса привязок нет — план туда не ставится.
// Строки плана, чей артикул в справочнике не привязан (старые, или привязку сняли), СКРЫТЫ
// везде, где читается sales_plan: таблица плана, план-факт, потребность, план РНП
// (фрагмент planInDirectorySql). Строки в БД не удаляются — вернутся, когда артикул привяжут.
import { tenantQuery } from "./db.js";

// SQL-условие «строка плана есть в справочнике». alias — алиас tenant.sales_plan в запросе
// (или полное имя таблицы). platform в sales_plan — 'WB'|'OZON'|'YA' (регистр не важен).
export function planInDirectorySql(alias = "tenant.sales_plan") {
  return `EXISTS (
    SELECT 1 FROM tenant.supplier_article_links k
      JOIN tenant.supplier_articles sa
        ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
     WHERE k.cabinet_id = ${alias}.cabinet_id
       AND ((UPPER(${alias}.platform) = 'WB' AND k.platform = 'wb' AND k.nm_id = ${alias}.nm_id)
        OR (UPPER(${alias}.platform) = 'OZON' AND k.platform = 'ozon' AND k.product_id = ${alias}.product_id)))`;
}

// Чистая проверка: можно ли поставить артикул в план. skus — Set id площадки из справочника.
// Возвращает текст ошибки либо null.
export function planSkuError(platform, nmId, productId, skus) {
  if (platform === "YA") return "Для Яндекса справочника артикулов нет — план ставится только на WB и Ozon";
  const id = platform === "OZON" ? productId : nmId;
  if (id == null || !Number.isFinite(Number(id)) || Number(id) <= 0) {
    return platform === "OZON"
      ? "Выберите товар из «Справочника артикулов» (нужен product_id Ozon)"
      : "Выберите товар из «Справочника артикулов» (нужен артикул WB)";
  }
  if (!skus.has(Number(id))) return `Артикул ${id} не привязан в «Справочнике артикулов» — сначала привяжите его там`;
  return null;
}

// Артикулы площадки из справочника — для выбора в форме и проверки.
// [{ sku, code, supplier, variant, name }] — name из каталога площадки, иначе код поставщика.
export async function loadPlanDirectory(platform) {
  if (platform !== "WB" && platform !== "OZON") return [];
  const rows = platform === "WB"
    ? await tenantQuery(
      `SELECT DISTINCT ON (k.nm_id) k.nm_id AS sku, sa.code, sa.supplier, k.variant, a.name
         FROM tenant.supplier_article_links k
         JOIN tenant.supplier_articles sa ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
         LEFT JOIN tenant.wb_articles a ON a.cabinet_id = k.cabinet_id AND a.nm_id = k.nm_id
        WHERE k.platform = 'wb' AND k.nm_id IS NOT NULL
        ORDER BY k.nm_id, k.id`)
    : await tenantQuery(
      `SELECT DISTINCT ON (k.product_id) k.product_id AS sku, sa.code, sa.supplier, k.variant, o.name
         FROM tenant.supplier_article_links k
         JOIN tenant.supplier_articles sa ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
         LEFT JOIN tenant.ozon_products o ON o.cabinet_id = k.cabinet_id AND o.product_id = k.product_id
        WHERE k.platform = 'ozon' AND k.product_id IS NOT NULL
        ORDER BY k.product_id, k.id`);
  return rows
    .map((r) => ({ sku: Number(r.sku), code: r.code, supplier: r.supplier || null,
      variant: r.variant || null, name: r.name || r.code }))
    .sort((a, b) => String(a.code).localeCompare(String(b.code), "ru") || a.sku - b.sku);
}

// Проверка для роута записи: текст ошибки либо null.
export async function checkPlanSku(platform, nmId, productId) {
  const dir = await loadPlanDirectory(platform);
  return planSkuError(platform, nmId, productId, new Set(dir.map((d) => d.sku)));
}
