-- 096: двухэтапное списание с ФФ по поставкам на МП (21.12.2026, спека
-- docs/superpowers/specs/2026-12-21-ff-two-stage-writeoff-design.md). Только добавляет. Идемпотентно.
-- wb_incomes: что WB делает с поставкой по товару (supplies-api /goods) — разгружено, принято (живое, до factDate),
-- поступило в продажу; по поставке — плановая дата, фактический склад, удалена ли (400 «поставка удалена»).
-- mp_supply_shipped: ручная отметка «Отгружено» у поставки WB/Ozon (предварительное списание с ФФ).
BEGIN;

ALTER TABLE tenant.wb_incomes ADD COLUMN IF NOT EXISTS unloading_qty INT;
ALTER TABLE tenant.wb_incomes ADD COLUMN IF NOT EXISTS accepted_live INT;
ALTER TABLE tenant.wb_incomes ADD COLUMN IF NOT EXISTS ready_for_sale_qty INT;
ALTER TABLE tenant.wb_incomes ADD COLUMN IF NOT EXISTS supply_date DATE;
ALTER TABLE tenant.wb_incomes ADD COLUMN IF NOT EXISTS actual_warehouse_id BIGINT;
ALTER TABLE tenant.wb_incomes ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS tenant.mp_supply_shipped (
  cabinet_id BIGINT NOT NULL,
  platform   TEXT   NOT NULL CHECK (platform IN ('wb', 'ozon')),
  supply_id  BIGINT NOT NULL,
  shipped_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id    BIGINT,
  PRIMARY KEY (cabinet_id, platform, supply_id)
);

ALTER TABLE tenant.mp_supply_shipped ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename='mp_supply_shipped'
                 AND policyname='tenant_iso_mp_supply_shipped') THEN
    CREATE POLICY tenant_iso_mp_supply_shipped ON tenant.mp_supply_shipped FOR ALL TO saas_app
      USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
      WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint);
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.mp_supply_shipped TO saas_app;

COMMIT;
