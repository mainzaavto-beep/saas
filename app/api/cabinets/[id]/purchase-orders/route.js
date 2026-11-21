// /api/cabinets/[id]/purchase-orders — закупки «заказ → позиции → отправки» (27.10.2026, спека
// docs/superpowers/specs/2026-10-27-purchase-orders-design.md). Расчёт — lib/purchaseOrders.js,
// БД — lib/purchaseOrdersData.js, ДДС — только syncOrderPayments (lib/paymentCalendarData.js).
// Любая запись: заказ берётся FOR UPDATE первым, затем правка, затем syncOrderPayments + refreshOrderStatus.
// В ff_inventory / stock_moves / cost_overrides НЕ пишем.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { tenantQuery } from "@/lib/db.js";
import { validateOrderInput, validateLineInput, validatePaymentInput, validateShipmentInput,
  checkShipQty, defaultShipmentLines, PAID_LOCK_MSG, payRef, paymentAmountChanged, shipmentMoneyLockError,
  shipmentHasPaid } from "@/lib/purchaseOrders.js";
import { loadOrder, loadOrderView, listOrders, refreshOrderStatus, paidRefs } from "@/lib/purchaseOrdersData.js";
import { syncOrderPayments, archiveOrderPayments, setPurchasePaidByRef } from "@/lib/paymentCalendarData.js";
import { searchCatalog, catalogLabel, catalogPhoto } from "@/lib/catalogSearch.js";
import { stripOwnerOnly } from "@/lib/purchaseOrderFiles.js";
import { OWNER_ORDER_ACTIONS, stripSupplierSecrets } from "@/lib/supplierPrivacy.js";
import { loadPrivacy, loadSuppliers, loadSupplier, ensureSupplierId } from "@/lib/suppliersData.js";
import { balanceAccountsCatalog, debitForPayment, revertForPayment, movesForOrder } from "@/lib/balanceCash.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });
const ok = (extra = {}) => NextResponse.json({ ok: true, ...extra });
const posId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
// «Сегодня» по Москве (сервер может жить в UTC — у полуночи дата съезжала бы на вчера).
const todayMsk = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" });

export const GET = withCabinet(async (req, { cabinet }) => {
  const url = new URL(req.url);
  if (url.searchParams.get("catalog") === "1") {
    return NextResponse.json({ catalog: await searchCatalog(url.searchParams.get("q")) });
  }
  // Поставщик и текст позиций — тайна владельца (16.11.2026): остальным условное имя и модель (lib/supplierPrivacy.js).
  const ctx = await loadPrivacy(cabinet.role);
  const owner = cabinet.role === "owner";
  const id = url.searchParams.get("id");
  if (id) {
    const v = await loadOrderView(id);
    if (!v) return bad("заказ не найден", 404);
    // Контакт поставщика — только владельцу (решение владельца 30.10.2026); документы заказа — отдельный
    // owner-only роут purchase-orders/files, сюда не попадают.
    const order = stripOwnerOnly({ ...v.order, supplier: ctx.supplier(v.order.supplier) }, cabinet.role);
    // Счета «Баланса» и списания с них — только владельцу (сам «Баланс» owner-only).
    return NextResponse.json({ ...v, order, lines: v.lines.map(ctx.entry), role: cabinet.role,
      ...(owner ? { supplierOptions: await loadSuppliers(), balanceAccounts: await balanceAccountsCatalog(),
        cashMoves: await movesForOrder(v.order.id) } : {}) });
  }
  const needle = String(url.searchParams.get("supplier") || "").trim().toLowerCase();
  const masked = (xs) => xs.map((x) => ({ ...x, supplier: ctx.supplier(x.supplier) }));
  const items = masked(await listOrders({
    status: url.searchParams.get("status") || "",
    category: url.searchParams.get("category") || "",
    closed: url.searchParams.get("closed") === "1",
  })).filter((x) => !needle || String(x.supplier || "").toLowerCase().includes(needle) || String(x.order_no || "").toLowerCase().includes(needle));
  const all = masked(await listOrders({ closed: true }));
  const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  return NextResponse.json({ items, suppliers: uniq(all.map((x) => x.supplier)), categories: uniq(all.map((x) => x.category)), role: cabinet.role,
    ...(owner ? { supplierOptions: await loadSuppliers() } : {}) });
});

// Позиция: подставить имя/фото карточки, если выбран артикул и текст пуст.
async function fillFromCatalog(raw) {
  const r = { ...raw };
  if (r.platform && !String(r.label || "").trim()) r.label = (await catalogLabel(r)) || "";
  if (r.platform && !r.photo_url) r.photo_url = await catalogPhoto(r);
  return r;
}

async function afterChange(orderId) {
  await syncOrderPayments(orderId);
  await refreshOrderStatus(orderId);
}

// Живая модель справочника (supplier_articles, миграция 082) — для article_id позиции.
async function modelAlive(id) {
  const r = await tenantQuery(`SELECT 1 FROM tenant.supplier_articles WHERE id = $1 AND deleted_at IS NULL`, [id]);
  return r.length > 0;
}

export const POST = withCabinet(async (req, { session, cabinet }) => {
  const b = await req.json();
  const action = b?.action;
  // Заказы и состав позиций ведут владельцы (16.11.2026). Не-владелец не пишет поставщика, контакт, текст/модель/
  // цену позиции: он видит их замаскированными, и сохранение формы не должно затирать настоящие значения.
  if (cabinet.role !== "owner" && OWNER_ORDER_ACTIONS.includes(action)) return bad("заказы и позиции ведут владельцы", 403);
  stripSupplierSecrets(b, cabinet.role);
  // Владелец выбирает поставщика из справочника (supplier_id) или пишет имя — оно заводится в справочник.
  if (cabinet.role === "owner" && b && (b.supplier_id != null || b.supplier !== undefined)) {
    if (b.supplier_id != null && b.supplier_id !== "") {
      const sup = await loadSupplier(b.supplier_id);
      if (!sup) return bad("поставщик не найден в справочнике");
      b.supplier = sup.name;
    }
    b.supplier_id = await ensureSupplierId(b.supplier);
  }

  // Действие без order_id — до проверки order_id (грабля D10).
  if (action === "create") {
    const v = validateOrderInput(b);
    if (!v.ok) return bad(v.error);
    const o = v.value;
    // «Закрыт» выставляет только refreshOrderStatus — и при создании тоже.
    if (o.status === "closed") return bad("статус «Закрыт» ставится автоматически, когда всё принято");
    const r = await tenantQuery(
      `INSERT INTO tenant.purchase_orders (cabinet_id, order_no, supplier, supplier_contact, source_country, category,
         note, order_dt, rate_cny, status, created_by, supplier_id)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [o.order_no, o.supplier, o.supplier_contact, o.source_country, o.category, o.note, o.order_dt, o.rate_cny, o.status, session?.user_id ?? null,
        b.supplier_id ?? null]);
    return ok({ id: Number(r[0].id) });
  }

  const orderId = posId(b?.order_id);
  if (!orderId) return bad("order_id required");
  const bundle = await loadOrder(orderId, { lock: true });
  if (!bundle) return bad("заказ не найден", 404);
  const { order, lines, shipments, shipmentLines } = bundle;
  // Оплаченные строки ДДС заказа — читаем под блокировкой заказа (Ruling 9).
  const paid = await paidRefs(orderId);
  // Тексты ошибок про отправки называют позицию — не-владельцу её замаскированным именем.
  const msgLines = cabinet.role === "owner" ? lines : lines.map((await loadPrivacy(cabinet.role)).entry);

  if (action === "update") {
    const v = validateOrderInput({ ...order, ...b });
    if (!v.ok) return bad(v.error);
    const o = v.value;
    // Статус «Закрыт» выставляет только refreshOrderStatus (и ставит archived_at) — руками нельзя.
    if (o.status === "closed" && order.status !== "closed") {
      return bad("статус «Закрыт» ставится автоматически, когда всё принято");
    }
    await tenantQuery(
      `UPDATE tenant.purchase_orders SET order_no = $2, supplier = $3, supplier_contact = $4, source_country = $5,
         category = $6, note = $7, order_dt = $8, rate_cny = $9, status = $10,
         supplier_id = COALESCE($11, supplier_id), updated_at = now() WHERE id = $1`,
      [orderId, o.order_no, o.supplier, o.supplier_contact, o.source_country, o.category, o.note, o.order_dt, o.rate_cny, o.status,
        b.supplier_id ?? null]);
    await afterChange(orderId);
    return ok();
  }

  if (action === "delete") {
    if (shipments.some((s) => s.status === "accepted")) return bad("у заказа есть принятые отправки — удалить нельзя");
    if (paid.size > 0) return bad(PAID_LOCK_MSG);
    await tenantQuery(`UPDATE tenant.purchase_orders SET deleted_at = now(), updated_at = now() WHERE id = $1`, [orderId]);
    await tenantQuery(`UPDATE tenant.purchase_order_payments SET deleted_at = now() WHERE order_id = $1 AND deleted_at IS NULL`, [orderId]);
    await tenantQuery(`UPDATE tenant.purchase_shipments SET deleted_at = now() WHERE order_id = $1 AND deleted_at IS NULL`, [orderId]);
    await tenantQuery(`UPDATE tenant.purchase_order_lines SET deleted_at = now() WHERE order_id = $1 AND deleted_at IS NULL`, [orderId]);
    await archiveOrderPayments(orderId);
    return ok();
  }

  // ---- позиции ----
  const findLine = (id) => lines.find((l) => Number(l.id) === Number(id));
  const shippedOf = (lineId) => shipmentLines.filter((x) => Number(x.line_id) === Number(lineId))
    .reduce((s, x) => s + Number(x.qty_shipped), 0);

  if (action === "line_add" || action === "line_copy") {
    let raw = b;
    if (action === "line_copy") {
      const src = findLine(b.id);
      if (!src) return bad("позиция не найдена", 404);
      raw = { ...src, variant: b.variant ?? null, qty: b.qty ?? src.qty, photo_url: null };
    }
    const v = validateLineInput(await fillFromCatalog(raw));
    if (!v.ok) return bad(v.error);
    const l = v.value;
    if (l.article_id && !(await modelAlive(l.article_id))) {
      if (action === "line_add") return bad("модель не найдена в справочнике");
      l.article_id = null; // копия позиции с удалённой моделью
    }
    const r = await tenantQuery(
      `INSERT INTO tenant.purchase_order_lines (cabinet_id, order_id, platform, nm_id, product_id, label, variant, qty,
         price_cny, weight_kg, photo_url, note, prod_dt, delivery_dt, stage, article_id)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
      [orderId, l.platform, l.nm_id, l.product_id, l.label, l.variant, l.qty, l.price_cny, l.weight_kg, l.photo_url, l.note,
        l.prod_dt, l.delivery_dt, l.stage, l.article_id]);
    await afterChange(orderId);
    return ok({ id: Number(r[0].id) });
  }

  if (action === "line_update") {
    const cur = findLine(b.id);
    if (!cur) return bad("позиция не найдена", 404);
    // Фото хранится в l.photo_url (LINE_COLS отдаёт его рядом с вычисленным "photo"). Частичная
    // правка не должна стирать сохранённое фото — сбрасываем его в null, только если артикул
    // реально сменился (тогда подставится фото карточки через fillFromCatalog); b.photo_url,
    // если пришёл явно, имеет приоритет (ручная замена фото).
    const normId = (v) => (v == null || v === "" ? null : String(Number(v)));
    const articleChanged = (b.platform !== undefined && (b.platform || null) !== (cur.platform || null))
      || (b.nm_id !== undefined && normId(b.nm_id) !== normId(cur.nm_id))
      || (b.product_id !== undefined && normId(b.product_id) !== normId(cur.product_id));
    const merged = { ...cur, photo_url: articleChanged ? null : cur.photo_url, ...b };
    if (b.platform !== undefined && b.label === undefined) merged.label = ""; // сменили артикул — имя из каталога
    const v = validateLineInput(await fillFromCatalog(merged));
    if (!v.ok) return bad(v.error);
    const l = v.value;
    if (l.qty < shippedOf(cur.id)) return bad(`уже отправлено ${shippedOf(cur.id)} шт — меньше нельзя`);
    // Модель проверяем, только если её выбрали в этом запросе: старая мёртвая ссылка не мешает править позицию.
    if (b.article_id !== undefined && l.article_id && !(await modelAlive(l.article_id))) return bad("модель не найдена в справочнике");
    await tenantQuery(
      `UPDATE tenant.purchase_order_lines SET platform = $2, nm_id = $3, product_id = $4, label = $5, variant = $6,
         qty = $7, price_cny = $8, weight_kg = $9, photo_url = $10, note = $11, prod_dt = $12, delivery_dt = $13,
         stage = $14, article_id = $15, updated_at = now() WHERE id = $1`,
      [cur.id, l.platform, l.nm_id, l.product_id, l.label, l.variant, l.qty, l.price_cny, l.weight_kg, l.photo_url, l.note,
        l.prod_dt, l.delivery_dt, l.stage, l.article_id]);
    await afterChange(orderId);
    return ok();
  }

  if (action === "line_delete") {
    const cur = findLine(b.id);
    if (!cur) return bad("позиция не найдена", 404);
    if (shippedOf(cur.id) > 0) return bad("позиция уже в отправке — сначала уберите её из отправок");
    await tenantQuery(`UPDATE tenant.purchase_order_lines SET deleted_at = now(), updated_at = now() WHERE id = $1`, [cur.id]);
    await afterChange(orderId);
    return ok();
  }

  // Одна дата сразу всем позициям заказа (миграция 078): пришло поле — ставим его всем живым строкам
  // (пустое значение = вернуть расчёт по умолчанию); поле не пришло — не трогаем. Денег не касается.
  if (action === "lines_dates") {
    const sets = [], args = [orderId];
    for (const k of ["prod_dt", "delivery_dt"]) {
      if (b[k] === undefined) continue;
      const v = b[k] == null || b[k] === "" ? null : String(b[k]).slice(0, 10);
      if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return bad("дата — ГГГГ-ММ-ДД или пусто");
      args.push(v);
      sets.push(`${k} = $${args.length}::date`);
    }
    if (!sets.length) return bad("укажите срок производства или дату доставки");
    await tenantQuery(
      `UPDATE tenant.purchase_order_lines SET ${sets.join(", ")}, updated_at = now()
        WHERE order_id = $1 AND deleted_at IS NULL`, args);
    return ok({ lines: lines.length });
  }

  // ---- оплаты ----
  if (action === "pay_add" || action === "pay_update") {
    const cur = action === "pay_update" ? bundle.payments.find((p) => Number(p.id) === Number(b.id)) : null;
    if (action === "pay_update" && !cur) return bad("оплата не найдена", 404);
    const v = validatePaymentInput({ ...(cur || {}), ...b });
    if (!v.ok) return bad(v.error);
    const p = v.value;
    // Оплаченная строка ДДС: можно менять только дату и примечание.
    if (cur && paid.has(payRef(orderId, cur.id)) && paymentAmountChanged(cur, p)) return bad(PAID_LOCK_MSG);
    let id = cur?.id;
    if (cur) {
      await tenantQuery(
        `UPDATE tenant.purchase_order_payments SET kind = $2, currency = $3, amount = $4, rate = $5, plan_date = $6,
           note = $7, updated_at = now() WHERE id = $1`, [cur.id, p.kind, p.currency, p.amount, p.rate, p.plan_date, p.note]);
    } else {
      const r = await tenantQuery(
        `INSERT INTO tenant.purchase_order_payments (cabinet_id, order_id, kind, currency, amount, rate, plan_date, note)
         VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [orderId, p.kind, p.currency, p.amount, p.rate, p.plan_date, p.note]);
      id = r[0].id;
    }
    await afterChange(orderId);
    return ok({ id: Number(id) });
  }

  if (action === "pay_delete") {
    const cur = bundle.payments.find((p) => Number(p.id) === Number(b.id));
    if (!cur) return bad("оплата не найдена", 404);
    if (paid.has(payRef(orderId, cur.id))) return bad(PAID_LOCK_MSG);
    await tenantQuery(`UPDATE tenant.purchase_order_payments SET deleted_at = now(), updated_at = now() WHERE id = $1`, [cur.id]);
    await afterChange(orderId); // плановая строка ДДС → архив, оплаченная — остаётся (правило syncRefs)
    return ok();
  }

  // ---- отметка «оплачено» прямо из заказа (21.11.2026, владелец) ----
  // Та же строка платёжного календаря и те же markPaid/unmarkPaid, что у кнопки в календаре
  // (setPurchasePaidByRef в lib/paymentCalendarData.js). ref — только своего заказа: оплата
  // (order:<id>:pay:<pid>) либо логистика отправки (order:<id>:ship:<sid>:cargo|ff).
  if (action === "dds_paid") {
    const ref = String(b.ref || "");
    const m = ref.match(/^order:(\d+):(pay:(\d+)|ship:(\d+):(cargo|ff))$/);
    if (!m || Number(m[1]) !== Number(orderId)) return bad("платёж не из этого заказа");
    if (m[3] && !bundle.payments.some((p) => Number(p.id) === Number(m[3]))) return bad("оплата не найдена", 404);
    if (m[4] && !shipments.some((x) => Number(x.id) === Number(m[4]))) return bad("отправка не найдена", 404);
    // Счёт «Баланса», с которого ушли деньги (21.11.2026): только владелец выбирает; списание — в снапшот
    // на сегодня (lib/balanceCash.js). Снятие отметки возвращает списанное кем угодно — иначе деньги потерялись бы.
    const acc = cabinet.role === "owner" && b.account && b.account.subject && b.account.account_name ? b.account : null;
    // Счёт проверяем ДО отметки: ответ с ошибкой withCabinet всё равно коммитит, и «оплачено» осталось бы без списания.
    if (acc && !(await balanceAccountsCatalog()).some((x) => x.subject === acc.subject && x.account_name === acc.account_name)) {
      return bad(`счёт «${acc.account_name}» не найден в балансе`);
    }
    try {
      const done = await setPurchasePaidByRef(ref, !!b.paid);
      if (!done) return bad("в календаре нет этого платежа (сумма не заполнена?)", 404);
      let cash = null;
      if (b.paid && done.changed && acc) {
        cash = await debitForPayment({ ref, subject: acc.subject, accountName: acc.account_name, amount: done.amount,
          date: todayMsk(), userId: session?.user_id });
      } else if (!b.paid && done.changed) {
        cash = await revertForPayment({ ref, date: todayMsk() });
      }
      return ok({ cash });
    } catch (e) {
      if (e?.status) return bad(e.message, e.status);
      throw e;
    }
  }

  // ---- отправки ----
  const findShip = (id) => shipments.find((s) => Number(s.id) === Number(id));

  if (action === "ship_add") {
    const v = validateShipmentInput(b);
    if (!v.ok) return bad(v.error);
    const s = v.value;
    const newLines = s.lines ?? defaultShipmentLines(lines, shipmentLines);
    if (!newLines.length) return bad("всё уже отправлено — нечего добавить в отправку");
    const err = checkShipQty(msgLines, shipmentLines, newLines, null);
    if (err) return bad(err);
    const r = await tenantQuery(
      `INSERT INTO tenant.purchase_shipments (cabinet_id, order_id, shipment_no, carrier, ship_dt, eta, arrived_dt,
         cargo_rub, ff_rub, note)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [orderId, s.shipment_no, s.carrier, s.ship_dt, s.eta, s.arrived_dt, s.cargo_rub, s.ff_rub, s.note]);
    const sid = Number(r[0].id);
    for (const x of newLines) {
      await tenantQuery(
        `INSERT INTO tenant.purchase_shipment_lines (cabinet_id, shipment_id, line_id, qty_shipped)
         VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3)`, [sid, x.line_id, x.qty_shipped]);
    }
    await afterChange(orderId);
    return ok({ id: sid });
  }

  if (action === "ship_update") {
    const cur = findShip(b.id);
    if (!cur) return bad("отправка не найдена", 404);
    const v = validateShipmentInput({ ...cur, ...b });
    if (!v.ok) return bad(v.error);
    const s = v.value;
    const lockErr = shipmentMoneyLockError(paid, orderId, cur, s);
    if (lockErr) return bad(lockErr);
    if (s.lines !== undefined) {
      if (cur.status === "accepted") return bad("отправка принята — состав менять нельзя (деньги — можно)");
      // Прибывшая отправка уже на приёмке в «Доставлено на склад» — состав там фиксируется по строкам.
      if (cur.status !== "transit") return bad("отправка уже прибыла — состав меняется до прибытия (верните «в пути»)");
      if (!s.lines.length) return bad("в отправке должна быть хотя бы одна позиция");
      const err = checkShipQty(msgLines, shipmentLines, s.lines, cur.id);
      if (err) return bad(err);
      await tenantQuery(`DELETE FROM tenant.purchase_shipment_lines WHERE shipment_id = $1`, [cur.id]);
      for (const x of s.lines) {
        await tenantQuery(
          `INSERT INTO tenant.purchase_shipment_lines (cabinet_id, shipment_id, line_id, qty_shipped)
           VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3)`, [cur.id, x.line_id, x.qty_shipped]);
      }
    }
    await tenantQuery(
      `UPDATE tenant.purchase_shipments SET shipment_no = $2, carrier = $3, ship_dt = $4, eta = $5, arrived_dt = $6,
         cargo_rub = $7, ff_rub = $8, note = $9, updated_at = now() WHERE id = $1`,
      [cur.id, s.shipment_no, s.carrier, s.ship_dt, s.eta, s.arrived_dt, s.cargo_rub, s.ff_rub, s.note]);
    await afterChange(orderId);
    return ok();
  }

  if (action === "ship_delete") {
    const cur = findShip(b.id);
    if (!cur) return bad("отправка не найдена", 404);
    if (cur.status === "accepted") return bad("отправка уже принята — удалить нельзя");
    if (shipmentHasPaid(paid, orderId, cur.id)) return bad(PAID_LOCK_MSG);
    await tenantQuery(`DELETE FROM tenant.purchase_shipment_lines WHERE shipment_id = $1`, [cur.id]);
    await tenantQuery(`UPDATE tenant.purchase_shipments SET deleted_at = now(), updated_at = now() WHERE id = $1`, [cur.id]);
    await afterChange(orderId);
    return ok();
  }

  if (action === "ship_arrived" || action === "ship_unarrived") {
    const cur = findShip(b.id);
    if (!cur) return bad("отправка не найдена", 404);
    if (action === "ship_arrived") {
      if (cur.status !== "transit") return bad("отправка уже прибыла");
      const d = String(b.arrived_dt || cur.arrived_dt || todayMsk()).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return bad("дата прибытия — ГГГГ-ММ-ДД");
      await tenantQuery(`UPDATE tenant.purchase_shipments SET status = 'arrived', arrived_dt = $2, updated_at = now() WHERE id = $1`, [cur.id, d]);
    } else {
      if (cur.status !== "arrived") return bad("вернуть «в пути» можно только прибывшую, ещё не принятую отправку");
      // Сбрасываем arrived_dt — иначе цепочка дат ДДС (arrived_dt → eta → ship_dt) хранит
      // устаревшую дату прибытия у отправки, которая снова «в пути».
      await tenantQuery(`UPDATE tenant.purchase_shipments SET status = 'transit', arrived_dt = NULL, updated_at = now() WHERE id = $1`, [cur.id]);
    }
    await afterChange(orderId);
    return ok();
  }

  return bad("неизвестное действие");
}, { requireRole: "manager" });
