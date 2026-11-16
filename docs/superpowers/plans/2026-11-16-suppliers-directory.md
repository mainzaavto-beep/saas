# Справочник поставщиков и скрытие поставщиков — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Справочник поставщиков (контакты) только для владельцев; всем остальным сервер отдаёт условное имя
поставщика и модель вместо кода фабрики.

**Architecture:** Таблица `tenant.suppliers` (настоящее имя + условное + контакты) и `supplier_id` в четырёх
таблицах; текстовые колонки поставщика остаются и синхронизируются с `suppliers.name`. Маска — один чистый модуль
`lib/supplierPrivacy.js`: роуты считают всё по настоящим данным, а ответ для не-владельца пропускают через маску
(поставщик по нормализованному имени → условное; текст позиции → модель или «Товар без модели»; ключ `l:<текст>` →
`h:<HMAC>`). Записи менеджера по `h:`-ключу сервер переводит обратно.

**Tech Stack:** Next.js 14 (App Router), PostgreSQL + RLS, `node:test`, `node:crypto` (HMAC-SHA256).

**Spec:** `docs/superpowers/specs/2026-11-16-suppliers-directory-design.md`

## Global Constraints

- Тайна = настоящее имя поставщика, контакты, `supplier_article_aliases.code`, `purchase_order_lines.label`,
  `production_plan_items.label`, всё выведенное из них (ключи `l:…`, подписи, фильтры, Excel, `counterparty` ДДС).
- Видит тайну только роль `owner`. `manager`/`viewer` — маска. Маска на сервере, на выходе роута, после расчётов.
- Условное имя по умолчанию «Поставщик N». Непривязанная позиция у не-владельца — «Товар без модели».
- Миграция `084_suppliers.sql` идемпотентна, только добавляет; `suppliers` — RLS `tenant_iso_suppliers`,
  БЕЗ `panel_local_ro_cab1`, `REVOKE ALL … FROM saas_triage` (как 076).
- Все эксперименты, смоуки, ручные записи — только кабинет #1. Запись в БД руками — `PGPASSFILE=/root/.pgpass-admin`.
- Бэкап боевого файла перед правкой в `/opt/agentsDB/backups/<имя>.20261116_HHMMSS.bak`.
- Не гонять `next dev` в каталоге прода; после правок — `npm run build && systemctl restart saas-web`.
- Пустой `catch {}` без `console.error` запрещён.
- `git add` — только явным списком своих файлов.

## Review Focus

1. Менеджер сохраняет позицию/шапку заказа с замаскированным текстом — настоящий `label`/`supplier` не меняется (тест в Task 4).
2. Поиск/фильтр менеджера (`?supplier=`, `?q=` на `/deliveries`, `/purchases`, Excel «Потребности») по настоящему коду ничего не находит (смоук Task 7).
3. Переименование/объединение поставщика: тексты в заказах, справочнике, плане, архиве и `counterparty` ДДС заказов идут за ним (тест Task 3).
4. Поставщик в тексте, которого нет в `suppliers` (появился в обход), у менеджера показывается как «Поставщик без карточки», а не настоящим текстом (тест Task 2).
5. Итоги страниц (шт, ₽) у менеджера и владельца совпадают — группировка по `h:`-ключам 1:1 с `l:` (смоук Task 7).

---

### Task 1: Миграция 084

**Files:**
- Create: `db/migrations/084_suppliers.sql`

- [ ] **Step 1:** Написать миграцию: `tenant.suppliers (cabinet_id BIGINT, id BIGSERIAL, name TEXT NOT NULL, alias TEXT NOT NULL,
  contact_person, phone, wechat, cargo_address, note TEXT, deleted_at, created_at, updated_at, PK (cabinet_id,id))`; уникальные
  индексы среди живых: `(cabinet_id, lower(btrim(name)))`, `(cabinet_id, lower(btrim(alias)))` `WHERE deleted_at IS NULL`.
  `ADD COLUMN IF NOT EXISTS supplier_id BIGINT` в `purchase_orders`, `supplier_article_aliases`, `production_plan_items`, `purchases`
  (без FK — мягкое удаление). RLS-блок по образцу 082, но без `panel_local_ro` и с `REVOKE ALL ON tenant.suppliers FROM saas_triage`.
  Перенос: для каждого кабинета — различные непустые `btrim(supplier)` из четырёх таблиц (сравнение `lower(btrim)`), порядок —
  по первому появлению (`min(created_at)`), `INSERT … ON CONFLICT DO NOTHING` с `alias = 'Поставщик ' || row_number`, затем
  `UPDATE … SET supplier_id` по `lower(btrim)`. Повторный запуск ничего не дублирует.
- [ ] **Step 2:** Применить: `PGPASSFILE=/root/.pgpass-admin psql -h localhost -U postgres -d saas -v ON_ERROR_STOP=1 -f db/migrations/084_suppliers.sql` — дважды, второй раз без изменений.
- [ ] **Step 3:** Проверить: `psql -U saas_ro … -c "select id,name,alias from tenant.suppliers where cabinet_id=1"` — по строке на каждый
  различный текст (на 16.11: Фабрика Kailyn, Kailyn, Фабрика N528, wxid_…, LLJ…, hanyoushune2009, TEST_LIFECYCLE), и
  `select count(*) from tenant.purchase_orders where supplier is not null and supplier_id is null` = 0.
- [ ] **Step 4:** Commit `feat(suppliers): миграция 084 — справочник поставщиков и supplier_id`.

### Task 2: Чистый модуль маски

**Files:**
- Create: `lib/supplierPrivacy.js`, `lib/__tests__/supplierPrivacy.test.mjs`

**Interfaces — Produces:**
- `isOwner(role) → boolean`
- `makePrivacy({ role, suppliers: [{id,name,alias}], directory, secret }) → ctx` — `directory` как `loadDirectory()`.
- `ctx.owner: boolean`
- `ctx.supplier(text|null) → string|null` — owner: как есть; иначе alias по `normLabel(text)` → `NO_CARD = "Поставщик без карточки"`; пусто → null.
- `ctx.label(text, { article_id } = {}) → string` — owner: как есть; иначе `articleMatcher` → `"<code> · <name>"` (или `code`, если имени нет), иначе `NO_MODEL = "Товар без модели"`.
- `ctx.key(key) → string` — `l:<t>` → `h:` + первые 16 hex HMAC-SHA256(secret, t); прочее и owner — как есть.
- `ctx.unkey(key, knownLabelKeys: string[]) → string|null` — `h:` → соответствующий `l:` из списка, `a:`/`l:`(owner) — как есть, иначе null.
- `ctx.entry(obj) → obj` — копия; маскирует, если есть, поля `supplier`, `label` (с `article_id`), `groupKey`; `groupLabel` → `ctx.label` только когда `groupKey` начинается с `l:`; `suppliers: string[]` → map `supplier`; `supplierArticle.aliases` удаляет. Owner — тот же объект.
- `ctx.keys(map) → map` — ключи объекта через `ctx.key`.
- Константы `NO_MODEL`, `NO_CARD`.

- [ ] **Step 1: тесты** `supplierPrivacy.test.mjs` (node:test):
  - owner: `entry({supplier:"Фабрика N528", label:"NG25180 Черный", groupKey:"l:ng25180 черный"})` возвращает то же.
  - manager: supplier → `"Поставщик 3"`; label, совпавший с alias модели BK011 → `"BK011 · Цветочек-танго-черный"`; несовпавший → `"Товар без модели"`; `groupKey` `l:x` → `/^h:[0-9a-f]{16}$/`, не содержит `x`; два разных текста → разные ключи; один текст дважды → один ключ; `groupKey "a:5"` не меняется.
  - manager: неизвестный поставщик `"wxid_zzz"` → `"Поставщик без карточки"`.
  - `unkey(key("l:abc"), ["l:abc","l:def"]) === "l:abc"`; неизвестный `h:` → null.
  - JSON.stringify(entry(...)) у manager не содержит ни `N528`, ни `NG25180`.
- [ ] **Step 2:** `node --test lib/__tests__/supplierPrivacy.test.mjs` → FAIL (нет модуля).
- [ ] **Step 3:** Реализовать (импорт `articleMatcher`, `normLabel` из `lib/purchaseItems.js`; `createHmac` из `node:crypto`).
  Секрет в роутах — `process.env.SAAS_SESSION_SECRET`; хелпер `loadPrivacy(role)` (async, в `lib/suppliersData.js`, Task 3) собирает ctx.
- [ ] **Step 4:** Тест → PASS. Commit `feat(suppliers): маска поставщика и кода фабрики для не-владельца`.

### Task 3: Данные поставщиков, роут и страница «Поставщики»

**Files:**
- Create: `lib/suppliersData.js`, `lib/suppliers.js` (валидация, чистое), `lib/__tests__/suppliers.test.mjs`,
  `app/api/cabinets/[id]/suppliers/route.js`, `app/cabinets/[id]/suppliers/page.js`, `app/cabinets/[id]/suppliers/SuppliersPage.jsx`
- Modify: `lib/cabinetNav.js` (пункт `{ key:"suppliers", label:"Поставщики", icon:"🏭"?, href:"/suppliers", roles:["owner"] }` в «Закупки» после «Справочник артикулов»), `lib/__tests__/roleGuards.test.mjs` (`"suppliers"` в `OWNER_ONLY`)

**Interfaces — Produces:**
- `validateSupplierInput(raw) → {ok, value:{name, alias, contact_person, phone, wechat, cargo_address, note}} | {ok:false, error}` (name обязателен ≤200, alias ≤60 или пусто → назначит data-слой, прочие ≤500).
- `nextAlias(existingAliases: string[]) → "Поставщик N"` (N = max+1 по «Поставщик \d+»).
- `loadSuppliers() → [{id,name,alias,contact_person,phone,wechat,cargo_address,note}]` (живые).
- `loadPrivacy(role) → ctx` (Task 2 `makePrivacy` с `loadSuppliers()` и `loadDirectory()`).
- `createSupplier(v) → id`, `updateSupplier(id, v)` — при смене `name` обновляет текст `supplier` во всех 4 таблицах по `supplier_id` и вызывает `syncOrderPayments` по каждому живому заказу этого поставщика.
- `deleteSupplier(id)` → ошибка «есть живые заказы — сначала объедините», иначе `deleted_at`.
- `mergeSuppliers(fromId, toId)` — `supplier_id`+текст во всех 4 таблицах → `to`, `from` мягко удалить, ресинк ДДС заказов.
- `ensureSupplierId(name) → id` — найти по `lower(btrim)` или создать с `nextAlias` (используется при записи заказов/плана/алиасов).
- `supplierProducts(id) → { models:[{id,code,name,aliasCodes}], lines:[{label, model, variants:[], qty, lastOrderDt, orderIds}] }`.
- Роут `suppliers`: GET `?id=` → карточка + `supplierProducts`; без id → список с `orders`, `lastOrderDt`. POST `create|update|delete|merge`. `requireRole: "owner"` на GET и POST.

- [ ] **Step 1: тесты** `suppliers.test.mjs`: `validateSupplierInput({})` → ошибка про имя; `nextAlias(["Поставщик 2","Поставщик 7","Иван"]) === "Поставщик 8"`; `nextAlias([]) === "Поставщик 1"`.
- [ ] **Step 2:** FAIL → реализовать `lib/suppliers.js` → PASS.
- [ ] **Step 3:** `lib/suppliersData.js` + роут + `roleGuards`/`cabinetNav`; `node --test lib/__tests__/roleGuards.test.mjs lib/__tests__/cabinetNav.test.mjs` → PASS.
- [ ] **Step 4:** Страница: список (поиск, «Добавить», «Объединить» — выбор «кого в кого»), карточка (правка полей на месте,
  блок «Что делает для нас», заказы со ссылками на `/fin-purchases/<id>`, подсказка «N позиций без модели — менеджеры видят их как
  „Товар без модели“» со ссылкой на `/supplier-articles`). Стиль — `C`/`soft` из `lib/palette.js`, `{ cabinetId }` пропом (D1–D3, D7).
- [ ] **Step 5:** Commit `feat(suppliers): справочник поставщиков — роут и страница (только владелец)`.

### Task 4: Заказы закупки — выбор поставщика, права, маска, ДДС

**Files:**
- Modify: `app/api/cabinets/[id]/purchase-orders/route.js`, `lib/purchaseOrdersData.js` (`ORDER_COLS` + `supplier_id`),
  `lib/paymentCalendarData.js:86` (counterparty), `app/cabinets/[id]/fin-purchases/OrdersPage.jsx`,
  `app/cabinets/[id]/fin-purchases/[orderId]/{OrderPage,OrderLines}.jsx`
- Create: `lib/__tests__/supplierWriteGuard.test.mjs`, `scripts/resync-order-counterparty.mjs`

**Interfaces — Consumes:** `loadPrivacy`, `ensureSupplierId`, `loadSuppliers` (Task 3). **Produces:** `OWNER_ORDER_ACTIONS = ["create","delete","line_add","line_copy","line_delete"]`, `stripSupplierSecrets(body, role)` в `lib/supplierPrivacy.js` (удаляет `supplier`, `supplier_id`, `supplier_contact`, `label`, `article_id`, `platform`, `nm_id`, `product_id`, `price_cny` для не-владельца).

- [ ] **Step 1: тест** `supplierWriteGuard.test.mjs`: `stripSupplierSecrets({label:"x",supplier:"y",stage:"ready"},"manager")` → `{stage:"ready"}`; owner — без изменений; исходник роута `purchase-orders` содержит проверку `OWNER_ORDER_ACTIONS` до первого `action ===` (регэксп по тексту, как `roleGuards`).
- [ ] **Step 2:** FAIL → реализовать → PASS.
- [ ] **Step 3:** Роут: не-владелец + действие из `OWNER_ORDER_ACTIONS` → 403 «заказы ведут владельцы»; тело не-владельца через `stripSupplierSecrets`.
  `create`/`update` владельца: принимают `supplier_id` (или `supplier` текстом → `ensureSupplierId`), пишут и `supplier_id`, и `supplier = suppliers.name`.
  GET: список/карточка/фильтр `?supplier=` — для не-владельца фильтр сравнивает с `ctx.supplier(order.supplier)`; `order.supplier`, `lines[].label`,
  `suppliers[]` — через ctx; владельцу дополнительно `supplierOptions: loadSuppliers()` (id, name, alias).
- [ ] **Step 4:** `syncOrderPayments`: counterparty = условное имя (`SELECT alias FROM tenant.suppliers WHERE id = o.supplier_id`, нет — `o.supplier`).
  Скрипт `scripts/resync-order-counterparty.mjs <cab>` (admin pgpass): `UPDATE tenant.dds_movements SET counterparty = <alias>` для `source_ref LIKE 'order:<id>:%'`
  по каждому заказу кабинета, суммы и статусы не трогает; печатает число строк. Запустить на #1: `PGPASSFILE=/root/.pgpass-admin node scripts/resync-order-counterparty.mjs 1`.
- [ ] **Step 5:** UI: шапка заказа — селект поставщика (условное · настоящее) + «+ новый» (владельцу); не-владельцу — текст только для чтения,
  кнопок «новый заказ», «добавить/копировать/удалить позицию» нет, поле названия позиции и выбор модели — только чтение.
- [ ] **Step 6:** `PGPASSFILE=/root/.pgpass-admin node scripts/smoke-purchase-orders.mjs 1` → зелёный. Commit `feat(suppliers): заказы выбирают поставщика из справочника; менеджеру — условное имя`.

### Task 5: Маска в остальных роутах чтения

**Files (Modify):** `app/api/cabinets/[id]/{purchase-items,production-plan,money-schedule,deliveries,purchases,purchase-need,supplier-articles}/route.js`,
`lib/purchaseNeedXlsx.js` (если читает `label` напрямую — брать из замаскированного `out`), страницы
`production-plan/ProductionPlanPage.jsx`, `supplier-articles/SupplierArticlesPage.jsx` (скрыть недоступные не-владельцу кнопки).

- [ ] **Step 1:** `purchase-items`: `rows.map(ctx.entry)` (+ `parts` без изменений), `suppliers` из замаскированных строк.
- [ ] **Step 2:** `production-plan` GET: `entries.map(ctx.entry)`, `photos = ctx.keys(photos)`, `catalogPhotos` как есть, `articles` — без `supplier`.
  POST: `create`/`update`/`delete` — 403 не-владельцу; `create`/`update` владельца — `supplier_id = ensureSupplierId(supplier)`.
  `photo_set`/`photo_clear`: `key = ctx.unkey(b.key, knownLabelKeys)` где `knownLabelKeys` — `l:`-ключи из `buildItems` + `planEntries`; null → 400 «товар не найден».
- [ ] **Step 3:** `money-schedule` GET: `outflows`, `qtyEntries`, `planNoCost` → `ctx.entry`; `settings`, `photos` → `ctx.keys`; `suppliers` из замаскированного.
  POST `product_set`: `key` через `ctx.unkey` (те же известные ключи).
- [ ] **Step 4:** `deliveries`: строки отправок — `name` собрать из `ctx.supplier(s.supplier)`, `lines[].label` → `ctx.label`; фильтр `q` применять ПОСЛЕ маски.
- [ ] **Step 5:** `purchases` (архив): для не-владельца `items[].supplier` и `facets.vendors[].v` → `ctx.supplier`; параметр `vendor` у не-владельца сравнивается с alias (перевести alias → name через `loadSuppliers` перед SQL).
- [ ] **Step 6:** `purchase-need`: `orderedUnlinked[]`/`plannedUnlinked[]` — `label → ctx.label`, затем одинаковые «Товар без модели» складываются по `qty`; Excel — из того же `out`.
- [ ] **Step 7:** `supplier-articles` GET не-владельцу: `items[].aliases` удалить, `usage` без названий, `unbound = []`, `suppliers = []`.
  POST не-владельца: `alias_add`, `alias_delete` → 403; `create` — без `alias`. Владелец: `insertAlias` пишет `supplier_id = ensureSupplierId(alias.supplier)`.
- [ ] **Step 8:** Существующие смоуки зелёные: `smoke-purchase-items`, `smoke-production-plan`, `smoke-money-schedule`, `smoke-deliveries`, `smoke-purchase-need`, `smoke-sales-plan-article` (каждый `PGPASSFILE=/root/.pgpass-admin node scripts/<имя>.mjs 1`).
  Если смоук создаёт партию плана/модель под менеджером — он должен делать это под владельцем; правка смоука допустима.
- [ ] **Step 9:** Commit `feat(suppliers): маска поставщика и кода фабрики во всех страницах закупок`.

### Task 6: Гард «роут не забыл маску»

**Files:** Create `lib/__tests__/supplierPrivacyGuard.test.mjs`

- [ ] **Step 1:** Тест: каждый роут из списка `["purchase-orders","purchase-items","production-plan","money-schedule","deliveries","purchases","purchase-need","supplier-articles"]` импортирует `loadPrivacy`; и любой роут в `app/api/cabinets/[id]`, в чьём тексте есть `loadAllBundles` или `supplier_article_aliases` или `purchase_orders`, входит в этот список либо в `OWNER_ONLY` (`suppliers`, `purchase-orders/files`, `balance`).
- [ ] **Step 2:** `node --test lib/__tests__/*.test.mjs` → всё зелёное (кроме заранее известного красного `ddsGuard` — сверить, что он красный по старой причине). Commit.

### Task 7: Смоук утечек, деплой, документация

**Files:** Create `scripts/smoke-suppliers.mjs`; Modify `AGENTS.md` (строка в TL;DR + абзац в «Закупки»), `docs/metrics-contract.md` не трогаем.

- [ ] **Step 1:** Смоук (по образцу `smoke-purchase-order-files.mjs`, временный менеджер, только #1): создать поставщика с секретами
  `SECRET_SUP_<rand>`, телефон/WeChat `SECRET_TEL_<rand>`, заказ с позицией `SECRET_CODE_<rand> M` и отправкой (arrived), алиас модели
  `SECRET_ALIAS_<rand>`, партию плана `SECRET_PLAN_<rand>`. Под менеджером GET: `purchase-orders` (список, `?id=`, `?supplier=SECRET`),
  `purchase-items`, `production-plan`, `money-schedule`, `deliveries` (и `?q=SECRET_CODE`), `purchases`, `purchase-need` (JSON и xlsx как текст
  распакованного `sharedStrings.xml`), `supplier-articles`, `payment-calendar`/`dds` за месяц заказа → ни одной подстроки `SECRET_`.
  Под владельцем — `SECRET_SUP` и `SECRET_CODE` встречаются. `suppliers` под менеджером → 403; POST менеджера `line_update {label:"X"}` →
  label в БД прежний; `line_add`/`create` → 403. Итоги `purchase-items.totals` и Σ `money-schedule.outflows` у менеджера = у владельца.
  Уборка: всё созданное удалить, отпечаток чужих строк до/после совпадает.
- [ ] **Step 2:** `npm run build && systemctl restart saas-web`; `curl -s -o /dev/null -w '%{http_code}' localhost:3200/` → 200.
- [ ] **Step 3:** `PGPASSFILE=/root/.pgpass-admin node scripts/smoke-suppliers.mjs 1` → зелёный; повторить смоуки Task 5 Step 8.
- [ ] **Step 4:** AGENTS.md: строка TL;DR «Справочник поставщиков (только owner) и маска для сотрудников» → файлы/миграция/смоук; абзац с правилом
  «новый роут, отдающий заказы/позиции/алиасы, обязан пропускать ответ через `loadPrivacy` (гард `supplierPrivacyGuard`)».
- [ ] **Step 5:** Commit `feat(suppliers): смоук утечек, документация`.
