# Акт приёмки WB → CSV для ЧЗ — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** на странице «Честный знак» загрузить xlsx «Акт приёмки товара» WB и скачать CSV кодов в прежнем формате WB для УПД в ЛК ЧЗ.

**Architecture:** чистое ядро `lib/wbActCsv.js` (строки листа → коды, сводка, предупреждения, текст CSV) + чтение xlsx
`readActRows` (exceljs) в том же файле; роут `POST /api/cabinets/[id]/marking/wb-act` (multipart, owner/manager, БД не
трогает) отдаёт JSON со сводкой и обоими вариантами CSV; модалка на `MarkingPage.jsx` скачивает CSV через Blob.

**Tech Stack:** Next.js 14 route, exceljs, node:test.

**Spec:** `docs/superpowers/specs/2026-12-23-wb-act-to-cz-csv-design.md`

## Global Constraints
- Строка CSV: `№,,,<кол-во>,796,без НДС,КИЗ,<код1>,<код2>,…` — UTF-8 без BOM, `\n`, перевод строки в конце.
- Экранирование: поле с `,` `"` `\n` → в кавычках, `"` → `""`; иначе как есть.
- По умолчанию одна строка на акт (№ 1); вариант «строка на GTIN» — № 1..N, GTIN в порядке первого появления.
- Код в CSV — короткая форма `01<GTIN14>21<серийный>` (`parseMarkingCode(...)` из `lib/marking.js`, поле `gtin`/`serial`).
- Имя файла `chestniy-znak-<номер акта>.csv`, без номера — `chestniy-znak.csv`.
- Реальные коды из образца в репозиторий НЕ коммитим: в тестах — синтетические коды.
- Без миграций, без записи в БД.

## Review Focus
- Серийный с `,` или `"` (в образце такие есть) → CSV экранирован, разбор CSV обратно даёт тот же код.
- Ячейки exceljs не строкой (число для баркода/кол-ва, richText-объект, формула) → берётся текст/результат.
- Акт без КИЗ-колонки (другой xlsx, напр. «Incongruity report») → понятная ошибка «не похоже на акт приёмки WB».
- Повтор кода в акте → в CSV один раз, предупреждение с числом повторов.
- Строка «Итого» и пустые строки не считаются позициями.

---

### Task 1: ядро `lib/wbActCsv.js`

**Files:**
- Create: `lib/wbActCsv.js`
- Test: `lib/__tests__/wbActCsv.test.mjs`

**Interfaces:**
- Produces:
  - `parseAct(rows: any[][]) -> { error?: string, actNo: string|null, actDate: string|null, total: number|null, lines: Array<{ row: number, barcode, article, size, kiz: string, qty: number|null }> }` — `rows` — значения листа построчно (уже строки/числа/null). Шапка — строка, где есть ячейка `КИЗ` (без регистра/пробелов); индексы колонок `баркод`, `артикул продавца`, `сорт, размер`, `КИЗ`, `кол-во` по этой строке. Позиция — строка ниже шапки, где первая ячейка — целое число. `Итого` — первая ячейка `Итого`, число — последняя числовая ячейка строки. Номер — `/Акт\s+при[её]мки.*№\s*(\d+)/i` в любой ячейке выше шапки; дата — `/"?(\d{1,2})"?\s+(\d{1,2})\s+(\d{4})/` → `ДД.ММ.ГГГГ`. Нет шапки → `{ error: "не похоже на акт приёмки WB: нет колонки «КИЗ»" }`.
  - `buildAct(parsed) -> { codes: Array<{ gtin, code, article, size }>, groups: Array<{ gtin, article, size, count }>, warnings: string[] }` — код через `parseMarkingCode`, `code = "01"+gtin+"21"+serial`; группы по GTIN (article/size — первые встреченные; разные article/size у одного GTIN → предупреждение). Предупреждения (точные тексты): `«N шт без кода»`, `«N повтор(ов) кода убрано»`, `«N код(ов) не разобрано: строки …»` (до 10 номеров строк), `«кол-во не 1 в N строк(ах)»`, `«кодов X, а в «Итого» акта Y»`.
  - `actCsv(codes, { perGtin = false } = {}) -> string`
  - `actFileName(actNo) -> string`
  - `async readActRows(buffer: Buffer) -> any[][]` — exceljs, первый лист; значение ячейки: `richText` → склейка `text`, формула → `result`, дата → ISO, прочее как есть.

- [ ] **Step 1: тесты** (синтетика: GTIN `04630726569343`, `04630726569398`; серийные `AbC,12"dEf45` (13 симв. с `,` и `"`), `XyZ1234567890`, …):
  - `parseAct`: шапка как в образце (строки «Акт приемки товара № 41997622», `"17" 11 2026г.`, две строки шапки, строка нумерации `'1'..'8'`, 3 позиции, `Итого | 3`) → `actNo === "41997622"`, `actDate === "17.11.2026"`, `lines.length === 3`, `total === 3`, `lines[0].size === "S"`.
  - `parseAct` листа без «КИЗ» → `error` содержит `нет колонки «КИЗ»`.
  - `buildAct`: повтор кода → `codes.length` без повтора и предупреждение `1 повтор`; пустой КИЗ → `1 шт без кода`; код с хвостом `\x1d91EE10\x1d92<44>` → короткая форма; мусор → «не разобрано»; Итого 5 при 3 кодах → предупреждение `кодов 3, а в «Итого» акта 5`; группы по 2 GTIN с верными count.
  - `actCsv` одной строкой: `=== '1,,,3,796,без НДС,КИЗ,<c1>,"01…21AbC,12""dEf45",<c3>\n'`; `perGtin: true` → 2 строки `1,,,2,…` и `2,,,1,…` в порядке первого появления GTIN.
  - `actFileName("41997622") === "chestniy-znak-41997622.csv"`, `actFileName(null) === "chestniy-znak.csv"`.
  - `readActRows`: собрать книгу exceljs в памяти (ячейка-число 2054857316553, richText, формула с result) → `writeBuffer` → `readActRows` возвращает строки со значениями `2054857316553`, склеенным текстом, результатом формулы.
- [ ] **Step 2:** `node --test lib/__tests__/wbActCsv.test.mjs` → FAIL (нет модуля).
- [ ] **Step 3:** реализовать `lib/wbActCsv.js`.
- [ ] **Step 4:** тесты PASS. Ручная сверка на образце (не коммитить): скрипт в scratchpad читает `/opt/agentsDB/exchange/act-income-41997622.xlsx` → 381 код, 26 групп, 0 предупреждений, `actNo 41997622`; и 80 кодов старого `chestniy-znak-40983645 (1).csv` через `actCsv` дают файл, побайтно равный старому.
- [ ] **Step 5:** commit `lib/wbActCsv.js lib/__tests__/wbActCsv.test.mjs`.

### Task 2: роут и модалка

**Files:**
- Create: `app/api/cabinets/[id]/marking/wb-act/route.js`
- Modify: `app/cabinets/[id]/marking/MarkingPage.jsx` (кнопка в шапке рядом с вкладками, только `canEdit`; компонент `WbActModal` в конце файла, на `Modal`)
- Modify: `AGENTS.md` (строка в TL;DR «Честный знак» — про акт → CSV), спека — без изменений.

**Interfaces:**
- Consumes: Task 1 целиком.
- Produces: `POST multipart file=<xlsx>` → `{ ok, actNo, actDate, count, groups, warnings, fileName, csv, csvPerGtin }`; ошибки `{ error }` 400: нет файла / не `.xlsx` / > 10 МБ / `parseAct.error` / 0 кодов. `withCabinet(..., { requireRole: "manager" })` (наблюдатель → 403).

- [ ] **Step 1:** роут: `readActRows` в try/catch (`console.error`, 400 «не удалось прочитать xlsx»).
- [ ] **Step 2:** `WbActModal`: выбор файла → POST → номер/дата, «кодов N», предупреждения (жёлтым), таблица `артикул | размер | GTIN | шт` + итог, чекбокс «строка на каждый GTIN (если ЛК ЧЗ не примет одну строку)», кнопка «Скачать CSV» (`Blob` `text/csv;charset=utf-8`, `a.download = fileName`). Подсказка под заголовком: «Загрузите „Акт приёмки товара“ из ЛК WB (xlsx). В базу ничего не пишется».
- [ ] **Step 3:** `npm run build && systemctl restart saas-web`; смоук: curl с сессией владельца #1 не нужен — проверка в Node: роут через `next start` под `curl` без сессии → 401; затем ручной POST образца с cookie владельца недоступен → проверить страницу в браузере (`webapp-testing`/Playwright) на кабинете #1: загрузка образца → 381, 26 строк, скачанный CSV = результат Task 1.
- [ ] **Step 4:** `node --test lib/__tests__/*.test.mjs` — новых красных нет (давний `ddsGuard` известен); гард `cabinetNav` зелёный.
- [ ] **Step 5:** commit роута, страницы, AGENTS.md.
