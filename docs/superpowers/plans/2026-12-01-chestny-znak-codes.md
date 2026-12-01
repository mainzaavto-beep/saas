# Коды маркировки «Честный знак» — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** страница «Закупки → Честный знак» (`/marking`): GTIN на модель+размер, загрузка кодов маркировки файлом,
строгий учёт (без задвоения), выдача с отметкой «кому», выгрузка TXT/CSV/PDF-этикеток.

**Architecture:** чистое ядро `lib/marking.js` (разбор КМ, GTIN, классификация загрузки, сборка строк страницы) +
слой БД `lib/markingData.js` (уникальность и блокировки — в PostgreSQL) + выгрузка `lib/markingExport.js` + роут
`marking` + страница. Цифры потребности берутся из существующих расчётов «Плана заказов» / «Товаров в закупке».

**Tech Stack:** Next.js 14 App Router, PostgreSQL + RLS, `node:test`, новые зависимости `bwip-js` (DataMatrix),
`pdf-lib` + `@pdf-lib/fontkit` (PDF с кириллицей), декодер DataMatrix для теста — devDependency на выбор исполнителя.

**Spec:** `docs/superpowers/specs/2026-12-01-chestny-znak-codes-design.md` — читать целиком перед любой задачей.

## Global Constraints

- Тесты и смоуки — только кабинет #1. Боевые кабинеты клиентов не трогать.
- Миграция `db/migrations/093_marking_codes.sql`, идемпотентна, только добавляет. RLS по `cabinet_id` по образцу
  `087_novelty_rounds.sql`; новые таблицы — `REVOKE ALL` от `panel_local_ro` и `saas_triage`.
- Применять миграцию: `PGPASSFILE=/root/.pgpass-admin psql -h localhost -U postgres -d saas -f db/migrations/093_marking_codes.sql`.
- Ключ уникальности кода = `(cabinet_id, gtin, serial)`, БЕЗ условия `WHERE`.
- GTIN хранится 14 цифрами (13-значный дополняется ведущим `0`).
- Роли: GET — все члены; скачивание кодов (`format=…`) — owner/manager (наблюдатель 403); POST — `requireRole: "manager"`;
  действие `return_issue` — только owner (проверка внутри обработчика).
- Имя поставщика-получателя не-владельцу — через `loadPrivacy` (маска «Поставщик N»).
- В JSON страницы полные строки КМ не отдаются — только GTIN и последние 4 символа серийного.
- Выдача — всё или ничего: свободных меньше запрошенного → 400, ничего не записано.
- Пустой `catch {}` без `console.error` запрещён.
- После правок `app/`/`lib/`: `npm run build && systemctl restart saas-web`. `next dev` в каталоге прода не запускать.
- Тесты: `node --test lib/__tests__/<file>.test.mjs`.
- Git: ветка `feat/marking-codes` от `master`; в рабочем дереве чужие незакоммиченные правки — `git add` только явным
  списком своих файлов.
- Бэкап перед правкой существующего боевого файла — `/opt/agentsDB/backups/<имя>.<YYYYMMDD_HHMMSS>.bak`.

## Review Focus

1. Файл из СУЗ с BOM, CRLF, пустыми строками, CSV в кавычках с `;` или `,` → коды разбираются, пустые строки не
   считаются ошибками. (Тест в задаче 1.)
2. Человекочитаемая форма со скобками `(01)…(21)…(91)…(92)…` → разбирается в тот же ключ, что и форма с GS. (Задача 1.)
3. Тот же файл грузят дважды / два человека одновременно → во второй раз 0 принятых, все строки «дубль в базе»,
   ошибок 500 нет. (Смоук, задача 6.)
4. Количество выдачи `0`, `-5`, `2.5`, `"abc"`, больше остатка → 400 без записи. (Задача 3 — валидатор; смоук.)
5. Повторное скачивание выдачи, часть кодов которой потом списали или вернули → в файл идут только коды этой выдачи
   в статусе `issued`. (Смоук, задача 6.)

---

### Task 1: Чистое ядро `lib/marking.js`

**Files:**
- Create: `lib/marking.js`
- Test: `lib/__tests__/marking.test.mjs`

**Interfaces:**
- Produces:
  - `gtinCheckDigitOk(digits: string) -> boolean` — GS1 mod-10 для 8/12/13/14 цифр.
  - `normalizeGtin(raw) -> string|null` — убрать пробелы; 13 → `0`+13; 14 цифр с верной контрольной → строка; иначе `null`.
  - `isMarketGtin(barcode) -> string|null` — нормализованный GTIN, если штрихкод 13/14 цифр, контрольная верна и после
    нормализации не начинается с `02` (внутренние ШК WB `20…`); иначе `null`.
  - `parseMarkingCode(raw: string) -> { gtin, serial, full } | null` — `full` = каноническая строка с настоящим `\x1d`
    между `21<serial>`, `91…`, `92…`.
  - `splitCodeLines(text: string) -> string[]` — строки файла: снять BOM, CRLF, обрезать, пропустить пустые; в CSV взять
    первую ячейку, похожую на КМ (начинается с `01`+цифры либо `(01)`), снять кавычки.
  - `classifyUpload(lines: string[], { gtin, existing: Set<string> }) -> { accepted: [{gtin, serial, full}], rejected: [{line, reason}], counts: { total, accepted, dup_in_db, dup_in_file, wrong_gtin, bad_format } }`;
    ключ в `existing` — `${gtin}|${serial}`; `reason` ∈ `bad_format|wrong_gtin|dup_in_file|dup_in_db`.
  - `validateIssueInput(raw) -> { qty, recipient_supplier, recipient_text, note } | { error }` — `qty` целое 1..100000;
    нужен получатель (поставщик или текст).
  - `buildMarkingRows({ directory, gtins, counts, need }) -> rows` — строка = модель × размер:
    `{ articleId, code, name, photo, size, gtins: [{id, gtin, free, issued, spoiled}], free, ff: number|null, ordered, plan, short: boolean }`;
    `short` = `free < plan`; модели с потребностью, но без GTIN — строки с `gtins: []`; сортировка: код модели (numeric), размер — `compareSizes` из `lib/purchaseItems.js`.
    `need` — `Map(articleId → Map(normSize → { ff: number|null, ordered, plan }))`.

Разбор КМ: AI `01` + 14 цифр, AI `21` + серийный до разделителя (GS / текст `\u001d` / `<GS>` / `\\x1d`) либо, если
разделителя нет, ровно 13 символов (лёгкая промышленность); далее `91` + 4 символа, `92` + 44 символа (необязательны
при разборе, но если `91` есть — `92` обязателен). Форма со скобками — те же AI в `()`. Невалидная контрольная GTIN →
`null`.

- [ ] **Step 1: Тесты** — `lib/__tests__/marking.test.mjs`:
  - `gtinCheckDigitOk("04630726569336") === true`, `gtinCheckDigitOk("04630726569337") === false`.
  - `normalizeGtin("4630726569336") === "04630726569336"`; `normalizeGtin("123") === null`.
  - `isMarketGtin("2062858278022") === null`; `isMarketGtin("04630726569336") === "04630726569336"`.
  - Одна КМ в 4 формах (`\x1d`, текст `\u001d`, `<GS>`, без разделителя, со скобками) → одинаковые `{gtin, serial}`
    и одинаковый `full`.
  - `parseMarkingCode("hello") === null`; КМ с битой контрольной GTIN → `null`.
  - `splitCodeLines("﻿код1\r\n\r\n\"код2\";x\r\n")` → 2 строки, вторая без кавычек.
  - `classifyUpload` на наборе: 2 годных, 1 повтор внутри файла, 1 из `existing`, 1 чужой GTIN, 1 мусор → counts
    `{total:6, accepted:2, dup_in_file:1, dup_in_db:1, wrong_gtin:1, bad_format:1}`.
  - `validateIssueInput` для `qty` `0`, `-5`, `2.5`, `"abc"`, `100001` → `error`; `{qty:"300", recipient_text:"Фабрика"}` → `qty === 300`.
  - `buildMarkingRows`: размер с двумя GTIN (free 10 и 5) и `plan 20` → `free 15`, `short true`; модель с потребностью без GTIN → строка с `gtins: []`.
- [ ] **Step 2:** `node --test lib/__tests__/marking.test.mjs` → FAIL (нет модуля).
- [ ] **Step 3:** реализовать функции из Interfaces в `lib/marking.js` (без импорта БД).
- [ ] **Step 4:** тот же запуск → PASS.
- [ ] **Step 5:** `git checkout -b feat/marking-codes` (если ещё не); `git add lib/marking.js lib/__tests__/marking.test.mjs docs/superpowers/specs/2026-12-01-chestny-znak-codes-design.md docs/superpowers/plans/2026-12-01-chestny-znak-codes.md`; commit `feat(marking): ядро разбора КМ и GTIN`.

### Task 2: Миграция 093 + все штрихкоды Ozon

**Files:**
- Create: `db/migrations/093_marking_codes.sql`
- Modify: `worker/db_pg.py` (`_OZ_PRODUCT_COLS`, `upsert_product`), `worker/collectors/ozon_catalog.py:185`
- Modify: `lib/db.js` — только если `convertSql` требует маппинга (новые таблицы адресуются полным именем `tenant.*`, маппинг не нужен).

**Interfaces:**
- Produces таблицы (поля — по спеке §«Таблицы»): `tenant.marking_gtins`, `tenant.marking_uploads`, `tenant.marking_codes`,
  `tenant.marking_issues`; колонка `tenant.ozon_products.barcodes TEXT[]`.
  - `marking_gtins`: уникальный живой `(cabinet_id, gtin) WHERE deleted_at IS NULL`; `size TEXT NOT NULL`, `article_id BIGINT NOT NULL`.
  - `marking_codes`: `UNIQUE (cabinet_id, gtin, serial)`; `CHECK (status IN ('free','issued','spoiled'))`;
    `CHECK (status <> 'issued' OR issue_id IS NOT NULL)` (у списанного из выдачи кода `issue_id` сохраняется, у
    возвращённого — `NULL`); индекс `(cabinet_id, gtin_id, status, id)`.
  - `marking_issues`: `qty INTEGER CHECK (qty > 0)`, `recipient_supplier_id BIGINT`, `recipient_text TEXT`,
    `returned_count INTEGER NOT NULL DEFAULT 0`.
- Сборщик: `upsert_product(..., barcodes=barcodes)` пишет весь массив; `barcode` (первый) — как раньше.

- [ ] **Step 1:** написать миграцию; RLS/гранты циклом по 4 таблицам (как в 087).
- [ ] **Step 2:** применить (команда из Global Constraints) дважды → второй прогон без ошибок; проверка
  `psql -h localhost -U saas_ro -d saas -Atc "select count(*) from pg_policies where tablename like 'marking_%'"` → `4`.
- [ ] **Step 3:** бэкап `worker/db_pg.py` и `worker/collectors/ozon_catalog.py`; добавить `barcodes` в `_OZ_PRODUCT_COLS`
  (psycopg передаёт list как `text[]`) и в вызов `upsert_product`.
- [ ] **Step 4:** `cd /opt/agents/saas && python -m worker.orchestrator --cabinet 1 --collectors ozon_catalog` → exit 0;
  `psql … -Atc "select count(*) from tenant.ozon_products where cabinet_id=1 and barcodes is not null"` → > 0.
- [ ] **Step 5:** commit (`git add` миграции и двух `.py`) `feat(marking): таблицы кодов маркировки, все штрихкоды Ozon`.

### Task 3: Слой БД `lib/markingData.js` + потребность по размерам

**Files:**
- Create: `lib/markingData.js`
- Modify: `lib/orderPlan.js` (`aggregateSupply` — добавить `arrivedBy: Map(normSize → qty)` в `per`), `lib/orderPlanData.js`
  (экспорт `loadToMpBySize`)
- Test: `lib/__tests__/orderPlan.test.mjs` (новый тест на `arrivedBy`)

**Interfaces:**
- Consumes: Task 1 (`classifyUpload`, `normalizeGtin`, `isMarketGtin`); `buildItems`, `loadAllBundles`, `loadDirectory`,
  `loadPlanItems`, `planEntries`, `aggregateSupply`, `normLabel`.
- Produces (все через `tenantQuery`, внутри транзакции `withCabinet`, последовательно — без `Promise.all`):
  - `loadGtins() -> [{id, gtin, article_id, size, source, nm_id, product_id}]` (живые).
  - `gtinCandidates(directory) -> [{gtin, source, nm_id|product_id, size, cardName, suggestedArticleId|null}]` — GTIN из
    `wb_barcodes` (размер `tech_size`) и `ozon_products.barcodes` (размер `size`), прошедшие `isMarketGtin`, ещё не заведённые;
    `suggestedArticleId` — если карточка привязана к модели в `directory[].links`.
  - `addGtin({gtin, article_id, size, source, nm_id, product_id}, userId) -> {id}|{error}` — дубль GTIN → `{error:"GTIN уже заведён"}`.
  - `updateGtin(id, {article_id, size}) -> ok`; `deleteGtin(id) -> ok|{error}` — у GTIN есть коды → ошибка.
  - `codeCounts() -> Map(gtinId → {free, issued, spoiled})`.
  - `uploadCodes(gtinId, fileName, lines, userId) -> { uploadId, counts, rejected }` — берёт `existing` запросом по
    `serial = ANY` для этого `gtin`, классифицирует, вставляет принятые одним `INSERT … SELECT FROM unnest(...) ON CONFLICT DO NOTHING RETURNING serial`,
    пачками по 5000; разница между принятыми ядром и реально вставленными (гонка) → переносится в `dup_in_db`;
    пишет `marking_uploads`.
  - `issueCodes(gtinId, {qty, recipient_supplier_id, recipient_text, note}, userId) -> {issueId}|{error, free}` —
    `SELECT … WHERE gtin_id=$1 AND status='free' ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED`; взято < qty → `{error}`
    без записи; иначе INSERT выдачи + UPDATE кодов.
  - `issueCodesForExport(issueId) -> {issue, codes: [{full, gtin, serial}]}` — только `status='issued' AND issue_id=$1`.
  - `listIssues() -> [...]`, `listUploads(gtinId) -> [...]`.
  - `spoilCodes(codeIds: number[], reason, userId) -> {count}` — только `free`/`issued`, `reason` обязателен.
  - `returnIssue(issueId, codeIds|null, userId) -> {count}` — `issued` этой выдачи → `free`, `issue_id = NULL`;
    `returned_count += count`.
  - `loadMarkingNeed(directory, today) -> Map(articleId → Map(normSize → {ff, ordered, plan}))`:
    `ordered` = Σ `qty` записей `orderEntries` живых (не draft) заказов со статусом не `accepted` по размеру;
    `plan` = Σ `planEntries` по размеру; `ff` = `arrivedBy[size] − toMpBySize[size]` (не меньше 0), `null`, если у модели нет карточек.
  - `loadToMpBySize(wbIds, ozIds, ffStart) -> Map(normSize → qty)` в `lib/orderPlanData.js`: WB — `wb_incomes.tech_size`,
    Ozon — `ozon_products.size` по `product_id`; те же фильтры, что `loadToMp`.

- [ ] **Step 1:** тест в `orderPlan.test.mjs`: две принятые части размеров `S` (5) и `M` (3) одной модели → `per.get(id).arrivedBy`
  = `{s: 5, m: 3}` (ключ `normLabel`), `arrived === 8` (прежнее поведение не меняется).
- [ ] **Step 2:** `node --test lib/__tests__/orderPlan.test.mjs` → новый тест FAIL, остальные PASS.
- [ ] **Step 3:** бэкапы `lib/orderPlan.js`, `lib/orderPlanData.js`; реализовать `arrivedBy`, `loadToMpBySize`, `lib/markingData.js`.
- [ ] **Step 4:** `node --test lib/__tests__/orderPlan.test.mjs lib/__tests__/marking.test.mjs` → PASS.
- [ ] **Step 5:** commit `feat(marking): слой БД, потребность по размерам`.

### Task 4: Выгрузка `lib/markingExport.js`

**Files:**
- Create: `lib/markingExport.js`, `lib/fonts/DejaVuSans.ttf` (копия `/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf`)
- Modify: `package.json` (`bwip-js`, `pdf-lib`, `@pdf-lib/fontkit`; декодер — `devDependencies`)
- Test: `lib/__tests__/markingExport.test.mjs`

**Interfaces:**
- Produces:
  - `LABEL_SIZES = { "58x40": [58, 40], "43x25": [43, 25], "30x20": [30, 20] }`, по умолчанию `"58x40"`.
  - `codesTxt(codes) -> string` — по строке `full` (с `\x1d`), `\n`.
  - `codesCsv(codes, {model, size}) -> string` — `;`, BOM, колонки `Код;GTIN;Модель;Размер`; код в кавычках, `\x1d`
    внутри — как есть (программы печати ждут настоящий GS); TXT — основной формат для печати.
  - `labelsPdf(codes, {model, size, labelSize}) -> Promise<Uint8Array>` — страница = этикетка указанного размера (мм → pt),
    DataMatrix GS1 (`bwip-js` `gs1datamatrix` с `parse`/FNC1, GS → разделитель AI), под ним текст: «<код модели> · <размер>»,
    «GTIN <gtin>», «…<последние 6 серийного>». На 30×20 — только DataMatrix и размер.
- [ ] **Step 1:** тесты: `codesTxt` 2 кода → 2 строки, в каждой есть `\x1d`; `codesCsv` начинается с BOM и заголовка;
  `labelsPdf` 3 кода → PDF из 3 страниц (`PDFDocument.load(...).getPageCount() === 3`), размер страницы 58×40 мм ±1 pt;
  декодирование DataMatrix первой этикетки (отрисовать тот же символ `bwip-js` в PNG и декодировать) → исходные
  `01…21…` + GS + `91…` + GS + `92…`.
- [ ] **Step 2:** `node --test lib/__tests__/markingExport.test.mjs` → FAIL.
- [ ] **Step 3:** `npm install bwip-js pdf-lib @pdf-lib/fontkit` (+ декодер `-D`); реализовать.
- [ ] **Step 4:** тест → PASS.
- [ ] **Step 5:** commit (`package.json`, `package-lock.json`, `lib/markingExport.js`, шрифт, тест) `feat(marking): выгрузка TXT/CSV/PDF этикеток`.

### Task 5: Роут `marking` + гарды + меню

**Files:**
- Create: `app/api/cabinets/[id]/marking/route.js`
- Modify: `lib/__tests__/roleGuards.test.mjs` (`MANAGER_FIN` += `"marking"`), `lib/__tests__/supplierPrivacyGuard.test.mjs`
  (`MASKED` += `"marking"`), `lib/cabinetNav.js` (раздел `purchases`: `{ key: "marking", label: "Честный знак", icon: "🏷", href: "/marking" }` после «Справочника артикулов»)

**Interfaces:**
- Consumes: Task 1, Task 3, Task 4; `withCabinet`, `loadPrivacy`, `loadSuppliers`/справочник поставщиков, `loadDirectory`.
- Produces HTTP:
  - `GET` → `{ ok, rows, issues, role }`; `issues[].recipient` — имя поставщика через `ctx.supplier(...)` либо `recipient_text`.
  - `GET ?candidates=1` → `{ ok, candidates }`.
  - `GET ?uploads=<gtinId>` → `{ ok, uploads }`.
  - `GET ?issue=<id>&format=txt|csv|pdf[&label=58x40]` → файл (`Content-Disposition: attachment; filename="marking-<gtin>-<issueId>.<ext>"`); viewer → 403.
  - `POST` multipart (`action=upload`, `gtin_id`, `file`; ≤ 20 МБ; расширение `.txt`/`.csv`, иначе 400 «выгрузите CSV/TXT из СУЗ»)
    → `{ ok, uploadId, counts, rejected: первые 200 }`. Коды другого GTIN отклоняются (`wrong_gtin`); раскладка
    файла с несколькими GTIN по заведённым GTIN (спека — «удобство») в первую версию не входит.
  - `POST` JSON `action`: `gtin_add`, `gtin_update`, `gtin_delete`, `issue` (→ `{ok, issueId}` или 400 `{error, free}`),
    `spoil {code_ids, reason}`, `return_issue {issue_id, code_ids?}` (не owner → 403), `issue_codes {issue_id}` →
    список кодов выдачи без полного `full` (для выбора списания/возврата: `{id, serialTail, status}`).
  - `export const POST = withCabinet(..., { requireRole: "manager" })`.
- [ ] **Step 1:** правки двух гардов и `cabinetNav` → `node --test lib/__tests__/roleGuards.test.mjs lib/__tests__/supplierPrivacyGuard.test.mjs lib/__tests__/cabinetNav.test.mjs` → FAIL (нет роута/страницы).
- [ ] **Step 2:** реализовать роут (бэкап `lib/cabinetNav.js` до правки).
- [ ] **Step 3:** гарды → PASS, кроме `cabinetNav` (страница — задача 6).
- [ ] **Step 4:** commit `feat(marking): API кодов маркировки`.

### Task 6: Страница + смоук + выкатка

**Files:**
- Create: `app/cabinets/[id]/marking/page.js`, `app/cabinets/[id]/marking/MarkingPage.jsx`, `scripts/smoke-marking.mjs`
- Modify: `AGENTS.md` (строка в TL;DR), бэкап перед правкой

**Interfaces:**
- Consumes: HTTP из Task 5. Страница — по образцу `supplier-articles`/`production-plan` (палитра `lib/palette.js`, `{ cabinetId }`, хуки до ранних `return`).

UI (спека §«Страница»): вкладки «Коды» и «Выдачи». «Коды» — модель (фото, код, название) → строки размеров с колонками
`GTIN | Свободно | На ФФ ≈ | Заказано, не пришло | В плане`; «Свободно» красным при `short`; «—» в «На ФФ» с подсказкой
«привяжите карточки WB/Ozon к модели». Действия строки GTIN: «Загрузить коды» (выбор файла → итог загрузки с причинами
отказов), «Выдать» (кол-во, получатель: поставщик из справочника или текст, комментарий → после успеха сразу кнопки
скачать TXT/CSV/PDF + размер этикетки), «История». Кнопка «+ GTIN»: модель, размер, GTIN; блок «Найти GTIN» из
`candidates`. Наблюдатель — без кнопок действий и скачивания. «Выдачи» — таблица (дата, модель·размер, кол-во, кому,
кто выдал, возвращено) + скачать; «Списать» (выбор кодов + причина), «Вернуть в свободные» — только owner, с
подтверждением «Эти коды точно не напечатаны?».

Смоук (`PGPASSFILE=/root/.pgpass-admin node scripts/smoke-marking.mjs 1`), шаблон — `scripts/smoke-production-plan.mjs`:
тестовая модель справочника `__smoke-mark…`, тестовый GTIN с верной контрольной из диапазона, которого нет в кабинете,
синтетические коды (серийные `SMK…`, валидные `91`/`92` любой длины по формату). Проверки:
1. загрузка 50 кодов → `accepted 50`; повтор того же файла → `accepted 0`, `dup_in_db 50`;
2. две параллельные выдачи по 20 → наборы кодов не пересекаются, свободно 10;
3. выдача 11 при свободных 10 → 400, свободно по-прежнему 10, выдач не прибавилось;
4. `qty` `0`/`2.5` → 400;
5. списать 2 кода выдачи 1 + вернуть 3 других (owner) → TXT выдачи 1 содержит 15 строк;
6. менеджер `return_issue` → 403; наблюдатель `format=txt` → 403; менеджер видит получателя-поставщика замаскированным;
7. PDF выдачи открывается, страниц = кодов `issued`;
8. уборка: свои коды/выдачи/загрузки/GTIN/модель/временные пользователи удалены; чужие строки `marking_*` (не смоук) — без изменений.

- [ ] **Step 1:** страница + смоук-скрипт.
- [ ] **Step 2:** `node --test lib/__tests__/*.test.mjs` → новые и гарды PASS (известный красный `ddsGuard` — не наш, отметить в отчёте).
- [ ] **Step 3:** `npm run build && systemctl restart saas-web` → сборка без ошибок, `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3200/` → `200`/`307`.
- [ ] **Step 4:** смоук → все PASS.
- [ ] **Step 5:** строка в `AGENTS.md` (TL;DR: страница, файлы, миграция 093, смоук); commit (явный список файлов) `feat(marking): страница «Честный знак», смоук`.
