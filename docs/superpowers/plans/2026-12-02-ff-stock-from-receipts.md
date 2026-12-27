# Остаток на ФФ из «Учтено» — план

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]`.

**Goal:** блок «На ФФ из закупок ≈» на `/inventory`: модель × размер, принято − ушло на WB/Ozon.
**Architecture:** только чтение; расчёт — `aggregateSupply` + поставки МП (как «Честный знак»), чистое ядро
`lib/ffFromOrders.js`, БД-слой `lib/ffFromOrdersData.js`, роут `inventory/ff-orders`, компонент на странице.
**Tech Stack:** Next.js 14, node:test, PostgreSQL (RLS).
**Spec:** `docs/superpowers/specs/2026-12-02-ff-stock-from-receipts-design.md`

## Global Constraints
- В БД не пишем. Цифра «На ФФ ≈» по модели/размеру = `loadMarkingNeed().ff` (одна цифра везде).
- Ответ для не-владельца — через маску `loadPrivacy`; роут в `MASKED` гарда `supplierPrivacyGuard`.
- Пустой `catch {}` без `console.error` запрещён; хуки — до ранних return (D7).

## Review Focus
- Модель без карточек → `toWb/toOzon = null`, `ff = accepted`.
- Ушло на МП больше принятого по размеру → `ff = 0`, не минус.
- Размер, ушедший на МП, но не принятый из заказов → в строки не попадает.
- Принятое без модели → `unmatched` (с маской), в итог моделей не входит.
- Снятое «Учтено» → не в `accepted` (статус ≠ accepted — уже так в `aggregateSupply`).

---

### Task 1: `aggregateSupply` отдаёт принятое без модели
**Files:** Modify `lib/orderPlan.js` (`aggregateSupply`), Test `lib/__tests__/orderPlan.test.mjs`
**Produces:** `aggregateSupply(...)` → `{ per, unmatched, unmatchedAccepted: [{label, variant, qty}] }` (label через `entryLabel`, qty — принятое как у моделей, сортировка по qty ↓).
- [ ] Тест «принятая часть без модели → unmatchedAccepted, не в unmatched» → FAIL → реализация → PASS (`node --test lib/__tests__/orderPlan.test.mjs`).

### Task 2: поставки МП по площадкам
**Files:** Modify `lib/orderPlanData.js`
**Produces:** `loadToMpBySizeSplit(wbIds, ozIds, ffStart)` → `{ wb: Map(normSize→шт), ozon: Map }`; `loadToMpBySize` = сумма двух (поведение прежнее).

### Task 3: чистое ядро
**Files:** Create `lib/ffFromOrders.js`, Test `lib/__tests__/ffFromOrders.test.mjs`
**Produces:** `buildFfFromOrders({ directory, per, toMp, unmatchedAccepted })` где `toMp: Map(articleId → {wb, ozon})`
→ `{ models: [{articleId, code, name, photo, hasCards, accepted, toWb, toOzon, ff, sizes: [{size, accepted, toWb, toOzon, ff}]}], totals: {accepted, toWb, toOzon, ff}, unmatched }`.
Размеры — ключи `per.arrivedBy` (имя — из `per.variants`), `ff = max(0, accepted − wb − ozon)` по размеру, модель = Σ размеров; без карточек `toWb/toOzon = null`, `ff = accepted`; модели без принятого не выводятся; сортировка по ff ↓.
- [ ] Тесты: обычная модель; ушло > принято → 0; без карточек; размер только в toMp — нет строки; итоги. FAIL → реализация → PASS.

### Task 4: БД-слой + роут + гард
**Files:** Create `lib/ffFromOrdersData.js` (`loadFfFromOrders(ctx)`), Create `app/api/cabinets/[id]/inventory/ff-orders/route.js` (GET, `loadPrivacy(cabinet.role, {directory})`), Modify `lib/__tests__/supplierPrivacyGuard.test.mjs` (`MASKED` += `inventory/ff-orders`).
- [ ] `node --test lib/__tests__/supplierPrivacyGuard.test.mjs` PASS.

### Task 5: блок на странице
**Files:** Create `app/cabinets/[id]/inventory/FfFromOrders.jsx`, Modify `InventoryPage.jsx` (вставка сверху).
Модель раскрывается по размерам; колонки Принято / Ушло на WB / Ушло на Ozon / На ФФ ≈; «нет карточек» + ссылка на `/supplier-articles`; галочка «показать закончившиеся»; список «Принято, но не сопоставлено»; подпись про ≈.

### Task 6: смоук, документация, деплой
**Files:** Create `scripts/smoke-ff-from-orders.mjs` (только чтение: `withTenant(1)` — ff по модели/размеру = `loadMarkingNeed`; Σ accepted = Σ принятых частей `buildItems`; HTTP 200 owner), Modify `AGENTS.md` (строка в TL;DR).
- [ ] `npm run build && systemctl restart saas-web` → смоук PASS → все `lib/__tests__` PASS.
