-- 099_money_split.sql — «Распределение денег» (28.12.2026): раскладка выплат МП по конвертам и траты из них.
-- Только добавляет. Спека docs/superpowers/specs/2026-12-28-money-split-design.md.
BEGIN;
CREATE TABLE IF NOT EXISTS tenant.payout_splits (
  cabinet_id  BIGINT NOT NULL,
  id          BIGSERIAL NOT NULL,
  payout_ref  TEXT NOT NULL,               -- как dds_movements.source_ref: wb:<пн> | ozon:<YYYY-MM>-1|2
  platform    TEXT NOT NULL CHECK (platform IN ('wb','ozon')),
  pay_date    DATE NOT NULL,               -- когда деньги пришли
  win_from    DATE NOT NULL,
  win_to      DATE NOT NULL,
  amount      NUMERIC(14,2) NOT NULL,      -- пришло фактически
  cogs        NUMERIC(14,2) NOT NULL,      -- нужно на товар (себестоимость проданного за окно)
  tax         NUMERIC(14,2) NOT NULL,      -- нужно на налоги
  dev_pct     NUMERIC(5,2)  NOT NULL,
  to_goods    NUMERIC(14,2) NOT NULL,      -- фактически положено в конверты
  to_tax      NUMERIC(14,2) NOT NULL,
  to_dev      NUMERIC(14,2) NOT NULL,
  to_owner    NUMERIC(14,2) NOT NULL,
  shortage    NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  reverted_at TIMESTAMPTZ,
  PRIMARY KEY (cabinet_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_splits_active
  ON tenant.payout_splits (cabinet_id, payout_ref) WHERE reverted_at IS NULL;

CREATE TABLE IF NOT EXISTS tenant.envelope_spends (
  cabinet_id  BIGINT NOT NULL,
  id          BIGSERIAL NOT NULL,
  envelope    TEXT NOT NULL CHECK (envelope IN ('goods','tax','dev')),
  spent_on    DATE NOT NULL,
  amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  note        TEXT,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ,
  PRIMARY KEY (cabinet_id, id)
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['payout_splits','envelope_spends'] LOOP
    EXECUTE format('ALTER TABLE tenant.%I ENABLE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='tenant_iso_'||t) THEN
      EXECUTE format($p$CREATE POLICY %I ON tenant.%I FOR ALL TO saas_app
                       USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
                       WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint)$p$, 'tenant_iso_'||t, t);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.%I TO saas_app', t);
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tenant.%I TO saas_app', t || '_id_seq');
    -- Деньги владельца: локальная панель и авторазбор не читают (как balance_cash_moves).
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saas_triage') THEN
      EXECUTE format('REVOKE ALL ON tenant.%I FROM saas_triage', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'panel_local_ro') THEN
      EXECUTE format('REVOKE ALL ON tenant.%I FROM panel_local_ro', t);
    END IF;
  END LOOP;
END $$;
COMMIT;
