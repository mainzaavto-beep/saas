-- 091_balance_cash_moves.sql — списание со счёта «Баланса» при отметке оплаты в заказе закупки (21.11.2026).
-- Только добавляет. Владелец отмечает «оплачено» и выбирает счёт баланса (напр. «Карго») → сумма платежа
-- (₽ строки календаря) вычитается из этого счёта в снапшоте баланса на сегодня; снятие отметки возвращает её
-- на тот же счёт. Журнал нужен, чтобы возврат был точным (сумма и счёт — как при списании).
BEGIN;
CREATE TABLE IF NOT EXISTS tenant.balance_cash_moves (
  cabinet_id   BIGINT NOT NULL,
  id           BIGSERIAL NOT NULL,
  source_ref   TEXT NOT NULL,              -- order:<id>:pay:<pid> | order:<id>:ship:<sid>:cargo|ff
  subject      TEXT NOT NULL,              -- счёт баланса: subject + account_name (как balance_accounts)
  account_name TEXT NOT NULL,
  amount       NUMERIC(14,2) NOT NULL,     -- списано, ₽ (> 0)
  applied_date TEXT NOT NULL,              -- дата снапшота, в котором списано
  created_by   BIGINT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  reverted_at  TIMESTAMPTZ,
  reverted_date TEXT,
  PRIMARY KEY (cabinet_id, id)
);
-- Одно действующее списание на платёж.
CREATE UNIQUE INDEX IF NOT EXISTS uq_balance_cash_moves_active
  ON tenant.balance_cash_moves (cabinet_id, source_ref) WHERE reverted_at IS NULL;

DO $$
DECLARE t TEXT := 'balance_cash_moves';
BEGIN
  EXECUTE format('ALTER TABLE tenant.%I ENABLE ROW LEVEL SECURITY', t);
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='tenant_iso_'||t) THEN
    EXECUTE format($p$CREATE POLICY %I ON tenant.%I FOR ALL TO saas_app
                     USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
                     WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint)$p$, 'tenant_iso_'||t, t);
  END IF;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.%I TO saas_app', t);
  EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tenant.%I TO saas_app', t || '_id_seq');
  -- Деньги на счетах — только владелец (как сам «Баланс»): локальная панель и авторазбор не читают.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saas_triage') THEN
    EXECUTE format('REVOKE ALL ON tenant.%I FROM saas_triage', t);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'panel_local_ro') THEN
    EXECUTE format('REVOKE ALL ON tenant.%I FROM panel_local_ro', t);
  END IF;
END $$;
COMMIT;
