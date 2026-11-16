-- 082: справочник артикулов → внутренний артикул продавца (модель), 16.11.2026.
-- supplier_articles остаётся таблицей моделей: code = внутренний артикул (уникален среди живых — индекс из 078),
-- id = ключ товара a:<id> для плана/графика денег/фото. Только добавляет.
-- Спека docs/superpowers/specs/2026-11-16-internal-articles-directory-design.md.

BEGIN;

ALTER TABLE tenant.supplier_articles ADD COLUMN IF NOT EXISTS photo TEXT;

-- Названия/артикулы модели у поставщиков (как пишут в заказе). Одно название → одна модель на кабинет;
-- удаляются жёстко (и вместе с моделью — роут), поэтому уникальность без deleted_at.
CREATE TABLE IF NOT EXISTS tenant.supplier_article_aliases (
  cabinet_id BIGINT NOT NULL,
  id         BIGSERIAL NOT NULL,
  article_id BIGINT NOT NULL,
  supplier   TEXT,
  code       TEXT NOT NULL,
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cabinet_id, id),
  FOREIGN KEY (cabinet_id, article_id) REFERENCES tenant.supplier_articles (cabinet_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_article_aliases_code
  ON tenant.supplier_article_aliases (cabinet_id, lower(btrim(code)));
CREATE INDEX IF NOT EXISTS ix_supplier_article_aliases_article
  ON tenant.supplier_article_aliases (cabinet_id, article_id);

-- Модель, выбранная в позиции заказа из списка. Без FK: модель удаляется мягко, позиция её переживает
-- (мёртвая ссылка = «не выбрано», сопоставление идёт по тексту).
ALTER TABLE tenant.purchase_order_lines ADD COLUMN IF NOT EXISTS article_id BIGINT;

DO $$
DECLARE t TEXT := 'supplier_article_aliases';
BEGIN
  EXECUTE format('ALTER TABLE tenant.%I ENABLE ROW LEVEL SECURITY', t);
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='tenant_iso_'||t) THEN
    EXECUTE format($p$CREATE POLICY %I ON tenant.%I FOR ALL TO saas_app
                     USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
                     WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint)$p$, 'tenant_iso_'||t, t);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='panel_local_ro_cab1') THEN
    EXECUTE format('CREATE POLICY panel_local_ro_cab1 ON tenant.%I FOR SELECT TO panel_local_ro USING (cabinet_id = 1)', t);
  END IF;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.%I TO saas_app', t);
  EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tenant.%I TO saas_app', t || '_id_seq');
  EXECUTE format('GRANT SELECT ON tenant.%I TO panel_local_ro', t);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saas_triage') THEN
    EXECUTE format('GRANT SELECT ON tenant.%I TO saas_triage', t);
  END IF;
END $$;

COMMIT;
