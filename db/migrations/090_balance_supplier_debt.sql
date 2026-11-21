-- 090_balance_supplier_debt.sql — «Долг поставщикам» (авто) в пассивах «Баланса» (21.11.2026). Только добавляет.
-- Неоплаченное по заказам закупки (lib/purchaseOrdersData.js ordersPayable); в снапшот — значение на момент записи.
ALTER TABLE tenant.balance_snapshot ADD COLUMN IF NOT EXISTS supplier_debt NUMERIC(14,2) DEFAULT 0;
