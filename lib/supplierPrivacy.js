// lib/supplierPrivacy.js — маска поставщика и кода фабрики для всех, кроме владельца (16.11.2026, спека
// docs/superpowers/specs/2026-11-16-suppliers-directory-design.md). Тайна: настоящее имя поставщика, контакты, названия
// товара у фабрики (supplier_article_aliases.code), текст позиции заказа / партии плана и всё выведенное из них
// (ключи l:<текст>, подписи, фильтры). Роуты считают по настоящим данным и пропускают ОТВЕТ через ctx (только сервер:
// node:crypto). Чистый модуль, БД не трогает; собрать ctx из БД — loadPrivacy в lib/suppliersData.js.
import { createHmac } from "node:crypto";
import { articleMatcher, normLabel } from "./purchaseItems.js";

export const NO_MODEL = "Товар без модели";
export const NO_CARD = "Поставщик без карточки";

export const isOwner = (role) => role === "owner";

// Поля тела запроса, которые не-владелец не пишет (заказы ведут владельцы — решение владельца 16.11.2026).
const SECRET_FIELDS = ["supplier", "supplier_id", "supplier_contact", "label", "article_id", "platform", "nm_id", "product_id", "price_cny"];
export function stripSupplierSecrets(body, role) {
  if (isOwner(role) || !body || typeof body !== "object") return body;
  for (const k of SECRET_FIELDS) delete body[k];
  return body;
}

// Код/название модели, которые вводит сотрудник: совпадение с кодом, названием или названием у фабрики ДРУГОЙ модели —
// отказ без подробностей. Иначе сотрудник проверял бы догадки о кодах фабрики по тексту ошибки и перенаправлял бы
// чужие позиции на свою модель (сопоставление идёт код → название → название у фабрики).
export function staffConflict(directory = [], { code, name } = {}, exceptId = null) {
  const taken = new Set();
  for (const a of directory) {
    if (exceptId != null && Number(a.id) === Number(exceptId)) continue;
    for (const t of [a.code, a.name, ...(a.aliases || []).map((x) => x.code)]) if (normLabel(t)) taken.add(normLabel(t));
  }
  return [code, name].some((t) => normLabel(t) && taken.has(normLabel(t))) ? "код или название уже занято" : null;
}

const modelText = (a) => (a.name ? `${a.code} · ${a.name}` : a.code);

export function makePrivacy({ role, suppliers = [], directory = [], secret = "" } = {}) {
  const owner = isOwner(role);
  const aliasByName = new Map(suppliers.map((s) => [normLabel(s.name), s.alias]));
  const byId = new Map(directory.map((a) => [Number(a.id), a]));
  const match = articleMatcher(directory);
  const hkey = (t) => `h:${createHmac("sha256", String(secret)).update(String(t)).digest("hex").slice(0, 16)}`;

  const supplier = (text) => {
    if (owner) return text;
    const t = normLabel(text);
    if (!t) return null;
    return aliasByName.get(t) || NO_CARD;
  };
  const label = (text, { article_id, platform, nm_id, product_id } = {}) => {
    if (owner) return text;
    const a = match({ article_id, label: text, platform, nm_id, product_id });
    return a ? modelText(a) : NO_MODEL;
  };
  const key = (k) => (owner || typeof k !== "string" || !k.startsWith("l:") ? k : hkey(k.slice(2)));
  const unkey = (k, known = []) => {
    if (typeof k !== "string") return null;
    if (!k.startsWith("h:")) return owner || !k.startsWith("l:") ? k : null;
    return known.find((x) => x.startsWith("l:") && hkey(x.slice(2)) === k) || null;
  };
  const keys = (map) => (owner || !map ? map : Object.fromEntries(Object.entries(map).map(([k, v]) => [key(k), v])));

  const entry = (obj) => {
    if (owner || !obj || typeof obj !== "object") return obj;
    const out = { ...obj };
    const gk = typeof obj.groupKey === "string" ? obj.groupKey : null;
    const am = gk && /^a:(\d+)$/.exec(gk);
    const model = am ? byId.get(Number(am[1])) : (obj.supplierArticle?.id ? byId.get(Number(obj.supplierArticle.id)) : null);
    if ("supplier" in out) out.supplier = supplier(obj.supplier);
    if (Array.isArray(obj.suppliers)) out.suppliers = [...new Set(obj.suppliers.map(supplier).filter(Boolean))];
    if ("label" in out) {
      out.label = model ? modelText(model)
        : label(obj.label, { article_id: obj.article_id, platform: obj.platform, nm_id: obj.nm_id, product_id: obj.product_id });
    }
    if (gk) {
      out.groupKey = key(gk);
      if (gk.startsWith("l:") && "groupLabel" in out) out.groupLabel = out.label ?? label(obj.groupLabel);
    }
    if (obj.supplierArticle) { const { aliases, ...sa } = obj.supplierArticle; void aliases; out.supplierArticle = sa; }
    return out;
  };

  return { owner, supplier, label, key, unkey, keys, entry };
}

// Действия роута purchase-orders, доступные только владельцу: заказы и состав позиций ведут владельцы.
export const OWNER_ORDER_ACTIONS = ["create", "delete", "line_add", "line_copy", "line_delete"];
