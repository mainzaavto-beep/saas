# Справочник: внутренний артикул продавца — план работ

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (выбрано: native, по правилу владельца об экономии токенов).

**Goal:** главная строка справочника — внутренний артикул модели; к нему привязаны поставщики (названия), карточки WB/Ozon, позиции заказов (выбор из списка или текст) и фото.

**Architecture:** `tenant.supplier_articles` остаётся таблицей моделей (id = ключ товара `a:<id>`), добавляются `photo`, таблица `supplier_article_aliases` и `purchase_order_lines.article_id`. Всё сопоставление позиция → модель — в одной чистой функции `articleMatcher` (`lib/purchaseItems.js`), её используют «Товары в закупке», план, график денег, «Потребность».

**Tech Stack:** Next.js 14, PostgreSQL (RLS), node:test.

**Spec:** `docs/superpowers/specs/2026-11-16-internal-articles-directory-design.md`

## Global Constraints
- Миграция `db/migrations/082_internal_articles.sql`, идемпотентная, только добавляет.
- Фото: data-URL jpeg/png/webp, ≤ `PHOTO_MAX_CHARS` = 120 000, SVG нельзя — `validatePhotoInput` из `lib/productionPlan.js`.
- Проверки на БД — только кабинет #1. После правок `npm run build && systemctl restart saas-web`; `next dev` не запускать.
- Права записи справочника: `requireRole: "manager"` (как сейчас).

## Review Focus
1. Название поставщика совпадает с кодом/названием ДРУГОЙ модели → 400, а не тихое задвоение (тест `alias conflict`).
2. Модель удалена, а позиция хранит её `article_id` → позиция идёт по тексту (тест `dead article_id`).
3. Название модели у двух моделей одинаковое → по названию не сопоставляется (тест `ambiguous name`).
4. Регистр/пробелы в названии поставщика («  Бра  черн » = «бра черн») → то же сопоставление (тест `alias normalization`).
5. «Закупить» на `/purchase-need` не меняется — смоук `smoke-purchase-need` до/после.

---

### Task 1: Миграция + ядро сопоставления
**Files:** Create `db/migrations/082_internal_articles.sql`; Modify `lib/purchaseItems.js` (`articleMatcher`, `linkTargets`, `directoryUsage`, `buildItems`, `validateArticleInput`, новый `validateAliasInput`); Test `lib/__tests__/purchaseItems.test.mjs`.

**Interfaces — Produces:**
- directory item: `{ id, code, name, note, photo, aliases: [{id, supplier, code}], links: [...] }`.
- `articleMatcher(directory) → ({ article_id?, label, platform?, nm_id?, product_id? }) → article|null` — порядок: живой `article_id` → код → название модели (если уникально) → название поставщика → карточка.
- `linkTargets(directory) → ({ article_id?, label, variant }) → { article, targets }` — те же шаги 1–4 (без карточки).
- `validateAliasInput(raw) → {ok, value:{supplier, code}}`; `validateArticleInput` — ошибка «укажите внутренний артикул», `supplier` больше не возвращает.
- `directoryConflict(directory, { code?, name?, aliasCode? }, exceptArticleId) → string|null` — текст ошибки, если код/название поставщика уже ведёт к другой модели.
- `buildItems` row: `photo: art?.photo || line.photo`, `supplierArticle.photo`.

Шаги: тесты (Review Focus 1–4 + порядок шагов + linkTargets через alias) → красные → код → зелёные → миграция применена `PGPASSFILE=/root/.pgpass-admin psql -U postgres -h localhost -d saas -f …` → коммит.

### Task 2: Данные + API справочника
**Files:** Modify `lib/purchaseItemsData.js` (`loadDirectory` + photo/aliases), `app/api/cabinets/[id]/supplier-articles/route.js`.
POST: `create`/`update` (проверка `directoryConflict`), `delete` (мягко + жёстко aliases), `alias_add` (+ перенос `production_plan_photos['l:<norm>']` → photo модели, если пусто, и `money_schedule_products` `l:<norm>` → `a:<id>`, если нет своей), `alias_delete`, `photo_set`, `photo_clear`, `link_add`/`link_delete` — как были. `create` принимает необязательный `alias: {supplier, code}` (кнопка «Создать модель» из блока «Из заказов»).

### Task 3: Позиция заказа выбирает модель
**Files:** Modify `lib/purchaseOrders.js` (`validateLineInput` → `article_id`), `lib/purchaseOrdersData.js` (`LINE_COLS` + `l.article_id`), `app/api/cabinets/[id]/purchase-orders/route.js` (INSERT/UPDATE `article_id`, проверка живой модели), `lib/purchaseNeedData.js` (textLines + `article_id`); Create `app/cabinets/[id]/fin-purchases/[orderId]/ModelPicker.jsx`; Modify `OrderLines.jsx`.
Тест: `validateLineInput({…, article_id: "5"}).value.article_id === 5`, мусор → `null`.

### Task 4: Страница справочника + фото в плане/графике
**Files:** Rewrite `app/cabinets/[id]/supplier-articles/SupplierArticlesPage.jsx`; Modify `app/api/cabinets/[id]/production-plan/route.js` и `money-schedule/route.js` (`catalogPhotos` ← photo модели первым), `lib/productionPlan.js` `photoFor` (фото модели раньше фото плана), `production-plan` `photo_set` для ключа `a:<id>` пишет в модель.

### Task 5: Проверка и выкладка
Смоуки `smoke-purchase-items` (расширить: модель+2 поставщика+фото, позиция по названию поставщика и по `article_id`), `smoke-production-plan`, `smoke-money-schedule`, `smoke-purchase-need`; тесты `node --test lib/__tests__/*.test.mjs`; build + restart; AGENTS.md; коммит.
