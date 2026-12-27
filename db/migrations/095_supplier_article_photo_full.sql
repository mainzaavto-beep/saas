-- 095: крупное фото модели справочника (21.12.2026). photo — плашка ≤ 200 px для списков и Excel (как было),
-- photo_full — та же картинка до 1600 px, только для просмотра по клику («увеличить фото» в справочнике и заказе).
-- Списки её не читают: отдаётся по одной через GET supplier-articles?photo=<id>. Только добавляет. Идемпотентно.
ALTER TABLE tenant.supplier_articles ADD COLUMN IF NOT EXISTS photo_full TEXT;
