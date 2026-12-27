"""Какие рекламные кампании Ozon НЕ считаются расходом продавца (решение владельца 25.12.2026).

«Ad-Fashion_Бонусы на продвижение товаров-новинок FBO» — продвижение за счёт Ozon (оплачено бонусами):
в прибыль, Сводку, прогноз и ДРР не входит. Сырые таблицы (tenant.ozon_daily_campaign_ad,
tenant.ozon_daily_sku_ad) хранят кампанию как есть; исключение — только в агрегатах ad_spend:
кабинет × день (ozon_efficiency → ozon_daily_efficiency) и товар × день (db_pg.recompute_ozon_daily_ad →
ozon_daily_metrics). Бонусы, списанные на ОБЫЧНЫЕ кампании (отчёт /statistics/expense, bonusSpent), по
решению владельца остаются расходом (вариант «только Ad-Fashion»). Новая такая программа Ozon —
дописать подстроку сюда; окна пересчёта (14 дн у ozon_efficiency, окно ozon_sku_ad) подтянут историю.
Селф-тест: python3 worker/ozon_ad_rules.py
"""

EXCLUDED_CAMPAIGN_SUBSTRINGS = ("Ad-Fashion",)


def is_excluded(name):
    n = (name or "").lower()
    return any(s.lower() in n for s in EXCLUDED_CAMPAIGN_SUBSTRINGS)


def excluded_name_sql(col="campaign_name"):
    """SQL-условие «кампания исключена» (без параметров; подстроки — константы этого модуля).
    Без знака % (ILIKE '%…%' ломал бы psycopg-подстановку %s в том же запросе) — strpos по lower()."""
    parts = [f"strpos(lower(COALESCE({col},'')), lower('{s.replace(chr(39), chr(39) * 2)}')) > 0"
             for s in EXCLUDED_CAMPAIGN_SUBSTRINGS]
    return "(" + " OR ".join(parts) + ")" if parts else "false"


if __name__ == "__main__":
    assert is_excluded("Ad-Fashion_Бонусы на продвижение товаров-новинок FBO")
    assert is_excluded("ad-fashion что-то")
    assert not is_excluded("Сердце белый L 6685051427")
    assert not is_excluded(None)
    assert excluded_name_sql() == "(strpos(lower(COALESCE(campaign_name,'')), lower('Ad-Fashion')) > 0)"
    assert "%" not in excluded_name_sql()
    print("ALL PASS")
