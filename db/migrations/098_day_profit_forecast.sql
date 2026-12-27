-- 098: снимки «Прогноза прибыли сегодня» (Главная, lib/dayForecast.js, 25.12.2026). Одна строка на
-- кабинет × день × площадку — последний расчёт дня (перезаписывается при каждом открытии Главной).
-- Через 21 день сырой прогноз (raw) сверяется с фактом тех же заказов (заказ ≤ last_order_dt) —
-- самопроверка метода. Копится с 25.12.2026, прошлое задним числом не пересчитывается (решение владельца).
BEGIN;

CREATE TABLE IF NOT EXISTS tenant.day_profit_forecast (
    cabinet_id    BIGINT NOT NULL,
    forecast_date DATE NOT NULL,
    platform      TEXT NOT NULL CHECK (platform IN ('wb','ozon')),
    computed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_order_dt TEXT,               -- последний учтённый заказ (формат order_dt площадки)
    orders        INT NOT NULL,
    raw           NUMERIC NOT NULL,   -- ожидаемая прибыль заказов до налога и рекламы
    tax           NUMERIC NOT NULL,
    ads           NUMERIC NOT NULL,
    profit        NUMERIC NOT NULL,
    sd            NUMERIC NOT NULL,
    PRIMARY KEY (cabinet_id, forecast_date, platform)
);

DO $$
DECLARE t TEXT := 'day_profit_forecast';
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
  EXECUTE format('GRANT SELECT ON tenant.%I TO panel_local_ro, saas_ro', t);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saas_triage') THEN
    EXECUTE format('GRANT SELECT ON tenant.%I TO saas_triage', t);
  END IF;
END $$;

COMMIT;
