# Карта доставки WB по регионам — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** раз в сутки снимать с витрины WB обещанный покупателю срок доставки по 12 городам × активные товары с остатком на WB × размеры и показывать это картой России по субъектам с фактом «заказ → выкуп» рядом.

**Architecture:** Python-сборщик в Playwright (временный контекст Chromium на `:99`, подмена `dest`/`nm` в собственном запросе страницы `__internal/u-card/cards/v4/detail` через `page.route`) пишет снимки в `tenant.wb_delivery_probe`; справочник точек — `shared.wb_geo_points`. Next.js: чистое ядро `lib/wbDelivery.js` + данные `lib/wbDeliveryData.js` + API `wb-delivery` + страница с SVG-картой по субъектам (контуры — локальный файл) и таблицей.

**Tech Stack:** Python 3 + Playwright 1.62 (`worker/.venv-cabinet`), psycopg через `worker/db_pg.py`; PostgreSQL (RLS); Next.js 14 App Router, `node:test`; SVG без новых тяжёлых зависимостей.

**Spec:** `docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md` (читать вместе с планом; там же результаты пробы 17.12).

## Global Constraints

- Только кабинет #1 для проверок и записи; таймер собирает по `SAAS_COLLECT_CABINETS` (сейчас `1`).
- Чтение БД руками — `psql -h localhost -U saas_ro -d saas`; запись руками/миграции — только `PGPASSFILE=/root/.pgpass-admin psql -U postgres`.
- Браузер: `launch()` + `new_context()` — НИКОГДА `launch_persistent_context` и не профиль владельца Ozon; `headless=False`, `DISPLAY=:99`, без `HTTP(S)_PROXY`.
- Темп: не чаще 1 загрузки страницы WB в 3 с; прогон ≤ 45 мин (`SAAS_COLLECTOR_TIMEOUT_SEC=2700`).
- Срок = `time1 + time2` (часы). Шкала цвета: ≤ 24 / 24–48 / 48–72 / 72–120 / > 120 ч; нет данных — серый.
- В замер — только активные (`tenant.item_status`, fallback `active`) WB-товары с остатком на WB по последнему снимку `wb_daily_stock` (`quantity > 0`).
- Сборщик не пишет в БД до окончания сетевых вызовов точки; одна транзакция на точку; повтор за день перезаписывает (идемпотентно).
- Exit-коды сборщика: 0 ok · 3 partial · прочее failed; последняя строка stderr при отказе антибота начинается с `WB_SITE_BLOCKED:`.
- Подписи на странице: «Обещание WB покупателю на <дата время>» и «Факт: заказ → выкуп (включает ожидание на ПВЗ)» — раздельно.
- Факт при фильтре по товару/размеру сужается до него; n < 10 → «мало данных», цифры не сравниваются.
- Миграции идемпотентны, номер `094`; бэкап боевых файлов перед правкой в `/opt/agentsDB/backups/`.
- Без `next dev` в `/opt/agents/saas`; после правок `app/`/`lib/` — `npm run build && systemctl restart saas-web`.
- Пустой `catch {}` без `console.error`/`print` запрещён.
- git: только явный список файлов в `git add`; работа в отдельной ветке `feat/wb-delivery-map` (worktree от текущего HEAD, `superpowers:using-git-worktrees`); слияние в живую копию — на шаге финиша с владельцем.
- **Границы на карте (Крым, Севастополь, 4 новых региона) — решение владельца ОТКРЫТО.** Задача 8 не начинается без его ответа; остальные задачи от неё не зависят.

## Review Focus

1. WB поменял форму ответа (нет `sizes`/`time1`) → сборщик падает громко с указанием поля, а не пишет нули — тест `test_parse_missing_fields_raises` (задача 3).
2. Товар/размер без наличия (`wh: null`) не делает регион «быстрым»: в медиану не входит, показан «нет в наличии» — тесты `test_parse_out_of_stock_size` (задача 3) и «out-of-stock не входит в медиану» (задача 6).
3. Антибот закрыл посреди прогона → уже снятые точки записаны, exit 3, хвост не затёрт нулями — тест `test_run_partial_when_point_blocked` (задача 4).
4. Точка без `dest` или без снимка за сегодня → серый «нет кода точки» / «нет данных», не 0 ч — тест «точка без dest/без строк» (задача 6).
5. Снимок устарел (таймер упал) → страница показывает дату снимка и метку «устарело» (> 26 ч) — тест «stale после 26 ч» (задача 6) и проверка смоука (задача 7).

---

### Task 1: Коды точек доставки `dest` для 12 городов + фикстура ответа

Разведка с результатом-данными: без неё нечего засевать в миграцию.

**Files:**
- Create: `scripts/wb-delivery-find-dest.py` (повторяемый скрипт снятия кодов)
- Create: `scripts/fixtures/wb-delivery/card-<nm>-<city>.json` (2–3 полных ответа `u-card` для тестов задачи 3: город с наличием всех размеров, город с размером без наличия)
- Create: `scripts/fixtures/wb-delivery/dest-points.json` (`[{code, city, dest, lat, lon}]`)

**Interfaces:**
- Produces: `dest-points.json` — коды для миграции (задача 2); фикстуры — для задачи 3.

- [ ] **Step 1:** Скрипт открывает страницу товара кабинета #1 (временный контекст, правила Global Constraints), через окно «Адреса» выбирает пункт выдачи в городе (поиск по названию города) и перехватывает `dest` из следующего запроса `__internal/u-card/cards/v4/detail`. Если окно выбора адреса не автоматизируется — найти эндпоинт, которым оно получает `dest`, и вызывать его через страницу (как в пробе — `page.route`, не ручной `fetch`). Города и коды точек: `msk` Москва, `vrn` Воронеж, `spb` Санкт-Петербург, `kzn` Казань, `sam` Самара, `krd` Краснодар, `mkh` Махачкала, `ekb` Екатеринбург, `nsk` Новосибирск, `krs` Красноярск, `khb` Хабаровск, `vvo` Владивосток.
- [ ] **Step 2:** Санити: для каждого `dest` снять карточку одного товара с остатком; `dist` у `msk` должен быть заметно меньше, чем у `vvo`, у `vvo`/`khb` — склады с меньшим `dist`, чем у `msk` для того же `vvo`. Записать таблицу «город → dest → медиана dist/hours» в вывод скрипта.
- [ ] **Step 3:** Проверить пакетный запрос: подменить `nm` на `a;b;c` (3 артикула кабинета) — вернулись ли все три `products`. Результат (да/нет, максимум, если да) записать в шапку скрипта комментарием — задача 4 читает его оттуда.
- [ ] **Step 3а:** Поискать источник названий складов по новым `wh` (статические файлы `static-basket-*`/эндпоинты, которые страница грузит при выборе адреса); нашёлся — записать URL и формат в шапку скрипта; нет — так и записать (страница покажет «склад №… · N км»).
- [ ] **Step 4:** Сохранить `dest-points.json` и фикстуры; убедиться, что в фикстурах нет `payload`-полей с чужими данными (обрезать `payload` у размеров — для тестов не нужен).
- [ ] **Step 5: Commit**

```bash
git add scripts/wb-delivery-find-dest.py scripts/fixtures/wb-delivery/
git commit -m "feat(wb-delivery): коды точек доставки WB и фикстуры ответа витрины"
```

---

### Task 2: Миграция 094 — справочник точек и таблица снимков

**Files:**
- Create: `db/migrations/094_wb_delivery_probe.sql`

**Interfaces:**
- Consumes: `dest-points.json` (задача 1).
- Produces:
  - `shared.wb_geo_points(code text PK, city text NOT NULL, subject text NOT NULL, fo text NOT NULL, cluster text NOT NULL, dest bigint NULL, lat double precision, lon double precision, sort int, is_active boolean NOT NULL DEFAULT true)`; `subject` — название субъекта как в файле контуров (задача 8), `fo` — как `okrug_name` в `wb_orders` («Центральный федеральный округ»), `cluster` — как `shared.region_to_cluster.cluster`. Гранты: SELECT для `saas_app`, `saas_ro`, `saas_triage`, `panel_local_ro`.
  - `tenant.wb_delivery_probe(cabinet_id bigint, probe_date date, point_code text, nm_id bigint, size_name text, wh_id bigint NULL, dist_km int NULL, hours int NULL, time1 int NULL, time2 int NULL, qty_at_wh int NULL, in_stock boolean NOT NULL, collected_at timestamptz NOT NULL, PRIMARY KEY (cabinet_id, probe_date, point_code, nm_id, size_name))`; RLS-политика по `app.cabinet_id` как в 063; `panel_local_ro_cab1` (SELECT, `cabinet_id = 1`); гранты `saas_app` (SELECT/INSERT/UPDATE/DELETE), `saas_ro`/`saas_triage` SELECT.
  - CHECK `jobs.collector_runs.run_kind` += `'wbdelivery'` (DROP/ADD, как 058, с полным прежним списком).

- [ ] **Step 1:** Написать миграцию: `CREATE … IF NOT EXISTS`, засев 12 точек `INSERT … ON CONFLICT (code) DO UPDATE SET dest = EXCLUDED.dest, …` с `dest` из задачи 1 (не снятый — `NULL`).
- [ ] **Step 2:** Применить дважды: `PGPASSFILE=/root/.pgpass-admin psql -U postgres -d saas -v ON_ERROR_STOP=1 -f db/migrations/094_wb_delivery_probe.sql` — оба раза без ошибок.
- [ ] **Step 3:** Проверка: `psql -h localhost -U saas_ro -d saas -Atc "select count(*), count(dest) from shared.wb_geo_points"` → `12|12` (или `12|N` с перечнем причин из задачи 1); `select policyname from pg_policies where tablename='wb_delivery_probe'` — две политики.
- [ ] **Step 4: Commit**

```bash
git add db/migrations/094_wb_delivery_probe.sql
git commit -m "feat(wb-delivery): миграция 094 — точки доставки и снимки сроков"
```

---

### Task 3: Разбор ответа витрины (чистое ядро) + селф-тест

**Files:**
- Create: `worker/collectors/wb_delivery_core.py`
- Create: `worker/collectors/wb_delivery_core_selftest.py`

**Interfaces:**
- Consumes: фикстуры задачи 1.
- Produces:
  - `parse_card(resp: dict, nm_ids: set[int]) -> list[dict]` — строка на (nm, размер): `{nm_id, size_name, wh_id, dist_km, hours, time1, time2, qty_at_wh, in_stock}`; `size_name` = `origName`, иначе `name`; `qty_at_wh` = Σ `stocks[].qty` по `stocks` с `wh == size.wh`; размер с `wh is None` → `in_stock=False`, остальные поля `None`. Товары вне `nm_ids` игнорируются.
  - `class WbShapeError(Exception)` — бросается, если нет `products`, у товара нет `sizes`, или у размера с `wh` нет `time1`/`time2` (сообщение называет поле и nm).
  - `missing_nms(resp, nm_ids) -> set[int]` — какие из запрошенных не вернулись.

- [ ] **Step 1: Write the failing test** (селф-тест в стиле `wb_stocks_selftest.py`: функции `test_*`, прогон в `__main__`, `assert`):
  - `test_parse_full_card` — по фикстуре «все размеры в наличии»: число строк = числу размеров, `hours == time1 + time2` у каждой, `in_stock is True`, значения первой строки совпадают с фикстурой.
  - `test_parse_out_of_stock_size` — размер с `wh: null` → `in_stock False`, `hours is None`.
  - `test_parse_missing_fields_raises` — у копии фикстуры удалить `time1` у одного размера с `wh` → `WbShapeError`, в тексте есть `time1`; удалить `products` → `WbShapeError`.
  - `test_missing_nms` — запросили `{nm, 1}` → `{1}`.
- [ ] **Step 2:** `cd worker/collectors && python3 -I wb_delivery_core_selftest.py` → FAIL (нет модуля).
- [ ] **Step 3:** Реализовать функции.
- [ ] **Step 4:** Тот же запуск → все PASS, exit 0.
- [ ] **Step 5: Commit**

```bash
git add worker/collectors/wb_delivery_core.py worker/collectors/wb_delivery_core_selftest.py
git commit -m "feat(wb-delivery): разбор ответа витрины WB по размерам"
```

---

### Task 4: Клиент витрины и сборщик `wb_delivery_probe`

**Files:**
- Create: `worker/wb_site_client.py`
- Create: `worker/collectors/wb_delivery_probe.py`
- Modify: `worker/db_pg.py` (две функции ниже)
- Test: дописать в `worker/collectors/wb_delivery_core_selftest.py`

**Interfaces:**
- Consumes: `parse_card`, `missing_nms`, `WbShapeError` (задача 3); таблицы задачи 2.
- Produces:
  - `class WbSiteClient` (контекстный менеджер): `__enter__` запускает браузер и открывает страницу `seed_nm`, получает токен антибота (ждать ответ 200 на `u-card` для `seed_nm`, до 3 попыток, иначе `WbSiteBlocked`); `fetch_cards(dest: int, nm_ids: list[int]) -> dict` — перезагрузка страницы с подменой `dest`/`nm` в запросе `**/__internal/u-card/cards/v4/detail*` через `page.route` и `route.continue_(url=...)`, возвращает JSON ответа; пауза ≥ 3 с между загрузками; не 200 → `WbSiteBlocked(status)`. Пакет `nm` — если задача 1 подтвердила, по `BATCH` штук (значение из шапки скрипта задачи 1), иначе по одному.
  - `class WbSiteBlocked(Exception)`.
  - `db_pg.wb_delivery_targets() -> list[int]` — активные WB-товары кабинета с `quantity > 0` в последнем снимке `wb_daily_stock` (активность — `tenant.item_status`, нет записи → активен).
  - `db_pg.wb_geo_points() -> list[dict]` — активные точки с `dest IS NOT NULL`, по `sort`.
  - `db_pg.replace_wb_delivery_point(day: str, point_code: str, rows: list[dict])` — одна транзакция: `DELETE` строк (cabinet, day, point) + вставка.
  - `run(client_factory, points, nm_ids, day, writer) -> int` — ядро прогона для теста: по точкам, `fetch_cards` → `parse_card` → `writer(day, code, rows)`; `WbSiteBlocked` на точке → точка пропущена, итог 3; `WbShapeError` → raise (exit 1); товары, не вернувшиеся (`missing_nms`), — итог 3, остальные строки точки пишутся. Возвращает exit-код.
  - CLI `wb_delivery_probe.py`: `SAAS_PROBE=1` → печать сводки (точка: строк, медиана hours) без записи; при `WbSiteBlocked` до первой точки — stderr `WB_SITE_BLOCKED: <причина>`, exit 1.

- [ ] **Step 1: Write the failing test** в селф-тест (фейковый клиент, без браузера/БД):
  - `test_run_ok` — 2 точки, фейк отдаёт фикстуру → `writer` вызван 2 раза, exit 0.
  - `test_run_partial_when_point_blocked` — фейк бросает `WbSiteBlocked` на второй точке → `writer` вызван только для первой, exit 3.
  - `test_run_partial_when_nm_missing` — фейк не вернул один nm → точка записана, exit 3.
  - `test_run_shape_error_raises` — фейк отдаёт ответ без `products` → `WbShapeError`, `writer` не вызван ни разу для этой точки.
- [ ] **Step 2:** Запуск селф-теста → новые тесты FAIL.
- [ ] **Step 3:** Реализовать `run`, `WbSiteClient`, функции `db_pg`, CLI.
- [ ] **Step 4:** Селф-тест → PASS.
- [ ] **Step 5:** Живая проба без записи (кабинет #1): `cd /opt/agents/saas && SAAS_PROBE=1 WB_SaaS_CABINET_ID=1 DISPLAY=:99 env -u HTTP_PROXY -u HTTPS_PROXY worker/.venv-cabinet/bin/python worker/collectors/wb_delivery_probe.py` (переменные окружения БД — как в `run_saas_collect.sh`) → по каждой из 12 точек строки и медиана; время прогона — записать.
- [ ] **Step 6: Commit**

```bash
git add worker/wb_site_client.py worker/collectors/wb_delivery_probe.py worker/db_pg.py worker/collectors/wb_delivery_core_selftest.py
git commit -m "feat(wb-delivery): сборщик сроков доставки с витрины WB"
```

---

### Task 5: Регистрация сборщика, режим запуска, таймер, гард

**Files:**
- Modify: `worker/orchestrator.py` (`WB_COLLECTORS`, `PAUSE_EXEMPT_COLLECTORS` по умолчанию, проверка `WB_TOKEN` в `_run_one`, список `--run-kind`)
- Modify: `worker/run_saas_collect.sh` (режим `wbdelivery`)
- Create: `deploy/systemd/saas-wb-delivery.service`, `deploy/systemd/saas-wb-delivery.timer`
- Create: `scripts/test-wb-delivery-registration.py`

**Interfaces:**
- Consumes: `wb_delivery_probe` (задача 4).
- Produces: режим `run_saas_collect.sh wbdelivery`; `run_kind='wbdelivery'`.

Решения: `wb_delivery_probe` — в конце `WB_COLLECTORS`, НЕ в `MAIN_COLLECTORS`; входит в `PAUSE_EXEMPT` (ключ WB не нужен); в `_run_one` проверка `WB_TOKEN` пропускается, если все сборщики прогона — `wb_delivery_probe` (по образцу `needs_ozon_creds`). Режим `wbdelivery`: `COLLECTORS=wb_delivery_probe`, `DAYS_FROM=0`, интерпретатор `.venv-cabinet`, `DISPLAY=:99`, прокси сняты, тот же `flock -w 600 -E 75 /run/lock/saas-cabinet.lock` (общий Xvfb с кабинетом Ozon; таймеры не пересекаются). Юнит: `Environment=SAAS_COLLECTOR_TIMEOUT_SEC=2700`, `TZ=Europe/Moscow`, `SuccessExitStatus=75`, `TimeoutStartSec=60min`, `OnFailure=saas-failure@%n.service`; таймер `OnCalendar=*-*-* 04:30:00`, `Persistent=true`.

- [ ] **Step 1: Write the failing test** — `scripts/test-wb-delivery-registration.py` по образцу `test-cabinet-registration.py` (AST оркестратора + исполнение вырезанного блока `case` с фейком): `wb_delivery_probe` в `WB_COLLECTORS`; не в `MAIN_COLLECTORS` sh; в дефолте `SAAS_PAUSE_EXEMPT`; режим `wbdelivery` даёт `COLLECTORS=wb_delivery_probe`, `PY` на `.venv-cabinet`, `DISPLAY=:99`, `HTTP_PROXY=unset`; `'wbdelivery'` есть в CHECK миграции 094 и в выборе `--run-kind`; юнит ссылается на `run_saas_collect.sh wbdelivery` и содержит `OnFailure=saas-failure@%n`.
- [ ] **Step 2:** `python3 scripts/test-wb-delivery-registration.py` → FAIL.
- [ ] **Step 3:** Внести правки (бэкап `orchestrator.py` и `run_saas_collect.sh` в `/opt/agentsDB/backups/`).
- [ ] **Step 4:** Гард → все PASS; `python3 scripts/test-cabinet-registration.py` → все PASS (не сломали кабинет Ozon).
- [ ] **Step 5:** `python -m worker.orchestrator --cabinet 1 --collectors wb_delivery_probe --run-kind wbdelivery` (через `run_saas_collect.sh wbdelivery`) → строка `jobs.collector_runs` со `status='ok'` и `rows_written > 0`; `select point_code, count(*) from tenant.wb_delivery_probe where cabinet_id=1 and probe_date=current_date group by 1` → 12 точек.
- [ ] **Step 6: Commit**

```bash
git add worker/orchestrator.py worker/run_saas_collect.sh deploy/systemd/saas-wb-delivery.service deploy/systemd/saas-wb-delivery.timer scripts/test-wb-delivery-registration.py
git commit -m "feat(wb-delivery): регистрация сборщика, режим wbdelivery и таймер 04:30"
```

---

### Task 6: Ядро расчёта страницы `lib/wbDelivery.js`

**Files:**
- Create: `lib/wbDelivery.js`
- Test: `lib/__tests__/wbDelivery.test.mjs`

**Interfaces:**
- Produces (чистые функции, без БД):
  - `BUCKETS = [24, 48, 72, 120]`; `bucketOf(hours: number|null) -> 0..4 | null` (`null` — нет данных).
  - `STALE_HOURS = 26`; `isStale(collectedAtIso: string, nowIso: string) -> boolean`.
  - `pointSummary(rows, { nmId?, size? }) -> { hours: number|null, n: number, outOfStock: number }` — медиана `hours` по строкам `in_stock` (после фильтра товара/размера); строки без наличия только считаются в `outOfStock`.
  - `pointsView(points, rowsByPoint, filter) -> [{ code, city, subject, fo, cluster, lat, lon, status: 'ok'|'no_dest'|'no_data', hours, n, outOfStock, bucket }]`.
  - `subjectFill(subjects: [{ name, fo, centroid:[lon,lat] }], pointsView) -> Map<name, { hours, bucket, pointCode, estimated: boolean }>` — своя точка (`point.subject === name`) → её срок, `estimated=false`; иначе ближайшая по центроиду точка того же `fo` со `status='ok'`, `estimated=true`; нет такой — `{ hours: null, bucket: null }`.
  - `MIN_FACT_N = 10`; `factCompare(promiseHours, fact: { medianDays, n } | null) -> { promiseDays, factDays, enough: boolean }` — `enough = fact && fact.n >= MIN_FACT_N`.
  - `worstItems(rows, limit = 5) -> [{ nmId, size, hours, distKm, whId, qtyAtWh }]` — по убыванию `hours`, только `in_stock`.

- [ ] **Step 1: Write the failing test** (`node:test`, `assert/strict`):
  - «bucketOf границы»: `bucketOf(24)===0`, `bucketOf(25)===1`, `bucketOf(120)===3`, `bucketOf(121)===4`, `bucketOf(null)===null`.
  - «out-of-stock не входит в медиану»: строки `[{in_stock:true,hours:30},{in_stock:true,hours:50},{in_stock:false,hours:null}]` → `{hours:40, n:2, outOfStock:1}`.
  - «фильтр товара и размера»: тот же набор с разными `nm_id`/`size_name` → медиана только по выбранным.
  - «точка без dest/без строк»: точка `dest:null` → `status 'no_dest'`, `hours null`, `bucket null`; точка с dest и без строк → `'no_data'`.
  - «субъект без своей точки берёт ближайшую своего ФО»: Новосибирская обл. — своя точка `nsk`; Томская обл. (ФО Сибирский, центроид ближе к `nsk`, чем к `krs`) → `pointCode 'nsk'`, `estimated true`; субъект ФО без точек со `status 'ok'` → `hours null`.
  - «stale после 26 ч»: `isStale('2026-12-17T04:30:00Z','2026-12-18T06:29:00Z')===false`, `…'2026-12-18T06:31:00Z'===true`.
  - «мало данных»: `factCompare(48, {medianDays:3, n:9}).enough===false`; `n:10 → true`; `promiseDays === 2`.
- [ ] **Step 2:** `node --test lib/__tests__/wbDelivery.test.mjs` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** Тот же запуск → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/wbDelivery.js lib/__tests__/wbDelivery.test.mjs
git commit -m "feat(wb-delivery): ядро расчёта сроков по точкам и субъектам"
```

---

### Task 7: Данные, факт по товару, API и смоук

**Files:**
- Create: `lib/wbDeliveryData.js`
- Modify: `lib/geoMetrics.js` (`wbSpeedByOkrug`: необязательные `nmId`, `size`)
- Create: `app/api/cabinets/[id]/wb-delivery/route.js`
- Create: `scripts/smoke-wb-delivery.mjs`

**Interfaces:**
- Consumes: ядро задачи 6; таблицы задачи 2.
- Produces:
  - `wbSpeedByOkrug(db, { from, to, nmId?, size? })` — при `nmId` добавляется `AND o.nm_id = ?`, при `size` — `AND o.tech_size = ?`; без них поведение и SQL прежние (сторож `scripts/check-geo-canon.mjs` должен остаться зелёным).
  - `loadWbDelivery(cabinetId, { date?, nmId?, size? }) -> { snapshot: { date, collectedAt, stale }, points: pointsView[], rows, items: [{ nmId, name, article, sizes:[...] }], notOnWb: [{ nmId, name }], fact: [{ fo, medianDays, n }], history: { [pointCode]: [{ date, hours }] } }` — `rows` последнего снимка (или на `date`); факт — FBO из `wbSpeedByOkrug` за 30 полных дней по вчера (МСК) с тем же фильтром; история — медиана по точке за 30 дней; `notOnWb` — активные товары, которых нет в снимке.
  - `GET /api/cabinets/[id]/wb-delivery?date=&nm=&size=` → ответ `loadWbDelivery` (`withCabinet`, все роли, только чтение; битая дата → последний снимок).

- [ ] **Step 1:** Правка `wbSpeedByOkrug` (бэкап), затем `node scripts/check-geo-canon.mjs` → прежний результат (ALL PASS).
- [ ] **Step 2:** Написать `lib/wbDeliveryData.js` и роут (бэкап не нужен — новые файлы).
- [ ] **Step 3:** Смоук `scripts/smoke-wb-delivery.mjs` (только чтение, аутентификация sealed-cookie как `smoke-buyout.mjs`), проверки: ответ 200; снимок не старше 26 ч; у каждой точки с `dest` — `status 'ok'`; у всех строк `in_stock` — `hours > 0`; число строк ответа = `count(*)` по `tenant.wb_delivery_probe` за дату снимка (прямой SQL под `saas_ro`); каждый товар из `wb_delivery_targets`-эквивалента (прямой SQL) есть в `rows` или в `notOnWb`; медиана `msk` < медианы `vvo` — печатать, не валить.
- [ ] **Step 4:** `npm run build && systemctl restart saas-web`, затем `node scripts/smoke-wb-delivery.mjs 1` → все PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/wbDeliveryData.js lib/geoMetrics.js "app/api/cabinets/[id]/wb-delivery/route.js" scripts/smoke-wb-delivery.mjs
git commit -m "feat(wb-delivery): API сроков доставки с фактом заказ→выкуп по товару"
```

---

### Task 8: Контуры субъектов РФ — ⛔ ЖДЁТ РЕШЕНИЯ ВЛАДЕЛЬЦА ПО ГРАНИЦАМ

Не начинать, пока в спеке раздел «Решение владельца по границам» не закрыт ответом владельца.

**Files:**
- Create: `public/geo/ru-subjects.json` (упрощённые контуры, ≤ ~300 КБ, уже спроецированные в координаты SVG `viewBox="0 0 1000 560"`)
- Create: `scripts/build-ru-subjects.mjs` (сборка файла из исходника; исходник и лицензия — в шапке)
- Create: `lib/ruSubjects.js` (`SUBJECT_FO: Record<string, string>` — субъект → ФО как в `wb_orders.okrug_name`)
- Test: `lib/__tests__/ruSubjects.test.mjs`

**Interfaces:**
- Produces: `ru-subjects.json` = `{ viewBox, subjects: [{ name, fo, centroid:[lon,lat], path }] }`; `name` совпадает с `shared.wb_geo_points.subject` для всех 12 точек.

- [ ] **Step 1: Write the failing test:** каждое `subjects[].name` есть в `SUBJECT_FO`; каждое `fo` — одно из значений `okrug_name`, встречающихся в `wb_orders` (список в тесте константой); для 12 субъектов точек из миграции 094 `name` найден; размер файла < 400 000 байт; Чукотка (`Чукотский автономный округ`) — `path` без скачка через всю ширину (все x в правой половине `viewBox`).
- [ ] **Step 2:** `node --test lib/__tests__/ruSubjects.test.mjs` → FAIL.
- [ ] **Step 3:** Собрать файл скриптом: источник с совместимой лицензией (Natural Earth admin-1, public domain, либо производная OSM с атрибуцией ODbL на странице), набор субъектов — по решению владельца; проекция — коническая равноугольная (Ламберт, стандартные параллели 52° и 64°, центральный меридиан 100° в.д.), долготы < 0 сдвигаются на +360 до проекции; упрощение до лимита размера.
- [ ] **Step 4:** Тест → PASS.
- [ ] **Step 5: Commit**

```bash
git add public/geo/ru-subjects.json scripts/build-ru-subjects.mjs lib/ruSubjects.js lib/__tests__/ruSubjects.test.mjs
git commit -m "feat(wb-delivery): контуры субъектов РФ для карты"
```

---

### Task 9: Страница «Доставка WB» — карта, таблица, меню

**Files:**
- Create: `app/cabinets/[id]/wb-delivery/page.js`, `app/cabinets/[id]/wb-delivery/WbDeliveryPage.jsx`, `app/cabinets/[id]/wb-delivery/RegionMap.jsx`
- Modify: `lib/cabinetNav.js` (вкладка `{ label: "Доставка WB", href: "/wb-delivery" }` после «География» в `orders.tabs`)
- Test: `lib/__tests__/cabinetNav.test.mjs` (должен остаться зелёным; новая страница — во вкладках)

**Interfaces:**
- Consumes: API задачи 7; `subjectFill`, `bucketOf`, `factCompare`, `worstItems`, `isStale` (задача 6); `ru-subjects.json`, `SUBJECT_FO` (задача 8).

Требования к виду (решения спеки и Global Constraints): шапка — «Обещание WB покупателю на <дата время>», метка «устарело» при `stale`; фильтры товар/размер (URL `?nm=&size=`); карта — субъекты закрашены по `subjectFill` (палитра последовательная, 5 ступеней через `lib/palette.js`, обе темы; серый — нет данных; у оценочных — штриховка или пониженная насыщенность + подпись «оценка по точке <город>» в подсказке), точки городов — кружки с подписью часов/дней; легенда шкалы; подсказка/клик по субъекту — обещание, факт ФО (`factCompare`; при `!enough` — «мало данных», серым), худшие товары (`worstItems`), мини-график `history` точки за 30 дней (SVG-линия, без библиотек). Под картой — таблица «точка × товар» с раскрытием по размерам: срок (ч и ≈ дни), км, «склад №… · N км», остаток на складе WB, «нет в наличии»; сортировка `lib/useSort.js`; ниже — список `notOnWb` «нет на WB — не замерялось». Правила D1–D7 из AGENTS.md (cabinetId-проп, backticks в fetch, хуки до ранних return).

- [ ] **Step 1:** Добавить вкладку в `lib/cabinetNav.js`; `node --test lib/__tests__/cabinetNav.test.mjs` → PASS.
- [ ] **Step 2:** `RegionMap.jsx` — props `{ subjects, fill: Map, points, onSelect(name) }`, чистый SVG; `WbDeliveryPage.jsx` — данные, фильтры, таблица.
- [ ] **Step 3:** `npm run build` без ошибок; `systemctl restart saas-web`; `grep -rn 'fetch("[^"]*\${' app/cabinets/\[id\]/wb-delivery/` → пусто.
- [ ] **Step 4:** Проверка в браузере (skill `run`/Playwright, кабинет #1, обе темы): скриншоты страницы без фильтра и с фильтром по товару; Москва и Владивосток разного цвета; клик по субъекту без своей точки показывает «оценка по точке …»; консоль без ошибок. Скриншоты — в `/opt/agentsDB/exchange` для владельца.
- [ ] **Step 5: Commit**

```bash
git add "app/cabinets/[id]/wb-delivery/page.js" "app/cabinets/[id]/wb-delivery/WbDeliveryPage.jsx" "app/cabinets/[id]/wb-delivery/RegionMap.jsx" lib/cabinetNav.js
git commit -m "feat(wb-delivery): страница «Доставка WB» — карта регионов и таблица"
```

---

### Task 10: Выкатка и документация

**Files:**
- Modify: `AGENTS.md` (строка в TL;DR-таблице + строка в «Боевое расписание»)

- [ ] **Step 1:** `cp deploy/systemd/saas-wb-delivery.* /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now saas-wb-delivery.timer`; `systemctl list-timers saas-wb-delivery.timer` → следующий запуск 04:30.
- [ ] **Step 2:** Прогон всего набора: селф-тест задачи 3, гарды задачи 5, `node --test lib/__tests__/wbDelivery.test.mjs lib/__tests__/ruSubjects.test.mjs lib/__tests__/cabinetNav.test.mjs`, `node scripts/check-geo-canon.mjs`, `node scripts/smoke-wb-delivery.mjs 1` → все зелёные.
- [ ] **Step 3:** AGENTS.md: TL;DR — «Карта доставки WB (обещание витрины по 12 городам × товары × размеры, браузер на сервере, миграция 094)» → файлы, смоук; расписание — `saas-wb-delivery` 04:30.
- [ ] **Step 4:** На следующее утро: `select status, rows_written from jobs.collector_runs where run_kind='wbdelivery' order by started_at desc limit 1` → `ok`.
- [ ] **Step 5: Commit**

```bash
git add AGENTS.md
git commit -m "docs(wb-delivery): карта доставки WB в AGENTS.md"
```
