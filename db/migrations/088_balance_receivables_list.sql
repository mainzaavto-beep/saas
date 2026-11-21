-- 088_balance_receivables_list.sql — дебиторка «Под вопросом» на странице «Баланс» (21.11.2026). Только добавляет.
-- Карточка была на странице, но POST её игнорировал — введённое терялось. Хранится списком в снапшоте даты
-- [{source, amount, note, received}]; в активы/net worth НЕ входит (как и раньше на экране).
ALTER TABLE tenant.balance_snapshot ADD COLUMN IF NOT EXISTS receivables_list JSONB NOT NULL DEFAULT '[]'::jsonb;
