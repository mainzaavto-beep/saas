-- 083: план продаж по внутреннему артикулу продавца (16.11.2026, решение владельца).
-- План строится на будущее, карточки WB/Ozon может ещё не быть — строка плана ссылается на модель
-- справочника (tenant.supplier_articles.id). Артикулы площадки (nm_id/product_id) у такой строки пустые,
-- факт считается по привязкам модели в момент чтения (привязали карточку позже — факт появился сам).
-- Без FK: модель удаляется мягко (deleted_at), строка плана её переживает и скрывается.
-- Только добавляет колонку и индекс.
BEGIN;
ALTER TABLE tenant.sales_plan ADD COLUMN IF NOT EXISTS article_id BIGINT;
CREATE INDEX IF NOT EXISTS ix_sales_plan_article ON tenant.sales_plan (cabinet_id, article_id) WHERE article_id IS NOT NULL;
COMMIT;
