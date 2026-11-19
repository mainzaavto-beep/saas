-- 085: отчёт реализации WB — расход «Возмещение издержек по перемещению и операционной обработке товара»
-- (19.11.2026). finance-api отдаёт его в поле rebillLogisticCost (> 0 = удержание с продавца, вычитается из
-- «Итого к оплате»), а vw + vwNds тех же строк = −rebillLogisticCost (зеркальная проводка WB, не деньги
-- продавцу). До этой миграции поле не собиралось, и статья считалась ДОХОДОМ по ppvz_vw (сверка с недельными
-- отчётами WB за октябрь 2026: расход 12 170,49 ₽ против +9 975,82 ₽ в панели). Только добавляет колонки.
BEGIN;
ALTER TABLE tenant.wb_finance_report ADD COLUMN IF NOT EXISTS rebill_logistic_cost DOUBLE PRECISION;
ALTER TABLE tenant.wb_finance_report ADD COLUMN IF NOT EXISTS ppvz_vw_nds DOUBLE PRECISION;
COMMIT;
