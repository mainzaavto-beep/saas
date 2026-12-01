-- 093_marking_codes.sql — коды маркировки «Честный знак» (01.12.2026). Только добавляет.
-- Спека docs/superpowers/specs/2026-12-01-chestny-znak-codes-design.md.
-- Один код = одна строка; задвоение запрещено самой базой: UNIQUE (cabinet_id, gtin, serial) без условия.
-- Коды и выдачи чувствительны (как документы заказа) — panel_local_ro и saas_triage их не читают.
BEGIN;

-- Все штрихкоды карточки Ozon (раньше хранился только первый — GTIN Честного знака мог быть не первым).
ALTER TABLE tenant.ozon_products ADD COLUMN IF NOT EXISTS barcodes TEXT[];

-- GTIN ↔ модель справочника + размер. На размер допускается несколько GTIN; уникален живой GTIN.
CREATE TABLE IF NOT EXISTS tenant.marking_gtins (
  cabinet_id  BIGINT NOT NULL,
  id          BIGSERIAL NOT NULL,
  gtin        TEXT NOT NULL CHECK (gtin ~ '^[0-9]{14}$'),
  article_id  BIGINT NOT NULL,
  size        TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('wb', 'ozon', 'manual')),
  nm_id       BIGINT,
  product_id  BIGINT,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ,
  PRIMARY KEY (cabinet_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_marking_gtins_live
  ON tenant.marking_gtins (cabinet_id, gtin) WHERE deleted_at IS NULL;

-- Загрузка файла (сам файл не храним — коды уже в marking_codes).
CREATE TABLE IF NOT EXISTS tenant.marking_uploads (
  cabinet_id  BIGINT NOT NULL,
  id          BIGSERIAL NOT NULL,
  gtin_id     BIGINT NOT NULL,
  file_name   TEXT,
  total_lines INTEGER NOT NULL DEFAULT 0,
  accepted    INTEGER NOT NULL DEFAULT 0,
  dup_in_db   INTEGER NOT NULL DEFAULT 0,
  dup_in_file INTEGER NOT NULL DEFAULT 0,
  wrong_gtin  INTEGER NOT NULL DEFAULT 0,
  bad_format  INTEGER NOT NULL DEFAULT 0,
  no_tail     INTEGER NOT NULL DEFAULT 0, -- коды без криптохвоста 91/92 (для печати непригодны)
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cabinet_id, id)
);

ALTER TABLE tenant.marking_uploads ADD COLUMN IF NOT EXISTS no_tail INTEGER NOT NULL DEFAULT 0;

-- Выдача кодов: кому (поставщик из справочника либо текст), сколько, возвращено.
CREATE TABLE IF NOT EXISTS tenant.marking_issues (
  cabinet_id            BIGINT NOT NULL,
  id                    BIGSERIAL NOT NULL,
  gtin_id               BIGINT NOT NULL,
  qty                   INTEGER NOT NULL CHECK (qty > 0),
  recipient_supplier_id BIGINT,
  recipient_text        TEXT,
  note                  TEXT,
  created_by            BIGINT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  returned_at           TIMESTAMPTZ,
  returned_by           BIGINT,
  returned_count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (cabinet_id, id)
);

-- Один код маркировки. issued ⇒ issue_id; у списанного из выдачи issue_id сохраняется, у возвращённого — NULL.
CREATE TABLE IF NOT EXISTS tenant.marking_codes (
  cabinet_id     BIGINT NOT NULL,
  id             BIGSERIAL NOT NULL,
  gtin_id        BIGINT NOT NULL,
  gtin           TEXT NOT NULL,
  serial         TEXT NOT NULL,
  code_full      TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'free' CHECK (status IN ('free', 'issued', 'spoiled')),
  upload_id      BIGINT,
  issue_id       BIGINT,
  spoiled_reason TEXT,
  spoiled_at     TIMESTAMPTZ,
  spoiled_by     BIGINT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cabinet_id, id),
  CONSTRAINT uq_marking_codes_sgtin UNIQUE (cabinet_id, gtin, serial),
  CONSTRAINT ck_marking_codes_issued CHECK (status <> 'issued' OR issue_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_marking_codes_pick ON tenant.marking_codes (cabinet_id, gtin_id, status, id);
CREATE INDEX IF NOT EXISTS ix_marking_codes_issue ON tenant.marking_codes (cabinet_id, issue_id) WHERE issue_id IS NOT NULL;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['marking_gtins', 'marking_uploads', 'marking_issues', 'marking_codes'] LOOP
    EXECUTE format('ALTER TABLE tenant.%I ENABLE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='tenant_iso_'||t) THEN
      EXECUTE format($p$CREATE POLICY %I ON tenant.%I FOR ALL TO saas_app
                       USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
                       WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint)$p$, 'tenant_iso_'||t, t);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.%I TO saas_app', t);
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tenant.%I TO saas_app', t || '_id_seq');
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saas_triage') THEN
      EXECUTE format('REVOKE ALL ON tenant.%I FROM saas_triage', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'panel_local_ro') THEN
      EXECUTE format('REVOKE ALL ON tenant.%I FROM panel_local_ro', t);
    END IF;
  END LOOP;
END $$;

COMMIT;
