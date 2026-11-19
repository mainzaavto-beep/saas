"""
SaaS-сборщик КАБИНЕТНЫХ РАСХОДОВ WB → tenant.wb_cabinet_costs (заявка №27/№28).

Агрегирует уже собранные строки tenant.wb_finance_report (от wb_finance.py) по
типу операции + дню → кабинетные расходы БЕЗ привязки к SKU (хранение, штрафы,
удержания, возмещения). Это то, что WB НЕ привязывает к товару и что по
контракту №27 нельзя размазывать по марже SKU.

Гранулярность: по дням (period_from = period_to = дата операции), заявка №28 —
дневной отчёт доступен на следующий день без недельного лага.

Знаки сумм нативные (SUM без ABS): сторно гасит начисление внутри дня; расходы
положительные, выплаты продавцу отрицательные. transport_compensation с 19.11.2026 —
РАСХОД (rebill_logistic_cost > 0), pvz_compensation — справка (см. комментарий к _SQL).

Маппинг cost_type → лейблы см. в app/api/cabinets/[id]/cabinet-costs/route.js (LABELS).
Период переписывается целиком (delete + insert, db_pg.replace_cabinet_costs_range):
повторный прогон даёт состояние, точно равное finance_report, даже если правила
разнесения по cost_type изменились. Без HTTP — чистый SQL.
"""
import os
import sys
from datetime import date, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db_pg


# Тип операции WB → cost_type. Порядок CASE важен (от специфичного к общему),
# т.к. 'Удержание' по bonus_type_name скрывает разные услуги (gotcha #148).
#
# Колонка суммы зависит от oper_name:
#   Хранение/Штраф/Удержание → storage_fee / penalty / deduction
#   «Возмещение издержек по перемещению/перевозке» → rebill_logistic_cost (> 0 = РАСХОД продавца,
#     вычитается из «Итого к оплате»). Фикс 19.11.2026, миграция 085: раньше брался ppvz_vw (< 0) и
#     статья считалась доходом. vw + vwNds этих строк = −rebill — зеркальная проводка WB, не деньги
#     продавцу (проба finance-api + сверка с недельными отчётами WB за октябрь 2026).
#   «Возмещение за выдачу и возврат на ПВЗ» → ppvz_vw: это вознаграждение пункту выдачи, которое
#     платит WB (к перечислению = 0, на выплату продавцу не влияет). Пишется для справки; канон
#     (lib/wbMetrics.js WB_COST_INFO_ONLY) в прибыль её не берёт.
_SQL = """\
WITH classified AS (
  SELECT
    substr(rr_dt,1,10) AS dt,
    CASE
      -- «Коррекция хранения» (storage_fee, < 0 = вернули) и «Обработка товара» (acceptance —
      -- платная приёмка) до 19.11.2026 не собирались: сторож scripts/check-wb-report-coverage.mjs.
      WHEN supplier_oper_name IN ('Хранение', 'Коррекция хранения') THEN 'storage'
      WHEN supplier_oper_name = 'Обработка товара' THEN 'supply'
      WHEN supplier_oper_name = 'Штраф'    THEN 'penalty'
      WHEN supplier_oper_name = 'Удержание'
           AND bonus_type_name LIKE '%%Баллы за отзывы%%'                THEN 'reviews'
      WHEN supplier_oper_name = 'Удержание'
           AND bonus_type_name LIKE '%%Продвижение%%'                    THEN 'promotion'
      WHEN supplier_oper_name = 'Удержание'
           AND (bonus_type_name LIKE '%%Джем%%'
                OR bonus_type_name LIKE '%%Premium Plus%%')              THEN 'subscription'
      WHEN supplier_oper_name = 'Удержание'
           AND bonus_type_name LIKE '%%утилиз%%'                         THEN 'deduction_other'
      -- Прочие «Удержания» разделяем по знаку, как это делает /pnl: положительное —
      -- удержание с продавца (расход), отрицательное — разовая выплата продавцу
      -- (например компенсация за пострадавший товар). В одном типе они гасили друг
      -- друга, и «Сводка» показывала итог, не сходящийся со «Сводкой по прибыли».
      WHEN supplier_oper_name = 'Удержание'
           AND COALESCE(deduction, 0) < 0                                THEN 'payout_other'
      WHEN supplier_oper_name = 'Удержание'                              THEN 'deduction_other'
      -- С 01.09.2026 WB зовёт её «…по перемещению и операционной обработке товара»
      -- (раньше «…по перевозке/по складским операциям с товаром») — ловим оба имени.
      WHEN supplier_oper_name LIKE 'Возмещение издержек по пере%%'        THEN 'transport_compensation'
      WHEN supplier_oper_name LIKE 'Возмещение за выдачу%%'              THEN 'pvz_compensation'
      -- «Добровольная компенсация при возврате» (srid вида defect:…): WB платит продавцу в
      -- «к перечислению», но это не продажа товара — wb_order_costs (только Продажа/Возврат) её не
      -- видит, прибыль её теряла (каб. #1 июнь–октябрь 2026: 7 строк, 11 821,50 ₽). Доход → payout_other.
      WHEN supplier_oper_name = 'Добровольная компенсация при возврате'  THEN 'payout_other'
      -- Программа лояльности (миграция 086): деньги — в cashback_* (forPay = 0).
      WHEN supplier_oper_name LIKE '%%омпенсаци%% скидки по программе лояльности' THEN 'loyalty_compensation'
      WHEN supplier_oper_name LIKE 'Сумма баллов%%Баллы за отзывы%%'     THEN 'reviews'
      WHEN supplier_oper_name LIKE 'Стоимость участия в программе лояльности%%'
        OR supplier_oper_name LIKE 'Сумма баллов%%'                      THEN 'loyalty_fee'
    END AS cost_type,
    CASE
      WHEN supplier_oper_name IN ('Хранение', 'Коррекция хранения') THEN COALESCE(storage_fee, 0)
      WHEN supplier_oper_name = 'Обработка товара' THEN COALESCE(acceptance, 0)
      WHEN supplier_oper_name = 'Штраф'    THEN COALESCE(penalty, 0)
      WHEN supplier_oper_name = 'Удержание' THEN COALESCE(deduction, 0)
      WHEN supplier_oper_name LIKE 'Возмещение издержек по пере%%' THEN COALESCE(rebill_logistic_cost, 0)
      WHEN supplier_oper_name LIKE 'Возмещение за выдачу%%'       THEN COALESCE(ppvz_vw, 0)
      WHEN supplier_oper_name = 'Добровольная компенсация при возврате'
        THEN CASE WHEN doc_type_name = 'Возврат' THEN 1 ELSE -1 END * COALESCE(ppvz_for_pay, 0)
      -- Знак — нативный для этой таблицы: расход > 0, доход < 0. Единая формула по всем трём полям,
      -- чтобы строка с суммой не в «своём» поле не потерялась.
      WHEN supplier_oper_name LIKE '%%лояльност%%' OR supplier_oper_name LIKE 'Сумма баллов%%'
        -- Строки с doc_type_name='Возврат' WB отдаёт с тем же (положительным) знаком, что и продажу —
        -- как ppvz_for_pay возвратов: компенсация 194 ₽ пришла 10.07 продажей и 14.07 возвратом по одному srid.
        THEN CASE WHEN doc_type_name = 'Возврат' THEN -1 ELSE 1 END
             * (COALESCE(cashback_amount, 0) + COALESCE(cashback_commission_change, 0) - COALESCE(cashback_discount, 0))
    END AS amount
  FROM tenant.wb_finance_report
  WHERE rr_dt IS NOT NULL
    AND substr(rr_dt,1,10) BETWEEN %s AND %s
    AND (
         supplier_oper_name IN ('Хранение','Коррекция хранения','Обработка товара','Штраф','Удержание')
      OR supplier_oper_name LIKE 'Возмещение издержек по пере%%'
      OR supplier_oper_name LIKE 'Возмещение за выдачу%%'
      OR supplier_oper_name LIKE '%%лояльност%%'
      OR supplier_oper_name LIKE 'Сумма баллов%%'
      OR supplier_oper_name = 'Добровольная компенсация при возврате'
    )
)
SELECT dt, cost_type, SUM(amount) AS amount
FROM classified
WHERE cost_type IS NOT NULL
GROUP BY dt, cost_type"""


def _aggregate_sql(start, end):
    """Агрегация tenant.wb_finance_report → rows cabinet_costs (по дням × тип).
    Возвращает list[dict] под db_pg.upsert_cabinet_costs_many."""
    rows = db_pg.query(_SQL, (start, end))
    out = []
    for r in rows:
        amount = r.get("amount")
        if amount is None:
            continue
        out.append({
            "cost_type":   r["cost_type"],
            "period_from": r["dt"],
            "period_to":   r["dt"],
            "amount":      float(amount),
            "detail":      None,
        })
    return out


def collect(start=None, end=None):
    """Агрегировать cabinet_costs. По умолчанию 7 дней до вчера."""
    yest = (date.today() - timedelta(days=1)).strftime("%Y-%m-%d")
    start = start or (date.today() - timedelta(days=7)).strftime("%Y-%m-%d")
    end = end or yest
    print(f"[wb_cabinet_costs] агрегация {start}…{end} из finance_report", flush=True)
    db_pg.init()
    rows = _aggregate_sql(start, end)
    # Переписываем период целиком: upsert оставил бы висеть строки со старым
    # cost_type, если правила разнесения поменялись или операция исчезла из отчёта.
    n = db_pg.replace_cabinet_costs_range(rows, start, end)
    print(f"[wb_cabinet_costs] записано {n} строк → tenant.wb_cabinet_costs", flush=True)
    print(f"##OBS rows={n} from={start} to={end}", flush=True)
    return n


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    args = sys.argv[1:]
    collect(args[0] if len(args) > 0 else None, args[1] if len(args) > 1 else None)
