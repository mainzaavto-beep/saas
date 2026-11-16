// lib/suppliersData.js — БД справочника поставщиков (16.11.2026, миграция 084). Всё внутри withTenant (одна транзакция
// роута), запросы последовательно. Тексты supplier в purchase_orders / supplier_article_aliases / production_plan_items /
// purchases держатся равными suppliers.name (по supplier_id): переименование и объединение переписывают их, а ДДС
// заказов пересинхронизируется (контрагент — условное имя). Маска для сотрудников — lib/supplierPrivacy.js.
import { tenantQuery } from "./db.js";
import { nextAlias } from "./suppliers.js";
import { makePrivacy } from "./supplierPrivacy.js";
import { loadDirectory } from "./purchaseItemsData.js";
import { loadAllBundles } from "./purchaseOrdersData.js";
import { syncOrderPayments } from "./paymentCalendarData.js";
import { articleMatcher, normLabel } from "./purchaseItems.js";

const COLS = `id, name, alias, contact_person, phone, wechat, cargo_address, note`;
const TEXT_TABLES = ["purchase_orders", "supplier_article_aliases", "production_plan_items", "purchases"];
const rowOf = (r) => ({ ...r, id: Number(r.id) });

export async function loadSuppliers() {
  return (await tenantQuery(`SELECT ${COLS} FROM tenant.suppliers WHERE deleted_at IS NULL ORDER BY lower(alias), id`)).map(rowOf);
}

export async function loadSupplier(id, { lock = false } = {}) {
  const r = (await tenantQuery(`SELECT ${COLS} FROM tenant.suppliers WHERE id = $1 AND deleted_at IS NULL${lock ? " FOR UPDATE" : ""}`, [Number(id)]))[0];
  return r ? rowOf(r) : null;
}

// Маска ответа для роли (владельцу — пропускает всё как есть). Секрет HMAC — серверный секрет сессий.
export async function loadPrivacy(role, { directory } = {}) {
  if (role === "owner") return makePrivacy({ role });
  return makePrivacy({ role, suppliers: await loadSuppliers(), directory: directory || await loadDirectory(),
    secret: process.env.SAAS_SESSION_SECRET || "saas-supplier-mask" });
}

// Имя → id поставщика (без учёта регистра/пробелов); нет — заводится с очередным условным именем. Пусто → null.
export async function ensureSupplierId(name) {
  const t = String(name ?? "").trim();
  if (!t) return null;
  const hit = (await tenantQuery(
    `SELECT id FROM tenant.suppliers WHERE deleted_at IS NULL AND lower(btrim(name)) = lower($1)`, [t]))[0];
  if (hit) return Number(hit.id);
  const aliases = (await tenantQuery(`SELECT alias FROM tenant.suppliers WHERE deleted_at IS NULL`)).map((r) => r.alias);
  return createSupplier({ name: t, alias: nextAlias(aliases) });
}

export async function createSupplier(v) {
  let alias = v.alias;
  if (!alias) alias = nextAlias((await tenantQuery(`SELECT alias FROM tenant.suppliers WHERE deleted_at IS NULL`)).map((r) => r.alias));
  const r = await tenantQuery(
    `INSERT INTO tenant.suppliers (cabinet_id, name, alias, contact_person, phone, wechat, cargo_address, note)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [v.name, alias, v.contact_person ?? null, v.phone ?? null, v.wechat ?? null, v.cargo_address ?? null, v.note ?? null]);
  return Number(r[0].id);
}

async function resyncOrders(supplierId) {
  const orders = await tenantQuery(`SELECT id FROM tenant.purchase_orders WHERE supplier_id = $1 AND deleted_at IS NULL`, [supplierId]);
  for (const o of orders) await syncOrderPayments(Number(o.id));
}

// Конфликт имени/условного имени с другим живым поставщиком → текст ошибки, иначе null.
export async function supplierConflict({ name, alias }, exceptId = 0) {
  const r = await tenantQuery(
    `SELECT name, alias FROM tenant.suppliers WHERE deleted_at IS NULL AND id <> $3
       AND (lower(btrim(name)) = lower(btrim($1)) OR lower(btrim(alias)) = lower(btrim($2)))`,
    [name || "", alias || "", Number(exceptId) || 0]);
  if (!r.length) return null;
  return normLabel(r[0].name) === normLabel(name) ? `поставщик «${r[0].name}» уже есть` : `условное имя «${r[0].alias}» уже занято`;
}

export async function updateSupplier(id, v, cur) {
  const alias = v.alias || cur.alias;
  await tenantQuery(
    `UPDATE tenant.suppliers SET name = $2, alias = $3, contact_person = $4, phone = $5, wechat = $6, cargo_address = $7,
       note = $8, updated_at = now() WHERE id = $1`,
    [id, v.name, alias, v.contact_person, v.phone, v.wechat, v.cargo_address, v.note]);
  if (v.name !== cur.name) {
    for (const t of TEXT_TABLES) await tenantQuery(`UPDATE tenant.${t} SET supplier = $2 WHERE supplier_id = $1`, [id, v.name]);
  }
  if (v.name !== cur.name || alias !== cur.alias) await resyncOrders(id);
}

export async function liveOrdersOf(id) {
  return Number((await tenantQuery(
    `SELECT count(*)::int AS n FROM tenant.purchase_orders WHERE supplier_id = $1 AND deleted_at IS NULL`, [id]))[0].n);
}

export async function deleteSupplier(id) {
  await tenantQuery(`UPDATE tenant.suppliers SET deleted_at = now(), updated_at = now() WHERE id = $1`, [id]);
}

// Всё поставщика from → to (тексты тоже), from удаляется мягко, ДДС заказов — на условное имя to.
export async function mergeSuppliers(fromId, to) {
  for (const t of TEXT_TABLES) {
    await tenantQuery(`UPDATE tenant.${t} SET supplier_id = $2, supplier = $3 WHERE supplier_id = $1`, [fromId, to.id, to.name]);
  }
  await deleteSupplier(fromId);
  await resyncOrders(to.id);
}

// Список для страницы: + число живых заказов и дата последнего.
export async function listSuppliers() {
  const stats = await tenantQuery(
    `SELECT supplier_id, count(*)::int AS orders, max(COALESCE(order_dt, created_at::date))::text AS last_dt
       FROM tenant.purchase_orders WHERE deleted_at IS NULL AND supplier_id IS NOT NULL GROUP BY supplier_id`);
  const by = new Map(stats.map((s) => [Number(s.supplier_id), s]));
  return (await loadSuppliers()).map((s) => ({ ...s, orders: by.get(s.id)?.orders || 0, lastOrderDt: by.get(s.id)?.last_dt || null }));
}

// «Что делает для нас»: модели справочника с названием у этого поставщика + позиции его заказов по товару.
export async function supplierProducts(id) {
  const directory = await loadDirectory();
  const aliasRows = await tenantQuery(`SELECT article_id, code FROM tenant.supplier_article_aliases WHERE supplier_id = $1`, [id]);
  const codesBy = new Map();
  for (const a of aliasRows) {
    const k = Number(a.article_id);
    if (!codesBy.has(k)) codesBy.set(k, []);
    codesBy.get(k).push(a.code);
  }
  const models = directory.filter((a) => codesBy.has(a.id))
    .map((a) => ({ id: a.id, code: a.code, name: a.name, photo: a.photo, aliasCodes: codesBy.get(a.id) }));
  const match = articleMatcher(directory);
  const groups = new Map(), orders = [];
  for (const { order, lines, calc } of await loadAllBundles()) {
    if (Number(order.supplier_id) !== Number(id)) continue;
    orders.push({ id: Number(order.id), order_no: order.order_no, order_dt: order.order_dt || order.created_at?.slice(0, 10),
      status: order.status, qty: calc.qty, totalRub: calc.totalRub });
    for (const l of lines) {
      const art = match(l);
      const label = String(l.label || "").trim() || "Без названия";
      const k = art ? `a:${art.id}` : `l:${normLabel(label)}`;
      const g = groups.get(k) || { key: k, label, model: art ? { id: art.id, code: art.code, name: art.name } : null,
        variants: [], qty: 0, lastOrderDt: null, orderIds: [] };
      if (l.variant && !g.variants.includes(l.variant)) g.variants.push(l.variant);
      g.qty += Number(l.qty) || 0;
      const d = order.order_dt || order.created_at?.slice(0, 10) || null;
      if (d && (!g.lastOrderDt || d > g.lastOrderDt)) g.lastOrderDt = d;
      if (!g.orderIds.includes(Number(order.id))) g.orderIds.push(Number(order.id));
      groups.set(k, g);
    }
  }
  const lines = [...groups.values()].sort((a, b) => String(b.lastOrderDt || "").localeCompare(String(a.lastOrderDt || "")));
  return { models, lines, orders, unmatched: lines.filter((g) => !g.model).length };
}
