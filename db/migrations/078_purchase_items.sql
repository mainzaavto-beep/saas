-- 078_purchase_items.sql — «Товары в закупке» и справочник артикулов поставщика (2026-11-15).
-- Только добавляет: три пустые колонки у позиций заказа и две новые таблицы. Существующие строки не меняются:
-- даты по умолчанию (30 дн производство + 25 дн доставка) считаются на лету в lib/purchaseItems.js.
BEGIN;

-- Позиция заказа: ориентировочные даты и ручной этап (NULL = считать автоматически).
ALTER TABLE tenant.purchase_order_lines
  ADD COLUMN IF NOT EXISTS prod_dt DATE,
  ADD COLUMN IF NOT EXISTS delivery_dt DATE,
  ADD COLUMN IF NOT EXISTS stage TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_order_lines_stage_chk') THEN
    ALTER TABLE tenant.purchase_order_lines
      ADD CONSTRAINT purchase_order_lines_stage_chk
      CHECK (stage IS NULL OR stage IN ('ordered', 'production', 'ready'));
  END IF;
END $$;

-- Справочник: артикул поставщика (один) …
CREATE TABLE IF NOT EXISTS tenant.supplier_articles (
  cabinet_id BIGINT NOT NULL,
  id         BIGSERIAL NOT NULL,
  supplier   TEXT,
  code       TEXT NOT NULL,
  name       TEXT,
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (cabinet_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_articles_code
  ON tenant.supplier_articles (cabinet_id, lower(btrim(code))) WHERE deleted_at IS NULL;

-- … ↔ наши артикулы на площадках (много). Обычный UNIQUE не ловит NULL, поэтому два частичных индекса
-- по площадке (урок ff_inventory_skus, миграция 023).
CREATE TABLE IF NOT EXISTS tenant.supplier_article_links (
  cabinet_id          BIGINT NOT NULL,
  id                  BIGSERIAL NOT NULL,
  supplier_article_id BIGINT NOT NULL,
  platform            TEXT NOT NULL CHECK (platform IN ('wb', 'ozon')),
  nm_id               BIGINT,
  product_id          BIGINT,
  variant             TEXT,
  note                TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cabinet_id, id),
  FOREIGN KEY (cabinet_id, supplier_article_id) REFERENCES tenant.supplier_articles (cabinet_id, id),
  CHECK ((platform = 'wb' AND nm_id IS NOT NULL AND product_id IS NULL)
      OR (platform = 'ozon' AND product_id IS NOT NULL AND nm_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_article_links_wb
  ON tenant.supplier_article_links (cabinet_id, supplier_article_id, nm_id) WHERE platform = 'wb';
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_article_links_ozon
  ON tenant.supplier_article_links (cabinet_id, supplier_article_id, product_id) WHERE platform = 'ozon';
CREATE INDEX IF NOT EXISTS ix_supplier_article_links_article
  ON tenant.supplier_article_links (cabinet_id, supplier_article_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_articles','supplier_article_links'] LOOP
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
  END LOOP;
END $$;

COMMIT;
