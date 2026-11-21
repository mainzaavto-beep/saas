-- 089_balance_in_production.sql — статья «В производстве» в активах «Баланса» (21.11.2026). Только добавляет.
-- Неотправленные штуки живых заказов закупки × себестоимость (lib/purchaseOrdersData.js ordersInProduction);
-- в снапшот пишется значение на момент сохранения — для истории.
ALTER TABLE tenant.balance_snapshot ADD COLUMN IF NOT EXISTS in_production NUMERIC(14,2) DEFAULT 0;
