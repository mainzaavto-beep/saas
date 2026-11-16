// lib/suppliers.js — правила справочника поставщиков (16.11.2026, миграция 084). Чистые функции (без БД) —
// можно импортировать и на странице. БД — lib/suppliersData.js, маска для сотрудников — lib/supplierPrivacy.js.

const txt = (v, max) => {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max + 1) : null;
};

const LIMITS = { name: 200, alias: 60, contact_person: 200, phone: 200, wechat: 200, cargo_address: 500, note: 2000 };

export function validateSupplierInput(raw) {
  const value = {};
  for (const [k, max] of Object.entries(LIMITS)) {
    const s = txt(raw?.[k], max);
    if (s && s.length > max) return { ok: false, error: `поле «${k}» длиннее ${max} символов` };
    value[k] = s;
  }
  if (!value.name) return { ok: false, error: "укажите имя поставщика" };
  return { ok: true, value };
}

export function nextAlias(existing = []) {
  let n = 0;
  for (const a of existing) {
    const m = /^Поставщик (\d+)$/.exec(String(a || "").trim());
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `Поставщик ${n + 1}`;
}
