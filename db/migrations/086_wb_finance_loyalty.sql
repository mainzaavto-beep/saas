-- 086: суммы программы лояльности WB из finance-api (19.11.2026).
-- Строки «Компенсация скидки по программе лояльности», «Стоимость участия в программе лояльности»,
-- «Сумма баллов, удержанных в рамках акции "Баллы за отзывы"» несут деньги ТОЛЬКО в полях
-- cashbackDiscount / cashbackCommissionChange / cashbackAmount (forPay, vw = 0). Без них статьи
-- лежали в отчёте нулями и не попадали ни в прибыль, ни в прогноз выплат (сверка с недельными
-- отчётами WB за октябрь 2026: +6 399,00 / −505,08 / −300,00 ₽).
BEGIN;
ALTER TABLE tenant.wb_finance_report ADD COLUMN IF NOT EXISTS cashback_discount DOUBLE PRECISION;
ALTER TABLE tenant.wb_finance_report ADD COLUMN IF NOT EXISTS cashback_amount DOUBLE PRECISION;
ALTER TABLE tenant.wb_finance_report ADD COLUMN IF NOT EXISTS cashback_commission_change DOUBLE PRECISION;
COMMIT;
