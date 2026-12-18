-- 094: карта доставки WB — справочник точек (города) и ежедневные снимки обещанного срока доставки
-- с витрины WB (сборщик wb_delivery_probe, браузер на сервере). Идемпотентно.
-- Спека docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md.
-- dest — внутренний код зоны доставки WB, снят из списка ПВЗ (scripts/wb-delivery-find-dest.py, 18.12.2026).
-- subject — как wb_orders.region_name, fo — как wb_orders.okrug_name, cluster — как shared.region_to_cluster.cluster.
BEGIN;

CREATE TABLE IF NOT EXISTS shared.wb_geo_points (
    code      TEXT PRIMARY KEY,
    city      TEXT NOT NULL,
    subject   TEXT NOT NULL,
    fo        TEXT NOT NULL,
    cluster   TEXT NOT NULL,
    dest      BIGINT,
    lat       DOUBLE PRECISION,
    lon       DOUBLE PRECISION,
    sort      INT,
    is_active BOOLEAN NOT NULL DEFAULT true
);

INSERT INTO shared.wb_geo_points (code, city, subject, fo, cluster, dest, lat, lon, sort) VALUES
 ('msk','Москва','Москва','Центральный федеральный округ','Центральный',1259570980,55.7558,37.6173,1),
 ('vrn','Воронеж','Воронежская область','Центральный федеральный округ','Центральный',12358289,51.6608,39.2003,2),
 ('spb','Санкт-Петербург','Санкт-Петербург','Северо-Западный федеральный округ','Северо-Западный',-1198054,59.9386,30.3141,3),
 ('kzn','Казань','Республика Татарстан','Приволжский федеральный округ','Приволжский',1259571167,55.7963,49.1088,4),
 ('sam','Самара','Самарская область','Приволжский федеральный округ','Приволжский',-284542,53.1959,50.1002,5),
 ('krd','Краснодар','Краснодарский край','Южный федеральный округ','Южный и Северо-Кавказский',12358082,45.0355,38.9753,6),
 ('mkh','Махачкала','Республика Дагестан','Северо-Кавказский федеральный округ','Южный и Северо-Кавказский',-5921133,42.9849,47.5047,7),
 ('ekb','Екатеринбург','Свердловская область','Уральский федеральный округ','Уральский',-5817698,56.8389,60.6057,8),
 ('nsk','Новосибирск','Новосибирская область','Сибирский федеральный округ','Дальневосточный и Сибирский',-364764,55.0302,82.9204,9),
 ('krs','Красноярск','Красноярский край','Сибирский федеральный округ','Дальневосточный и Сибирский',-5854093,56.0153,92.8932,10),
 ('khb','Хабаровск','Хабаровский край','Дальневосточный федеральный округ','Дальневосточный и Сибирский',-1785054,48.4802,135.0719,11),
 ('vvo','Владивосток','Приморский край','Дальневосточный федеральный округ','Дальневосточный и Сибирский',1259571108,43.1155,131.8855,12)
ON CONFLICT (code) DO UPDATE SET
    city = EXCLUDED.city, subject = EXCLUDED.subject, fo = EXCLUDED.fo, cluster = EXCLUDED.cluster,
    dest = EXCLUDED.dest, lat = EXCLUDED.lat, lon = EXCLUDED.lon, sort = EXCLUDED.sort;

GRANT SELECT ON shared.wb_geo_points TO saas_app, saas_ro, panel_local_ro;

CREATE TABLE IF NOT EXISTS tenant.wb_delivery_probe (
    cabinet_id   BIGINT NOT NULL,
    probe_date   DATE NOT NULL,
    point_code   TEXT NOT NULL,
    nm_id        BIGINT NOT NULL,
    size_name    TEXT NOT NULL,
    wh_id        BIGINT,
    dist_km      INT,
    hours        INT,          -- time1 + time2: обещанный срок, часы
    time1        INT,
    time2        INT,
    qty_at_wh    INT,          -- остаток размера на складе отгрузки
    in_stock     BOOLEAN NOT NULL,
    collected_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (cabinet_id, probe_date, point_code, nm_id, size_name)
);
CREATE INDEX IF NOT EXISTS wb_delivery_probe_date_idx ON tenant.wb_delivery_probe (cabinet_id, probe_date);

DO $$
DECLARE t TEXT := 'wb_delivery_probe';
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
    EXECUTE 'GRANT SELECT ON shared.wb_geo_points TO saas_triage';
  END IF;
END $$;

-- run_kind 'wbdelivery' для таймера saas-wb-delivery (полный прежний список — как 058).
ALTER TABLE jobs.collector_runs DROP CONSTRAINT IF EXISTS collector_runs_run_kind_check;
ALTER TABLE jobs.collector_runs ADD CONSTRAINT collector_runs_run_kind_check CHECK (run_kind IN
    ('main','stocks','metrics30m','references','backfill','systemd','manual','skuad','fbsstatus','cabinet','wbdelivery'));

COMMIT;
