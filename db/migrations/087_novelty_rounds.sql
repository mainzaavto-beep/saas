-- 087_novelty_rounds.sql — новинки и круги образца (19.11.2026). Спека
-- docs/superpowers/specs/2026-11-19-novelty-development-stages-design.md. Только добавляет.
-- Новинка = внутренний артикул (supplier_articles) с dev_started_at; до первого заказа партии проходит круги образца:
-- пошив (доработка) → приезд образца → решение ok («заказ») / minor («мелкие правки → заказ») / rework («доработка» —
-- следующий круг). Метка артикула «Разработка / Первый заказ / Боевой» не хранится — считается (lib/novelty.js).
BEGIN;

ALTER TABLE tenant.supplier_articles ADD COLUMN IF NOT EXISTS dev_started_at TIMESTAMPTZ;

-- Даты необязательны: пустая «приедет ≈» считается на лету (пошив + 10 дн), круг без дат в сетке не стоит.
CREATE TABLE IF NOT EXISTS tenant.article_sample_rounds (
  cabinet_id  BIGINT NOT NULL,
  id          BIGSERIAL NOT NULL,
  article_id  BIGINT NOT NULL,
  round_no    INTEGER NOT NULL CHECK (round_no > 0),
  sew_due     DATE,
  sew_done    DATE,
  arrive_due  DATE,
  arrive_done DATE,
  decision    TEXT CHECK (decision IN ('ok', 'minor', 'rework')),
  decision_at DATE,
  note        TEXT,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ,
  PRIMARY KEY (cabinet_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_article_sample_rounds_no
  ON tenant.article_sample_rounds (cabinet_id, article_id, round_no) WHERE deleted_at IS NULL;

DO $$
DECLARE t TEXT := 'article_sample_rounds';
BEGIN
  EXECUTE format('ALTER TABLE tenant.%I ENABLE ROW LEVEL SECURITY', t);
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='tenant_iso_'||t) THEN
    EXECUTE format($p$CREATE POLICY %I ON tenant.%I FOR ALL TO saas_app
                     USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
                     WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint)$p$, 'tenant_iso_'||t, t);
  END IF;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.%I TO saas_app', t);
  EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tenant.%I TO saas_app', t || '_id_seq');
  -- Комментарии кругов могут содержать фабрику/контакты — panel_local_ro и saas_triage не читают (как 084).
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saas_triage') THEN
    EXECUTE format('REVOKE ALL ON tenant.%I FROM saas_triage', t);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'panel_local_ro') THEN
    EXECUTE format('REVOKE ALL ON tenant.%I FROM panel_local_ro', t);
  END IF;
END $$;

COMMIT;
