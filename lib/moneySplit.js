// lib/moneySplit.js — «Распределение денег» (28.12.2026): раскладка выплаты МП по конвертам. Чистые функции.
// Прибыль = выплата − товар − налоги; 20 % прибыли ПОСЛЕ налогов — на развитие, остальное — владельцу (решение
// владельца 28.12.2026). Не хватает: сначала налоги, потом товар. Спека 2026-12-28-money-split-design.md.
export const DEV_PCT = 20;
export const ENVELOPES = [
  { key: "goods", label: "Товар", col: "to_goods" },
  { key: "tax", label: "Налоги", col: "to_tax" },
  { key: "dev", label: "Развитие", col: "to_dev" },
];
const r2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100 || 0;

export function splitPayout({ amount, cogs, tax, devPct = DEV_PCT }) {
  const sum = r2(amount), needGoods = Math.max(0, r2(cogs)), needTax = Math.max(0, r2(tax));
  const profit = r2(sum - needGoods - needTax);
  const toTax = r2(Math.min(Math.max(0, sum), needTax));
  const toGoods = r2(Math.min(Math.max(0, sum - toTax), needGoods));
  const toDev = profit > 0 ? r2(profit * devPct / 100) : 0;
  return { amount: sum, cogs: needGoods, tax: needTax, profit, devPct, toGoods, toTax, toDev,
    toOwner: profit > 0 ? r2(profit - toDev) : 0, shortage: profit < 0 ? -profit : 0 };
}

export function envelopeBalances(splits, spends) {
  const out = {};
  for (const e of ENVELOPES) {
    const put = r2(splits.reduce((s, x) => s + Number(x[e.col]), 0));
    const spent = r2(spends.filter((x) => x.envelope === e.key).reduce((s, x) => s + Number(x.amount), 0));
    out[e.key] = { put, spent, left: r2(put - spent) };
  }
  return out;
}

export function isDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ""))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Сумма из формы: конечное число в пределах NUMERIC(14,2); пусто — null.
export function parseAmount(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && Math.abs(n) < 1e11 ? r2(n) : null;
}

export function validateSpend(b, today) {
  if (!ENVELOPES.some((e) => e.key === b.envelope)) return "неизвестный конверт";
  const a = parseAmount(b.amount);
  if (a === null || a <= 0) return "сумма должна быть больше 0";
  if (!isDate(b.date)) return "дата обязательна";
  if (b.date > today) return "дата траты — не позже сегодня";
  return null;
}
