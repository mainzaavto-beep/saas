# План заказов — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Страница «План заказов»: из плана продаж по моделям — предложения «сколько заказать» на даты раз в N дней, по размерам, с кнопкой «В производственный план».

**Architecture:** Чистое ядро `lib/orderPlan.js` (симуляция остатка по дням, слоты, размеры) + адаптер `lib/orderPlanData.js` (собирает спрос, остаток, поступления из существующих источников) + роут `app/api/cabinets/[id]/order-plan` (GET расчёт, POST `place` → партии плана) + страница. Поступления берутся из тех же записей, что строит «Производственный план» (`orderEntries`/`planEntries`), остаток МП/ФФ — из функций, вынесенных из `lib/purchaseNeedData.js`.

**Tech Stack:** Next.js 14 App Router, PostgreSQL (RLS через `withCabinet`/`tenantQuery`), тесты `node --test`, смоуки `scripts/smoke-*.mjs`.

**Spec:** `docs/superpowers/specs/2026-11-20-order-plan-design.md`

## Global Constraints

- Только кабинет #1 для любых записей (смоуки, привязки). Боевые кабинеты клиентов не трогать.
- Дефолты: шаг 14 дн; производство `PROD_DAYS_DEFAULT`=30, доставка `DELIVERY_DAYS_DEFAULT`=25 (`lib/purchaseItems.js`, не копировать числа); запас 14 дн; первый заказ — ближайший понедельник ≥ сегодня (МСК, `todayMsk`); окно долей размеров 60 дн.
- Спрос = `sales_plan.qty_plan` (продажи), Σ WB+Ozon, `status <> 'archived'`, под `planInDirectorySql`.
- Остатки/«заказано» — только из общих источников; цифры «Потребности» (`/purchase-need`) не меняются (смоук `scripts/smoke-purchase-need.mjs 1` зелёный до и после).
- Запись партий — только owner; ответ GET — через `loadPrivacy` (гард `lib/__tests__/supplierPrivacyGuard.test.mjs`).
- Пустой `catch {}` без `console.error` запрещён. Хуки React — до ранних `return` (D7). fetch-URL — в backticks с `${cabinetId}` (D3).
- После правок `app/`/`lib/`: `npm run build && systemctl restart saas-web`. `next dev` в каталоге прода не запускать.
- Бэкап боевого файла перед правкой → `/opt/agentsDB/backups/<имя>.<YYYYMMDD_HHMMSS>.bak`.
- `git add` — только явный список файлов задачи.

## Review Focus

1. Модель без привязанных карточек — остаток 0, размеров нет: строка видна с пометкой «нет карточек», предложение считается от нуля, без падения. → тест в Task 2 `buildOrderPlan: модель без карточек`.
2. Приезд заказанного в прошлом, но не принят (просрочен) — считается приездом «сегодня», а не теряется. → Task 2 `просроченный приезд = сегодня`.
3. Месяц плана, где у модели 0 / строки нет — спрос 0 на этот месяц, слоты не ломаются; слоты после конца плана не строятся. → Task 2 `конец горизонта плана`.
4. Повторное нажатие кнопки на тот же слот (двойной клик, вторая вкладка) — второй раз предложение уже ≈ 0; роут не принимает пустую партию (qty 0 → 400). → Task 4 смоук `повторное place`.
5. Позиция заказа/партия плана, не сопоставленная с моделью (`groupKey` вида `l:`/`h:`) — в расчёт не идёт и выводится списком `unmatched`. → Task 2 `несопоставленное — в unmatched`.

---

### Task 1: Привязка карточек и названий у поставщика (данные кабинета #1)

**Files:**
- Create: `scripts/suggest-article-links.mjs`

**Interfaces:**
- Produces: заполненные `tenant.supplier_article_links` и `tenant.supplier_article_aliases` для BK001–BK011 (#1).

- [ ] **Step 1:** Скрипт `node scripts/suggest-article-links.mjs 1` (чтение под `saas_ro`): для каждой живой модели печатает кандидатов — WB `wb_articles` (nm_id, name, vendor_code) и Ozon `ozon_products` (product_id, name, offer_id) с совпадением по нормализованному названию модели (`normLabel` из `lib/purchaseItems.js`, слова цвета и узора), и тексты позиций заказов без модели (`purchase_order_lines.article_id IS NULL`, distinct label) с моделью-кандидатом. Вывод — JSON-файл `scratchpad/article-links-candidates.json` формата `{links:[{article_id, code, platform, nm_id|product_id, variant|null, name}], aliases:[{article_id, code, label}]}` + читаемая таблица в stdout.
- [ ] **Step 2:** Показать таблицу владельцу. **Стоп до его «да»** (он может вычеркнуть строки — правится JSON).
- [ ] **Step 3:** `PGPASSFILE=/root/.pgpass-admin node scripts/suggest-article-links.mjs 1 --apply scratchpad/article-links-candidates.json` — пишет теми же SQL, что `supplier-articles` `link_add`/`alias_add` (с их проверками: чужая привязка → пропуск с сообщением), внутри `withTenant(1)`. Отказ при `CAB !== 1`.
- [ ] **Step 4:** Проверка: `psql -h localhost -U saas_ro -d saas -Atc "select count(distinct supplier_article_id) from tenant.supplier_article_links where cabinet_id=1"` → 11; на `/fin-plan` у BK-строк появился факт.
- [ ] **Step 5:** Commit `scripts/suggest-article-links.mjs`.

### Task 2: Чистое ядро `lib/orderPlan.js`

**Files:**
- Create: `lib/orderPlan.js`, `lib/__tests__/orderPlan.test.mjs`

**Interfaces:**
- Consumes: `addDays`, `todayMsk`, `PROD_DAYS_DEFAULT`, `DELIVERY_DAYS_DEFAULT`, `compareSizes` из `lib/purchaseItems.js`; `splitByWeight` из `lib/purchaseNeed.js`.
- Produces:
  - `ORDER_PLAN_DEFAULTS = { cadence: 14, prodDays: 30, deliveryDays: 25, safetyDays: 14 }` (числа prod/delivery — из констант).
  - `parseOrderPlanParams(searchParams, today) → { cadence, prodDays, deliveryDays, safetyDays, firstOrder }` — зажимы: cadence 7..60, prod 1..180, delivery 1..180, safety 0..90; `firstOrder` ISO ≥ today, иначе ближайший понедельник ≥ today.
  - `dailyDemand(planRows) → Map<isoDay, qty>` — `planRows: [{period:'YYYY-MM', qty}]`, месяц делится на дни поровну (дробно), Σ по месяцу = qty.
  - `buildOrderPlan({ models, params, today }) → { slots: [{orderDt, arrivalDt, windowEnd}], rows, totals: {bySlot: number[]}, unmatched }`
    - вход `models: [{ articleId, code, name, photo, hasCards, demand: [{period, qty}], stockNow, ffNew: {arrived, toMp}, incoming: [{date, qty, source:'order'|'plan', variant}], sizeWeights: [{variant, weight}] }]`, `unmatched: [{label, qty, source}]` пробрасывается.
    - `rows[i] = { articleId, code, name, photo, hasCards, stockNow, ffNew, incomingTotal, deficit: {qty, until}|null, dupWarning: bool, cells: [{ orderDt, qty, sizes: [{variant, qty}], explain: {demand, safety, stockAtArrival, incomingInWindow} }] }`.
  - `splitBySizes(qty, sizeWeights) → [{variant, qty}]` — `splitByWeight`, порядок `compareSizes`; пустые веса → `[{variant:'', qty}]`.

Алгоритм (`buildOrderPlan`) — не определяется тестами полностью, фиксирую:
```
slots: order_k = firstOrder + k·cadence; arrival_k = order_k + prodDays + deliveryDays;
       строим, пока arrival_k ≤ последний день плана продаж (по всем моделям).
по модели: события приезда = incoming (дата < today → today); дневная симуляция от today:
  stock(d+1) = max(0, stock(d) + arrivals(d) − demand(d)); потери до первого arrival_0 → deficit.
слот k: end = arrival_{k+1} (последний — arrival_k + cadence)
  need = Σdemand[arrival_k, end) + safetyDays·avgDemand[arrival_k, end) − stock(arrival_k) − Σincoming[arrival_k, end)
  qty = max(0, ceil(need)); добавить qty как приезд в arrival_k; продолжить симуляцию.
dupWarning: есть incoming source='plan' и source='order' с |date_a − date_b| ≤ 14.
```

- [ ] **Step 1: Тесты** (`node:test`, `assert/strict`):
  - `dailyDemand: Σ дней месяца = qty месяца` (2026-12 qty 310 → 31 день по 10).
  - `слоты: шаг и даты` — firstOrder 2026-11-23, cadence 14, prod 30, delivery 25 → slot0 arrival 2027-01-17, slot1 order 2026-12-07.
  - `одна модель без остатка: предложение = спрос окна + запас` — спрос 14/день, запас 14 дн → slot0 qty = 14·14 + 14·14 = 392.
  - `слот k+1 не закрывает дефицит повторно` — при достаточном слоте 0 slot1.qty = 14·14 (только окно, запас уже лежит).
  - `поставленная партия гасит предложение` — incoming {date: arrival_0, qty: 392, source:'plan'} → slot0.qty = 0.
  - `дефицит до первого приезда` — stockNow 100, спрос 10/день, первый приезд через 55 дн → deficit.qty = 450, until = arrival_0.
  - `просроченный приезд = сегодня` — incoming date вчера qty 50 → stock(today) учитывает 50.
  - `конец горизонта плана` — план только до 2027-02 → нет слотов с arrival после 2027-02-28; месяц с qty 0 → спрос 0.
  - `модель без карточек` — hasCards false, sizeWeights [] → cells[].sizes = [{variant:'', qty}].
  - `splitBySizes сохраняет сумму` — 392 по весам 40/70/120/90/40 → Σ = 392, порядок XS,S,M,L,XL.
  - `dupWarning` — plan 2027-01-10 и order 2027-01-20 → true; 2027-01-10 и 2027-02-10 → false.
  - `несопоставленное — в unmatched` — проброс как есть.
  - `parseOrderPlanParams`: cadence=3 → 7; firstOrder в прошлом → ближайший понедельник.
- [ ] **Step 2:** `node --test lib/__tests__/orderPlan.test.mjs` → FAIL (нет модуля).
- [ ] **Step 3:** Реализовать `lib/orderPlan.js` (без БД, шапка-комментарий со ссылкой на спеку).
- [ ] **Step 4:** `node --test lib/__tests__/orderPlan.test.mjs` → все PASS.
- [ ] **Step 5:** Commit `lib/orderPlan.js lib/__tests__/orderPlan.test.mjs`.

### Task 3: Источники данных `lib/orderPlanData.js` (+ вынос из `purchaseNeedData.js`)

**Files:**
- Modify: `lib/purchaseNeedData.js` (вынести загрузку остатков в экспортируемую функцию, поведение `loadPurchaseNeed` без изменений)
- Create: `lib/orderPlanData.js`

**Interfaces:**
- Produces (в `lib/purchaseNeedData.js`): `loadStockSources() → { wbStock:[{sku_key, available, in_way_from}], ozStock:[{sku_key, available}], posRows, skuRows, inTransit:[{ff_inventory_id, qty, platform}] }` — ровно те запросы, что сейчас внутри `loadPurchaseNeed`; `loadPurchaseNeed` вызывает её.
- Produces (в `lib/orderPlanData.js`): `loadOrderPlanInput({ today, role }) → { models, unmatched, privacy }` в формате входа `buildOrderPlan` (Task 2).

Источники по модели (`articleId`):
- **demand**: `sales_plan sp` под `planInDirectorySql('sp')`, `status <> 'archived'`, `period >= месяц(today)`; модель — `sp.article_id`, иначе через `loadArticleSkus('WB'|'OZON')` по `nm_id`/`product_id`. Σ WB+Ozon по `(articleId, period)`.
- **stockNow**: по привязкам модели (`directory[].links`): WB `available + in_way_from`, Ozon `available`; + `ff_inventory` позиций, привязанных к любой карточке модели (`ff_inventory_skus`; позиция считается один раз — за первой моделью по коду) + `inTransit` этих позиций.
- **incoming / ffNew.arrived**: `buildItems(await loadAllBundles(), {today, directory})` → `orderEntries(rows)`; `planEntries(await loadPlanItems(), directory)`. `groupKey` `a:<id>` → модель; иное → `unmatched` (`{label: groupLabel, qty, source}`). Не `deliveryDone` → `incoming {date: deliveryDt, qty, source, variant}`; `deliveryDone` (source order) → `ffNew.arrived += qty`, запомнить самую раннюю `deliveryDt` = `ffStart`.
- **ffNew.toMp**: если `ffStart` есть — Σ по карточкам модели: WB `wb_incomes` `COALESCE(quantity, quantity_declared)` с `date >= ffStart`; Ozon `ozon_supply_order_items COALESCE(qty_accepted, qty_declared)` JOIN `ozon_supply_orders` `created_at >= ffStart`; исключить поставки, у которых есть `ff_shipment_docs.mp_supply_id` (WB = `income_id`, Ozon = `order_id`). `stockNow += max(0, arrived − toMp)`.
- **sizeWeights**: WB `wb_orders` по `nm_id` карточек модели за 60 дн (`date >= today−60`, без отменённых не фильтровать — доля спроса), группировка `tech_size`; Ozon — `ozon_daily_metrics.orders` за 60 дн по `product_id` привязок с `variant`. Сложить по `normLabel(variant)`. Пусто → размеры из прошлых позиций заказов модели (`orderEntries` variant, вес = qty).
- **privacy**: `loadPrivacy(role, { directory })`; поставщика в ответе нет, `unmatched.label` — через `ctx.entry` (как в production-plan GET).

- [ ] **Step 1:** Бэкап `lib/purchaseNeedData.js`; снять эталон: `node scripts/smoke-purchase-need.mjs 1 > scratchpad/pn-before.txt`.
- [ ] **Step 2:** Вынести `loadStockSources`, `loadPurchaseNeed` через неё.
- [ ] **Step 3:** `node --test lib/__tests__/purchaseNeed.test.mjs` PASS и `node scripts/smoke-purchase-need.mjs 1` — зелёный, вывод совпадает с эталоном (после build — Task 4 Step 6; здесь — запуск функции напрямую скриптом `node -e` с `withTenant(1)`, сравнить JSON до/после).
- [ ] **Step 4:** Написать `lib/orderPlanData.js`.
- [ ] **Step 5:** Проверка на #1 скриптом `node -e` (`withTenant(1, () => loadOrderPlanInput(...))`): 11 моделей, Σ demand по месяцам = Σ `qty_plan` из SQL (1766 декабрь, 3216 январь); Σ incoming source order = Σ незавершённых частей «Товаров в закупке» по `a:`-ключам.
- [ ] **Step 6:** Commit `lib/purchaseNeedData.js lib/orderPlanData.js`.

### Task 4: Роут, страница, меню, смоук

**Files:**
- Create: `app/api/cabinets/[id]/order-plan/route.js`, `app/cabinets/[id]/order-plan/page.js`, `app/cabinets/[id]/order-plan/OrderPlanPage.jsx`, `scripts/smoke-order-plan.mjs`
- Modify: `lib/cabinetNav.js` (пункт после `production-plan`: `{ key: "order-plan", label: "План заказов", icon: "🗓", href: "/order-plan" }`), `lib/productionPlanData.js` или `lib/productionPlan.js` (общий шаг создания партий), `app/api/cabinets/[id]/production-plan/route.js` (использует общий шаг)

**Interfaces:**
- Consumes: `loadOrderPlanInput` (Task 3), `buildOrderPlan`, `parseOrderPlanParams` (Task 2).
- Produces:
  - `createPlanBatch({ label, supplier, note, prod_dt, delivery_dt, rows:[{variant, qty}] }, userId) → { ok:true, ids } | { ok:false, error }` в `lib/productionPlanData.js` — вынесенное тело `action === "create"` (валидация `validatePlanInput`, `PLAN_ROWS_MAX`, `ensureSupplierId`, `insertPlanItem`); production-plan `create` вызывает её (поведение то же).
  - GET `/api/cabinets/[id]/order-plan?cadence&prod&delivery&safety&first` → `{ ok, params, slots, rows, totals, unmatched, today, role }`.
  - POST `{ action:'place', articleId, orderDt, rows:[{variant, qty}] }` (owner, иначе 403): `label` = код модели, `prod_dt = orderDt + prodDays`, `delivery_dt = prod_dt + deliveryDays` (параметры из тела, по `parseOrderPlanParams`), `note = "План заказов, заказ ≈ DD.MM.YYYY"`, `supplier` = поставщик последнего заказа модели (из `orderEntries` с max `orderDt`, сырой — роут owner-only), иначе пусто. Σ qty = 0 → 400.

- [ ] **Step 1:** Бэкап `production-plan/route.js`, `productionPlanData.js`, `cabinetNav.js`. Вынести `createPlanBatch`; `node scripts/smoke-production-plan.mjs` пока не гонять (после build).
- [ ] **Step 2:** Роут `order-plan` (GET под `withCabinet`, POST `requireRole 'manager'` + явная проверка owner, как production-plan).
- [ ] **Step 3:** Страница: строка параметров (в URL + localStorage, try/catch с `console.error`), таблица «модель | остаток (подсказка: МП / ФФ: пришло − ушло на МП) | заказано/в плане | слоты…», ▸ раскрывает размеры, подсказка ячейки — `explain`, итоговая строка `totals.bySlot`, блоки предупреждений: дефицит, «нет карточек», «возможно задвоено», `unmatched`. Кнопка «В план» у ячейки (только owner, qty > 0) → POST `place` с размерами ячейки → перезагрузка. Палитра `C`/`soft` из `lib/palette.js`.
- [ ] **Step 4:** Меню + `node --test lib/__tests__/cabinetNav.test.mjs lib/__tests__/supplierPrivacyGuard.test.mjs lib/__tests__/roleGuards.test.mjs` → PASS (если гарды требуют регистрации нового роута — добавить в их списки).
- [ ] **Step 5:** Смоук `scripts/smoke-order-plan.mjs 1` (образец — `smoke-production-plan.mjs`: сессия через `sealData`, только #1): GET 200, 11 моделей; `place` по первой ячейке с qty > 0 → в `production_plan_items` партии с `note` LIKE 'План заказов%'; повторный GET — qty этой ячейки ≤ 1; повторное `place` с qty 0 → 400; временный наблюдатель → POST 403; уборка созданных партий и наблюдателя (`supplierSweep`).
- [ ] **Step 6:** `npm run build && systemctl restart saas-web`; прогнать `node scripts/smoke-order-plan.mjs 1`, `node scripts/smoke-production-plan.mjs 1`, `node scripts/smoke-purchase-need.mjs 1` → все зелёные.
- [ ] **Step 7:** AGENTS.md — строка в TL;DR + блок в «Где что считается» (формула, решения владельца 20.11: шаг 2 нед, спрос по продажам, ФФ «пришло − ушло на МП»). Commit явным списком файлов.
