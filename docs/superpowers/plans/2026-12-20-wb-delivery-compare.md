# Доставка WB: «Было → стало» и поставки на графике — план

> Исполнение: superpowers:executing-plans (в этой сессии, решение владельца «делай» 20.12.2026).

**Goal:** сравнение обещанного срока доставки между двумя снимками (вручную или кнопкой поставки) и отметки поставок на графике 30 дней.

**Architecture:** чистые функции в `lib/wbDelivery.js` (даты по умолчанию, даты поставки, сравнение снимков); `lib/wbDeliveryData.js` грузит строки двух дат и поставки `wb_incomes` за 60 дней; страница — новый блок и отметки на графике.

**Spec:** `docs/superpowers/specs/2026-12-20-wb-delivery-compare-design.md`

## Global Constraints

- Только чтение: без миграций, сборщиков, новых таблиц.
- Медианы как на карте: товар = медиана по размерам в наличии, город = медиана по товарам (`pointSummary`).
- Склад — «склад №… · N км» (ближайший размер в наличии), номер сменился — «новый склад».
- Окно поставок — 60 дней; N после приёмки — 3/7/14, по умолчанию 7.
- `npm run build && systemctl restart saas-web` только после слияния, с разрешения (уже дано: «делай»).

## Review Focus

1. Один снимок в истории → сравнивать не с чем: блок не падает, пишет «нужен второй замер».
2. Поставка раньше первого снимка → «замеров до этой поставки нет (замеры с ДД.ММ)».
3. Поставка без `date_close` (не принята) → «Стало» = последний снимок, подпись «ещё не принята».
4. Товар есть только в одном снимке → «не замерялся», в итог города не влияет на разницу товара.
5. `from`/`to` не из списка снимков или `from > to` → значения по умолчанию / перестановка.

### Task 1: ядро сравнения

**Files:** `lib/wbDelivery.js`, `lib/__tests__/wbDelivery.test.mjs`

**Produces:**
- `defaultCompareDates(dates: string[] /* любые, ISO */) → { from: string|null, to: string|null }` — to = последний; from = последний ≤ to−7 дн, иначе самый ранний; < 2 дат → from = null.
- `SUPPLY_AFTER_DAYS = [3, 7, 14]`, `supplyCompareDates(supply {date, dateClose}, dates, afterDays=7) → { from, to, reason: null|"no_before"|"no_after", note: null|"not_accepted"|"too_early", firstDate }`.
- `SAME_HOURS = 1`; `compareSnapshots(points, rowsFrom, rowsTo, filter) → { cities: [{code, city, before, after, diff, items:[{nmId, before, after, diff, newWh}]}], summary: {faster, slower, same, noData} }`; сторона товара `{status: "ok"|"out_of_stock"|"absent", hours, whId, distKm}`; diff = after − before (только если обе ok); города без dest пропускаются.

Тесты: по одному на каждую строку Review Focus 1–4 + базовые (быстрее/медленнее/без изменений, новый склад, фильтр размера).

### Task 2: данные и API

**Files:** `lib/wbDeliveryData.js`, `app/api/cabinets/[id]/wb-delivery/route.js`, `scripts/smoke-wb-delivery.mjs`

- `loadWbDelivery(cabinetId, { date, nmId, size, from, to })`: from/to только из списка снимков, иначе `defaultCompareDates`; from > to — переставить. Ответ += `compare: { from, to, ...compareSnapshots }` (from null → `cities: []`), `supplies: [{ incomeId, date, dateClose, warehouse, accepted, declared, nmIds }]` (60 дней, новые сверху), `historyPeriod: { from, to }`.
- Роут пробрасывает `?from=&to=`.
- Смоук: compare по умолчанию — to = последний снимок; Σ городов в summary = городам с dest; supplies = прямой SQL по `wb_incomes`; `?from=битое` → по умолчанию.

### Task 3: страница

**Files:** `app/cabinets/[id]/wb-delivery/WbDeliveryPage.jsx`, `app/cabinets/[id]/wb-delivery/CompareBlock.jsx` (новый)

- `CompareBlock`: две даты (select из `snapshot.dates`), кнопки поставок (фильтр по выбранному товару), переключатель 3/7/14, итог, таблица город → товары (раскрытие строки города), сортировка по разнице, оговорка про СЦ.
- `Spark`: ось — даты `historyPeriod`, пунктирные отметки поставок (при товаре — только с ним) с подсказкой «Поставка №, СЦ, шт».
- Проверка: build, скриншот обеих тем.

### Task 4: документация и выкатка

AGENTS.md (строка карты доставки), ревью ветки, слияние в `feat/marking-codes`, build, restart, смоук, скриншот.
