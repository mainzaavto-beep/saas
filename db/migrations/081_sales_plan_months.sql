-- 081_sales_plan_months.sql — созданные месячные планы продаж (16.11.2026, решение владельца): кнопка
-- «Создать план на месяц» заводит месяц, и он появляется в левом меню раздела «План продаж» ещё до первого
-- товара. Строки товаров по-прежнему в tenant.sales_plan. Миграция только добавляет одну таблицу.
BEGIN;

CREATE TABLE IF NOT EXISTS tenant.sales_plan_months (
  cabinet_id  BIGINT NOT NULL,
  period      TEXT NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cabinet_id, period)
);

DO $$
BEGIN
  ALTER TABLE tenant.sales_plan_months ENABLE ROW LEVEL SECURITY;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename='sales_plan_months' AND policyname='tenant_iso_sales_plan_months') THEN
    CREATE POLICY tenant_iso_sales_plan_months ON tenant.sales_plan_months FOR ALL TO saas_app
      USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
      WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename='sales_plan_months' AND policyname='panel_local_ro_cab1') THEN
    CREATE POLICY panel_local_ro_cab1 ON tenant.sales_plan_months FOR SELECT TO panel_local_ro USING (cabinet_id = 1);
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.sales_plan_months TO saas_app;
  GRANT SELECT ON tenant.sales_plan_months TO panel_local_ro;
END $$;

COMMIT;
