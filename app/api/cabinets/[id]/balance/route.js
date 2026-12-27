// /api/cabinets/[id]/balance — бухгалтерский баланс (актив/пассив) + каталог счетов.
//
// GET (без date) → «живой» баланс на сегодня: ручные поля (касса/кредиты) из
//   последнего РЕАЛЬНОГО снапшота (as_of_date <= сегодня) + авто-остатки (МП,
//   склад/ФФ, в пути), посчитанные на сегодня. Заглушки «даты будущего» (напр.
//   2099-12-31) игнорируются фильтром as_of_date <= current_date.
// GET ?date=YYYY-MM-DD → срез на дату: ближайший снапшот <= date + авто на date.
// GET ?history=1 → история снапшотов.
//
// POST {as_of_date, fields, accounts, receivables, note} → upsert снапшота на дату (страница шлёт
//   его автоматически через ~1 с после правки — кнопки «сохранить» больше не нужно помнить).
// POST {subject, account_name}            → add_account (каталог счетов).
// POST {id, account_name}                  → rename_account (каталог).
//
// DELETE ?id=N → soft-delete счёта из каталога (archived=1).
//
// Контракт фронта: плоские поля stockBreakdown/mpBalanceBreakdown/
// ffStockBreakdown/supplierPaidBreakdown + catalog + available_dates + accounts.
// (Фронт /fin-balance читает именно плоские поля, а не вложенный auto.)
import { NextResponse } from "next/server";
import { tenantQuery } from "@/lib/db.js";
import { withCabinet } from "@/lib/withCabinet.js";
import { stockBreakdown } from "@/lib/mpStockValue.js";
import { ffStockBreakdown } from "@/lib/ffStockValue.js";
import { mpBalanceBreakdown } from "@/lib/mpBalance.js";
import { ordersPaidToSupplier, ordersSupplierDebt } from "@/lib/purchaseOrdersData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
// num(): защищает суммы от NaN-каскада, если хелпер вернул нечисло (напр.
// mpBalance при отсутствии токенов отдаёт {} без .total → NaN съел бы весь актив).
const num = (v) => (Number(v) || 0);

// Баланс (активы/пассивы, деньги на счетах) — только владелец, включая чтение
// (спека «Менеджеры и премия» 2026-10-08 §1): менеджер видит всё, кроме этой страницы.
export const GET = withCabinet(async (req, { cabinet }) => {
  const url = new URL(req.url);
  const dateQ = url.searchParams.get("date");
  const history = url.searchParams.get("history") === "1";

  if (history) {
    const dateFrom = url.searchParams.get("date_from") || "";
    const dateTo = url.searchParams.get("date_to") || "";
    const conds = [];
    const params = [];
    if (dateFrom) { conds.push("as_of_date >= $" + (params.length + 1)); params.push(dateFrom); }
    if (dateTo) { conds.push("as_of_date <= $" + (params.length + 1)); params.push(dateTo); }
    conds.push("as_of_date <= current_date::text"); // заглушка 2099-12-31 — не история
    const where = "WHERE " + conds.join(" AND ");
    // Итоги считаются здесь: в таблице колонок assets_total/net_worth нет (график и таблица истории
    // до 21.11.2026 читали несуществующие поля и рисовали нули). Формула — как у GET ниже, но по
    // сохранённым значениям снапшота (авто-остатки на прошлую дату задним числом не пересчитываем).
    // stock_in_transit / in_production / supplier_debt — статьи до 21.11.2026 (в новых снапшотах 0), в старых
    // снапшотах остаются как история прежнего метода; с 21.11 вместо них supplier_paid.
    const rows = await tenantQuery(
      `SELECT as_of_date, cash_on_hand, note,
         (cash_on_hand + mp_balance + stock_value + stock_in_transit + COALESCE(in_production, 0) + COALESCE(supplier_paid, 0) + receivables + other_assets + ff_stock)::float8 AS assets_total,
         (COALESCE(supplier_debt, 0) + payables + loans + other_liabilities)::float8 AS liabilities_total,
         (cash_on_hand + mp_balance + stock_value + stock_in_transit + COALESCE(in_production, 0) + COALESCE(supplier_paid, 0) + receivables + other_assets + ff_stock
          - COALESCE(supplier_debt, 0) - payables - loans - other_liabilities)::float8 AS net_worth
       FROM tenant.balance_snapshot ${where} ORDER BY as_of_date DESC LIMIT 50`, params
    );
    return NextResponse.json({ items: rows });
  }

  // Дата «среза»: явный ?date=, иначе сегодня (живой режим).
  // ⚠ Фильтр as_of_date <= liveDate отсекает заглушки «даты будущего» (напр.
  //   2099-12-31), которые иначе перекрывают реальные снапшоты в ORDER BY DESC.
  const liveDate = dateQ || new Date().toISOString().slice(0, 10);
  const snapRows = await tenantQuery(
    `SELECT * FROM tenant.balance_snapshot
     WHERE as_of_date <= $1
     ORDER BY as_of_date DESC LIMIT 1`,
    [liveDate]
  );
  const snap = snapRows[0] || null;

  // Авто-остатки считаем на дату среза (сегодня в живом режиме), а не на дату
  // снапшота — иначе при старом снапшоте остатки были бы устаревшими.
  // stockBreakdown / ffStockBreakdown / ordersPaidToSupplier ходят через ОДИН клиент транзакции
  // (withTenant) — только последовательно (AGENTS: «запросы последовательно»). mpBalanceBreakdown
  // берёт отдельное соединение пула (query), его запускаем заранее и ждём в конце.
  const mpBalP = mpBalanceBreakdown({ cabinetId: cabinet.cabinet_id }).catch((e) => {
    console.error("balance: mpBalanceBreakdown", e);
    return { wb: 0, ozon: 0, total: 0 };
  });
  const stk = await stockBreakdown(liveDate);
  const ff = await ffStockBreakdown(liveDate);
  // «Оплачено поставщику» (21.11.2026) заменило «Товар в пути», «В производстве» и «Долг поставщикам»:
  // в балансе только факт оплат по заказам закупки (решение владельца).
  const paid = await ordersPaidToSupplier();
  // «Долг поставщикам» — справочно: в итог пассивов и net worth не входит, в снапшот не пишется.
  const debt = await ordersSupplierDebt();
  const mpBal = await mpBalP;

  // Каталог счетов (постоянный список названий, cross-snapshot).
  const catalog = await tenantQuery(
    `SELECT id, subject, account_name, sort_order
     FROM tenant.balance_account_catalog
     WHERE archived = 0
     ORDER BY sort_order, account_name`
  );

  // available_dates — даты существующих снапшотов (дропдаун выбора даты в UI).
  // Фильтр <= сегодня отбрасывает заглушки «даты будущего» (напр. 2099-12-31).
  // ⚠ as_of_date имеет тип TEXT (миграция 009) — current_date кастуем в text.
  const dateRows = await tenantQuery(
    `SELECT as_of_date FROM tenant.balance_snapshot
     WHERE as_of_date <= current_date::text
     ORDER BY as_of_date DESC`
  );
  const available_dates = dateRows.map((r) => r.as_of_date);

  if (!snap) {
    // Снапшота ещё нет — показываем авто-остатки без ручных полей.
    const assets0 = round2(num(mpBal.total) + num(stk.total) + num(ff.total) + num(paid.total));
    return NextResponse.json({
      snapshot: null,
      accounts: [],
      catalog,
      available_dates,
      stockBreakdown: stk,
      mpBalanceBreakdown: mpBal,
      ffStockBreakdown: ff,
      supplierPaidBreakdown: paid,
      supplierDebtBreakdown: debt,
      receivables: [],
      as_of: liveDate,
      totals: { assets: assets0, liabilities: 0, equity: assets0 },
      message: "Нет сохранённых снапшотов — показаны только авто-остатки. Введите кассу/кредиты (кнопка «Срез на дату»).",
    });
  }

  // Счета на дату снапшота (id нужен фронту для rename/remove).
  const accounts = await tenantQuery(
    `SELECT id, subject, account_name, amount FROM tenant.balance_accounts
     WHERE as_of_date = $1 ORDER BY subject, account_name`,
    [snap.as_of_date]
  );

  // Склейка: ручные поля из снапшота (касса/кредиты/прочее) + авто на дату среза.
  // Если авто-расчёт пуст (нет снимков на дату) — берём значение из снапшота.
  const stkVal = num(stk.total) || num(snap.stock_value);
  const ffVal = num(ff.total) || num(snap.ff_stock);

  const assets = round2(
    num(snap.cash_on_hand) + num(mpBal.total) + stkVal +
    num(paid.total) + num(snap.receivables) + num(snap.other_assets) + ffVal
  );
  const liabilities = round2(
    num(snap.payables) + num(snap.loans) + num(snap.other_liabilities)
  );
  const equity = round2(assets - liabilities);

  return NextResponse.json({
    snapshot: snap,
    accounts,
    catalog,
    available_dates,
    stockBreakdown: stk,
    mpBalanceBreakdown: mpBal,
    ffStockBreakdown: ff,
    supplierPaidBreakdown: paid,
    supplierDebtBreakdown: debt,
    // Дебиторка «Под вопросом» — список в снапшоте (миграция 088), в активы не входит.
    receivables: Array.isArray(snap.receivables_list) ? snap.receivables_list : [],
    as_of: liveDate,
    totals: { assets, liabilities, equity },
  });
}, { requireRole: 'owner' });

export const POST = withCabinet(async (req, { cabinet }) => {
  const body = await req.json();

  // --- Каталог счетов: add / rename (без as_of_date — грабля D10: action-блоки
  //     без id/as_of_date ДО основной проверки). ---
  if (body.subject && body.account_name && !body.as_of_date) {
    // add_account: INSERT в каталог (ON CONFLICT игнор — идемпотентно).
    await tenantQuery(
      `INSERT INTO tenant.balance_account_catalog (cabinet_id, subject, account_name, sort_order)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3)
       ON CONFLICT (cabinet_id, subject, account_name) DO NOTHING`,
      [body.subject, body.account_name, Number(body.sort_order) || 0]
    );
    return NextResponse.json({ ok: true, op: "add_account" });
  }
  if (body.id && body.account_name && !body.as_of_date) {
    // rename_account: UPDATE названия в каталоге.
    await tenantQuery(
      `UPDATE tenant.balance_account_catalog SET account_name = $1 WHERE id = $2`,
      [body.account_name, body.id]
    );
    return NextResponse.json({ ok: true, op: "rename_account" });
  }

  // --- Снапшот на дату ---
  const { as_of_date, fields = {}, accounts = [], note } = body;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(as_of_date || ""))) {
    return NextResponse.json({ error: "as_of_date required (YYYY-MM-DD)" }, { status: 400 });
  }
  if (!Array.isArray(accounts)) return NextResponse.json({ error: "accounts must be array" }, { status: 400 });
  const receivablesList = (Array.isArray(body.receivables) ? body.receivables : [])
    .filter((r) => r && String(r.source || "").trim())
    .map((r) => ({
      source: String(r.source).trim(),
      amount: Number(r.amount) || 0,
      note: r.note ? String(r.note) : null,
      received: !!r.received,
    }));

  const f = fields;
  const existing = await tenantQuery(
    `SELECT id FROM tenant.balance_snapshot WHERE as_of_date = $1`, [as_of_date]
  );
  const colNames = ["cash_on_hand","mp_balance","stock_value","stock_in_transit","receivables",
    "other_assets","payables","loans","owner_equity","retained_earnings","other_liabilities","ff_stock","in_production","supplier_debt","supplier_paid"];
  const colVals = colNames.map((c) => Number(f[c]) || 0);

  if (existing.length > 0) {
    const sets = colNames.map((c, i) => `${c} = $${i + 1}`).join(", ");
    await tenantQuery(
      `UPDATE tenant.balance_snapshot SET ${sets}, note = $${colNames.length + 1},
         receivables_list = $${colNames.length + 3}::jsonb WHERE id = $${colNames.length + 2}`,
      [...colVals, note || null, existing[0].id, JSON.stringify(receivablesList)]
    );
  } else {
    const placeholders = colNames.map((_, i) => `$${i + 2}`).join(", ");
    await tenantQuery(
      `INSERT INTO tenant.balance_snapshot (cabinet_id, as_of_date, ${colNames.join(",")}, note, receivables_list)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, ${placeholders}, $${colNames.length + 2}, $${colNames.length + 3}::jsonb)`,
      [as_of_date, ...colVals, note || null, JSON.stringify(receivablesList)]
    );
  }

  // Счета на дату: пересоздать (DELETE + INSERT), как раньше.
  await tenantQuery(`DELETE FROM tenant.balance_accounts WHERE as_of_date = $1`, [as_of_date]);
  for (const a of accounts) {
    if (!a.subject || !a.account_name) continue;
    await tenantQuery(
      `INSERT INTO tenant.balance_accounts (cabinet_id, as_of_date, subject, account_name, amount)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4)`,
      [as_of_date, a.subject, a.account_name, Number(a.amount) || 0]
    );
    // Авто-синхронизация: если счёта ещё нет в каталоге — добавим (чтобы он
    // не «потерялся» из дропдауна после сохранения).
    await tenantQuery(
      `INSERT INTO tenant.balance_account_catalog (cabinet_id, subject, account_name, sort_order)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, 0)
       ON CONFLICT (cabinet_id, subject, account_name) DO NOTHING`,
      [a.subject, a.account_name]
    );
  }

  // Ответ — только подтверждение. Фронт (автосохранение, 21.11.2026) форму из ответа НЕ перезаписывает:
  // пока летел запрос, человек мог печатать дальше. Раньше тут был `catalog: []`, и фронт по нему
  // обнулял список счетов на экране — следующее сохранение стирало счета даты из БД.
  return NextResponse.json({ ok: true, as_of_date, saved_at: new Date().toISOString() });
}, { requireRole: 'owner' });

// DELETE ?id=N → soft-delete счёта из каталога (archived=1).
export const DELETE = withCabinet(async (req, { cabinet }) => {
  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  await tenantQuery(
    `UPDATE tenant.balance_account_catalog SET archived = 1 WHERE id = $1`,
    [id]
  );
  return NextResponse.json({ ok: true });
}, { requireRole: 'owner' });
