-- 097: run_kind 'orders30m' — 30-минутный тик заказов/продаж WB (таймер saas-orders30m,
-- worker/run_saas_collect.sh orders30m, 2026-12-24). Полный прежний список — как 094.
-- Идемпотентно: пересоздание CHECK.
BEGIN;
ALTER TABLE jobs.collector_runs DROP CONSTRAINT IF EXISTS collector_runs_run_kind_check;
ALTER TABLE jobs.collector_runs ADD CONSTRAINT collector_runs_run_kind_check CHECK (run_kind IN
    ('main','stocks','metrics30m','references','backfill','systemd','manual','skuad','fbsstatus','cabinet','wbdelivery',
     'orders30m'));
COMMIT;
