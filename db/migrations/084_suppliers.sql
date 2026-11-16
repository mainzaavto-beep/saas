-- 084: справочник поставщиков (16.11.2026). Контакты и настоящие имена видят только владельцы (роут suppliers —
-- requireRole owner); сотрудникам сервер отдаёт условное имя (alias) — lib/supplierPrivacy.js.
-- Спека docs/superpowers/specs/2026-11-16-suppliers-directory-design.md. Только добавляет; текстовые колонки
-- supplier в четырёх таблицах остаются (синхронны с suppliers.name), рядом — supplier_id (без FK: мягкое удаление).

BEGIN;

CREATE TABLE IF NOT EXISTS tenant.suppliers (
  cabinet_id     BIGINT NOT NULL,
  id             BIGSERIAL NOT NULL,
  name           TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  alias          TEXT NOT NULL CHECK (length(btrim(alias)) > 0),
  contact_person TEXT,
  phone          TEXT,
  wechat         TEXT,
  cargo_address  TEXT,
  note           TEXT,
  deleted_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cabinet_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_suppliers_name
  ON tenant.suppliers (cabinet_id, lower(btrim(name))) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_suppliers_alias
  ON tenant.suppliers (cabinet_id, lower(btrim(alias))) WHERE deleted_at IS NULL;

ALTER TABLE tenant.purchase_orders          ADD COLUMN IF NOT EXISTS supplier_id BIGINT;
ALTER TABLE tenant.supplier_article_aliases ADD COLUMN IF NOT EXISTS supplier_id BIGINT;
ALTER TABLE tenant.production_plan_items    ADD COLUMN IF NOT EXISTS supplier_id BIGINT;
ALTER TABLE tenant.purchases                ADD COLUMN IF NOT EXISTS supplier_id BIGINT;

DO $$
DECLARE t TEXT := 'suppliers';
BEGIN
  EXECUTE format('ALTER TABLE tenant.%I ENABLE ROW LEVEL SECURITY', t);
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='tenant_iso_'||t) THEN
    EXECUTE format($p$CREATE POLICY %I ON tenant.%I FOR ALL TO saas_app
                     USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
                     WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint)$p$, 'tenant_iso_'||t, t);
  END IF;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.%I TO saas_app', t);
  EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tenant.%I TO saas_app', t || '_id_seq');
  -- panel_local_ro (локальная панель без проверки роли) и saas_triage (авторазбор) контакты не читают — как 076.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saas_triage') THEN
    EXECUTE format('REVOKE ALL ON tenant.%I FROM saas_triage', t);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'panel_local_ro') THEN
    EXECUTE format('REVOKE ALL ON tenant.%I FROM panel_local_ro', t);
  END IF;
END $$;

-- Перенос: каждый различный текст поставщика (без учёта регистра/пробелов) → один поставщик кабинета,
-- условные имена «Поставщик N» по первому появлению; N продолжает уже заведённые. Повтор ничего не дублирует.
WITH src AS (
  SELECT cabinet_id, btrim(supplier) AS name, created_at FROM tenant.purchase_orders WHERE btrim(coalesce(supplier,'')) <> ''
  UNION ALL SELECT cabinet_id, btrim(supplier), created_at FROM tenant.supplier_article_aliases WHERE btrim(coalesce(supplier,'')) <> ''
  UNION ALL SELECT cabinet_id, btrim(supplier), created_at FROM tenant.production_plan_items WHERE btrim(coalesce(supplier,'')) <> ''
  UNION ALL SELECT cabinet_id, btrim(supplier), created_at FROM tenant.purchases WHERE btrim(coalesce(supplier,'')) <> ''
), firsts AS (
  SELECT DISTINCT ON (cabinet_id, lower(name)) cabinet_id, name, min(created_at) OVER (PARTITION BY cabinet_id, lower(name)) AS first_at
    FROM src ORDER BY cabinet_id, lower(name), created_at
), fresh AS (
  SELECT f.* FROM firsts f
   WHERE NOT EXISTS (SELECT 1 FROM tenant.suppliers s
                      WHERE s.cabinet_id = f.cabinet_id AND s.deleted_at IS NULL AND lower(btrim(s.name)) = lower(f.name))
), base AS (
  SELECT cabinet_id, coalesce(max((substring(alias from '^Поставщик (\d+)$'))::int), 0) AS n
    FROM tenant.suppliers WHERE deleted_at IS NULL GROUP BY cabinet_id
)
INSERT INTO tenant.suppliers (cabinet_id, name, alias)
SELECT f.cabinet_id, f.name,
       'Поставщик ' || (coalesce(b.n, 0) + row_number() OVER (PARTITION BY f.cabinet_id ORDER BY f.first_at, f.name))
  FROM fresh f LEFT JOIN base b ON b.cabinet_id = f.cabinet_id;

UPDATE tenant.purchase_orders t SET supplier_id = s.id FROM tenant.suppliers s
 WHERE t.supplier_id IS NULL AND s.cabinet_id = t.cabinet_id AND s.deleted_at IS NULL AND lower(btrim(s.name)) = lower(btrim(t.supplier));
UPDATE tenant.supplier_article_aliases t SET supplier_id = s.id FROM tenant.suppliers s
 WHERE t.supplier_id IS NULL AND s.cabinet_id = t.cabinet_id AND s.deleted_at IS NULL AND lower(btrim(s.name)) = lower(btrim(t.supplier));
UPDATE tenant.production_plan_items t SET supplier_id = s.id FROM tenant.suppliers s
 WHERE t.supplier_id IS NULL AND s.cabinet_id = t.cabinet_id AND s.deleted_at IS NULL AND lower(btrim(s.name)) = lower(btrim(t.supplier));
UPDATE tenant.purchases t SET supplier_id = s.id FROM tenant.suppliers s
 WHERE t.supplier_id IS NULL AND s.cabinet_id = t.cabinet_id AND s.deleted_at IS NULL AND lower(btrim(s.name)) = lower(btrim(t.supplier));

-- ДДС строк заказов закупки: контрагент — условное имя (ДДС видят сотрудники). Дальше держит syncOrderPayments.
UPDATE tenant.dds_movements m SET counterparty = s.alias, updated_at = now()
  FROM tenant.purchase_orders o JOIN tenant.suppliers s ON s.cabinet_id = o.cabinet_id AND s.id = o.supplier_id
 WHERE m.cabinet_id = o.cabinet_id AND m.source_kind = 'purchase' AND m.source_ref LIKE 'order:' || o.id || ':%'
   AND m.counterparty IS DISTINCT FROM s.alias;

COMMIT;
