-- 080_money_schedule.sql — «График» денег по товарам (16.11.2026, Финансы → Деньги → «График»): сетка на 6 месяцев
-- «когда платим за товар и когда за него вернутся деньги». Платежи читаются из платёжного календаря и заказов как
-- есть; здесь — только НОВОЕ: параметры прогноза поступлений по товару. Миграция только добавляет одну таблицу.
BEGIN;

-- Параметры товара для прогноза поступлений: ₽ к получению с площадки за проданную штуку и за сколько дней
-- распродаётся партия. Ключ — ключ товара в сетке, как у фото производственного плана
-- ('a:<id артикула поставщика>' либо 'l:<название позиции в нижнем регистре>').
CREATE TABLE IF NOT EXISTS tenant.money_schedule_products (
  cabinet_id  BIGINT NOT NULL,
  key         TEXT NOT NULL,
  unit_payout NUMERIC(14,2) CHECK (unit_payout IS NULL OR unit_payout >= 0),
  sell_days   INTEGER CHECK (sell_days IS NULL OR sell_days BETWEEN 1 AND 365),
  updated_by  BIGINT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cabinet_id, key)
);

DO $$
BEGIN
  ALTER TABLE tenant.money_schedule_products ENABLE ROW LEVEL SECURITY;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename='money_schedule_products' AND policyname='tenant_iso_money_schedule_products') THEN
    CREATE POLICY tenant_iso_money_schedule_products ON tenant.money_schedule_products FOR ALL TO saas_app
      USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
      WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename='money_schedule_products' AND policyname='panel_local_ro_cab1') THEN
    CREATE POLICY panel_local_ro_cab1 ON tenant.money_schedule_products FOR SELECT TO panel_local_ro USING (cabinet_id = 1);
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.money_schedule_products TO saas_app;
  GRANT SELECT ON tenant.money_schedule_products TO panel_local_ro;
END $$;

COMMIT;
