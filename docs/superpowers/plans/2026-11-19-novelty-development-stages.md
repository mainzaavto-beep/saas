# Новинки: этапы разработки в «Производственном плане» — план работ

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** новинка (внутренний артикул в разработке) проходит круги образца (пошив → приезд → решение), этапы видны в
«Производственном плане», у артикулов — метка «Разработка / Первый заказ / Боевой».

**Architecture:** миграция 087 (колонка `dev_started_at` + таблица кругов) → чистое ядро `lib/novelty.js` → БД
`lib/noveltyData.js` → роуты `production-plan` (GET отдаёт `novelties`/`badges`, POST — действия кругов, только owner) и
`supplier-articles` (`create` с `novelty`, `dev_set`/`dev_clear`, только owner) → страницы плана и справочника.

**Tech Stack:** Next.js 14 App Router, PostgreSQL (RLS по `cabinet_id`), node:test.

**Spec:** `docs/superpowers/specs/2026-11-19-novelty-development-stages-design.md` (+ часть 1:
`docs/superpowers/specs/2026-11-19-production-plan-orders-colors-design.md`).

## Global Constraints
- Миграция идемпотентна, только добавляет; `panel_local_ro` и `saas_triage` — REVOKE ALL на новую таблицу (как 084).
- `SAMPLE_TRANSIT_DAYS = 10`; круг может быть без дат; ограничения «хотя бы одна дата» в БД нет.
- Писать круги, `novelty`, `dev_set`, `dev_clear` — только `owner` (403 остальным). Читать — все члены кабинета.
- Комментарий круга (`note`) не-owner'у не отдаётся.
- Этапы не входят в «Заказано / План / Всего, шт», итоги, «Потребность».
- Пустой `catch {}` без `console.error` запрещён. Эксперименты/смоук — только кабинет #1.
- После правок `app/`/`lib/` — `npm run build && systemctl restart saas-web`; `next dev` в каталоге прода не запускать.

## Review Focus
1. Решение «доработка» на НЕ последнем круге → 400, ничего не пишется (тест ядра `canDecide`).
2. Удаление круга, после которого есть живой круг → 400 (тест `canDeleteRound`).
3. Новинка без заказов и партий видна в сетке строкой с нулями (тест `buildPlanGrid` с `novelties`).
4. Сотрудник не видит `note` кругов и получает 403 на запись (смоук).
5. Артикул удалён мягко → его новинка/круги не приходят в GET (SQL в `loadNovelties` фильтрует `deleted_at`).

---

### Task 1: Миграция 087

**Files:** Create `db/migrations/087_novelty_rounds.sql`

- [ ] **Step 1:** `ALTER TABLE tenant.supplier_articles ADD COLUMN IF NOT EXISTS dev_started_at TIMESTAMPTZ;`
  `CREATE TABLE IF NOT EXISTS tenant.article_sample_rounds (cabinet_id BIGINT NOT NULL, id BIGSERIAL NOT NULL,
  article_id BIGINT NOT NULL, round_no INT NOT NULL CHECK (round_no > 0), sew_due DATE, sew_done DATE, arrive_due DATE,
  arrive_done DATE, decision TEXT CHECK (decision IN ('ok','minor','rework')), decision_at DATE, note TEXT,
  created_by BIGINT, created_at/updated_at TIMESTAMPTZ DEFAULT now(), deleted_at TIMESTAMPTZ, PRIMARY KEY (cabinet_id, id));`
  уникальный индекс `(cabinet_id, article_id, round_no) WHERE deleted_at IS NULL`. RLS-политика `tenant_iso_…` для
  `saas_app`, GRANT на таблицу и sequence, REVOKE для `panel_local_ro`/`saas_triage` (если роли есть) — по образцу 084.
- [ ] **Step 2:** `PGPASSFILE=/root/.pgpass-admin psql -h localhost -U postgres -d saas -f db/migrations/087_novelty_rounds.sql` дважды — оба раза без ошибок.

### Task 2: Ядро `lib/novelty.js`

**Files:** Create `lib/novelty.js`, `lib/__tests__/novelty.test.mjs`

**Interfaces (Produces):**
- `SAMPLE_TRANSIT_DAYS = 10`, `DECISIONS = ["ok","minor","rework"]`, `DECISION_LABELS = { ok: "Заказ", minor: "Мелкие правки → заказ", rework: "Доработка" }`
- `BADGES = { dev: "Разработка", first_order: "Первый заказ", live: "Боевой" }`
- `roundDates(r) → { sewDt, arriveDt, arriveDefault }` (arriveDt = arrive_done || arrive_due || sew(done||due)+10)
- `validateRoundInput(raw) → { ok, value: { sew_due, sew_done, arrive_due, arrive_done, note } } | { ok:false, error }` (даты `YYYY-MM-DD`|null, note ≤ 500)
- `devStage(rounds) → { state: "none"|"sewing"|"transit"|"decision"|"rework"|"done", roundNo: number|null }` — по последнему кругу (по `round_no`)
- `articleBadge({ devStarted, hasCard, ordered, stage }) → "live"|"first_order"|"dev"|null`
- `canDecide(rounds, id, decision) → string|null` (ошибка или null), `canDeleteRound(rounds, id) → string|null`
- `sampleMarks(rounds, { scale, today, showDone }) → { [colKey]: [{ kind: "sew"|"arrive", roundNo, done, late, isDefault }] }` (колонки — `bucketOf` из `lib/productionPlan.js`; без даты — не ставится)

- [ ] **Step 1: тесты** (`node --test lib/__tests__/novelty.test.mjs`):
  - `roundDates({ sew_due: "2026-11-25" })` → `{ sewDt: "2026-11-25", arriveDt: "2026-12-05", arriveDefault: true }`; `{}` → все null.
  - `devStage([])` → `{ state: "none", roundNo: null }`; круг без `sew_done` → `sewing`; `sew_done` без `arrive_done` → `transit`; `arrive_done` без решения → `decision`; решение `minor` → `done`; последний с `rework` → `rework`.
  - `articleBadge`: `hasCard` → `live` (даже в разработке); stage `done` → `first_order`; `ordered` → `first_order`; `devStarted` → `dev`; иначе `null`.
  - `canDecide`: id не последнего круга → ошибка; неизвестное решение → ошибка; `null` на последнем → null.
  - `canDeleteRound`: не последний → ошибка; последний → null.
  - `sampleMarks` (TODAY `2026-11-15`, `scale: "week"`): круг `sew_due 2026-11-25` → в `2026-11-23` метка `sew`, в `2026-11-30` метка `arrive` с `isDefault`; `sew_due 2026-11-10` без факта → в `late`; сделанное (`sew_done`) без `showDone` не ставится.
  - `validateRoundInput({ sew_due: "10.11.2026" }).ok === false`; `{}` → ok, все null.
- [ ] **Step 2:** прогнать — FAIL (нет модуля). **Step 3:** реализовать. **Step 4:** PASS.
- [ ] **Step 5:** в `lib/productionPlan.js` `buildPlanGrid` — опция `novelties = [{ key, label }]`: группа с таким ключом создаётся пустой (total 0, lots []), если её нет; тест в `productionPlan.test.mjs`: `buildPlanGrid([], { novelties: [{ key: "a:5", label: "НОВ-1" }] })` → одна группа `a:5`, `total 0`, итоги 0.

### Task 3: БД и роуты

**Files:** Create `lib/noveltyData.js`; Modify `lib/purchaseItemsData.js` (`loadDirectory` — `dev_started_at::text AS dev_started_at` в SELECT и в объекте), `app/api/cabinets/[id]/production-plan/route.js`, `app/api/cabinets/[id]/supplier-articles/route.js`

**Interfaces:** `loadRounds() → [{ id, article_id, round_no, sew_due, sew_done, arrive_due, arrive_done, decision, decision_at, note }]` (живые, у живых артикулов); `lockRounds(articleId)` (`FOR UPDATE`); `insertRound(articleId, roundNo, v, userId) → id`; `updateRound(id, v)`; `setDecision(id, decision)`; `deleteRound(id)` (мягко); `setDevStarted(articleId, on)`.

- [ ] **Step 1: GET production-plan** — к ответу: `novelties: [{ key: "a:<id>", id, label: a.code, stage, rounds }]` (артикулы с `dev_started_at`; `rounds[].note` — только owner, иначе поле удалено) и `badges: { "a:<id>": badge }` для всех артикулов справочника (`hasCard` = есть links; `ordered` = есть строка `buildItems.rows` с этим `groupKey` и `orderStatus !== "draft"`).
- [ ] **Step 2: POST production-plan**, все — `if (cabinet.role !== "owner") return bad(..., 403)` ДО записи:
  `round_create { article_id, ...даты, note }` (артикул живой и с `dev_started_at`; номер = max+1; если последний круг без решения → 400 «сначала решение по кругу N»);
  `round_update { id, ... }`; `round_decide { id, decision|null }` (`canDecide`; `rework` → ещё и пустой следующий круг; `decision_at = today`);
  `round_delete { id }` (`canDeleteRound`).
- [ ] **Step 3: POST supplier-articles** — `create` c `novelty: true` (owner: ставит `dev_started_at = now()` и пустой круг 1; не-owner с `novelty` → 403), `dev_set { id }` / `dev_clear { id }` (owner). GET отдаёт `dev_started_at` и `badge` у каждого элемента.
- [ ] **Step 4:** `node --test lib/__tests__/supplierPrivacyGuard.test.mjs lib/__tests__/roleGuards.test.mjs` — PASS; если гард требует регистрации нового роута/действия — добавить по его сообщению.

### Task 4: Страница плана

**Files:** Modify `app/cabinets/[id]/production-plan/ProductionPlanPage.jsx`

- [ ] **Step 1:** `buildPlanGrid(..., { novelties: data.novelties })`; плашка метки (`BADGES`) под названием группы, если `badges[g.key]`; для `dev` — «Разработка · круг N» + этап (`devStage`).
- [ ] **Step 2:** в раскрытой строке новинки — первая подстрока «Образцы»: в ячейках значки ✂ (sew) / ✈ (arrive) с номером круга из `sampleMarks`, просрочка — красным, расчётная — курсив; клик по подстроке/ячейке → окно кругов.
- [ ] **Step 3:** окно кругов (owner — правка; остальные — просмотр без комментариев): по кругу даты «Пошив до / факт», «Образец ≈ / приехал», комментарий, «Сохранить»; у последнего — кнопки решений (`DECISION_LABELS`), «Снять решение», «Удалить круг»; «+ Круг», когда последний с решением `rework` удалён/нет кругов.
- [ ] **Step 4:** фильтр источника — пункт «Новинки» (группы с `badges` `dev`/`first_order`).
- [ ] **Step 5:** `npm run build` — без ошибок.

### Task 5: Страница справочника

**Files:** Modify `app/cabinets/[id]/supplier-articles/SupplierArticlesPage.jsx`

- [ ] **Step 1:** owner: рядом с «+ Модель» кнопка «+ Новинка» (тот же ввод, `novelty: true`); в строке модели — «Сделать новинкой» / «Убрать из новинок»; у всех — плашка метки (`BADGES`).
- [ ] **Step 2:** `npm run build`.

### Task 6: Смоук, документация, деплой

**Files:** Create `scripts/smoke-novelty.mjs`; Modify `AGENTS.md` (строка TL;DR про план + абзац в блоке «Производственный план»)

- [ ] **Step 1: смоук** (`PGPASSFILE=/root/.pgpass-admin node scripts/smoke-novelty.mjs 1`), только кабинет #1, метка `__smoke-novelty…`: owner создаёт новинку → GET: badge `dev`, круг 1 → `round_update` дат → `round_decide rework` → есть круг 2 → `round_decide` круга 1 повторно → 400 → `round_decide minor` круга 2 → badge `first_order`; временный наблюдатель: 403 на `round_create`, в GET у кругов нет `note`; отпечаток `purchase_order_lines` и чужих `production_plan_items` до/после равен; уборка (круги, артикул, наблюдатель). Ожидание: `ALL PASS`.
- [ ] **Step 2:** `npm run build && systemctl restart saas-web`; прогнать `smoke-novelty`, `smoke-production-plan`, `node --test lib/__tests__/{novelty,productionPlan,supplierPrivacyGuard,roleGuards,cabinetNav}.test.mjs` — всё зелёное; скриншот плана с новинкой.
- [ ] **Step 3:** AGENTS.md; коммит — по слову владельца.
