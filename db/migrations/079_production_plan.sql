-- 079_production_plan.sql — «Производственный план» (15.11.2026): сетка на 6 месяцев «что и когда производится /
-- приезжает». Позиции существующих заказов читаются как есть; здесь — только НОВОЕ: будущие партии, вписанные
-- руками (ещё не заказаны), и фото товара для сетки. Миграция только добавляет: существующие таблицы не трогает.
BEGIN;

-- Будущая партия плана: товар (текст, как название позиции заказа) × размер × количество + хотя бы одна дата.
-- Пустая дата считается на лету (доставка = производство + 25 дн и наоборот) и в БД не пишется.
CREATE TABLE IF NOT EXISTS tenant.production_plan_items (
  cabinet_id  BIGINT NOT NULL,
  id          BIGSERIAL NOT NULL,
  supplier    TEXT,
  label       TEXT NOT NULL,
  variant     TEXT,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  prod_dt     DATE,
  delivery_dt DATE,
  note        TEXT,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ,
  PRIMARY KEY (cabinet_id, id),
  CHECK (prod_dt IS NOT NULL OR delivery_dt IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_production_plan_items_live
  ON tenant.production_plan_items (cabinet_id) WHERE deleted_at IS NULL;

-- Фото товара для сетки: маленькая картинка (data-URL), ключ — ключ товара в сетке
-- ('a:<id артикула поставщика>' либо 'l:<название позиции в нижнем регистре>').
CREATE TABLE IF NOT EXISTS tenant.production_plan_photos (
  cabinet_id BIGINT NOT NULL,
  key        TEXT NOT NULL,
  photo      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cabinet_id, key)
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['production_plan_items','production_plan_photos'] LOOP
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
    EXECUTE format('GRANT SELECT ON tenant.%I TO panel_local_ro', t);
  END LOOP;
  GRANT USAGE, SELECT ON SEQUENCE tenant.production_plan_items_id_seq TO saas_app;
END $$;

COMMIT;
