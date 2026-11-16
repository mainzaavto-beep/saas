// lib/salesPlanNav.js — левое меню раздела «План продаж» (решение владельца 16.11.2026):
// «Новый план» (форма создания) → месячные планы, которые созданы (есть строки в sales_plan),
// по порядку → 6 кварталов (1,5 года) с текущего вперёд. Чистые функции, без React и БД:
// месяцы подаёт layout.js (запрос под фильтром справочника), подсветку считает resolveNav.
// Адреса: /fin-plan — новый план, /fin-plan/2026-11 — месяц, /fin-plan/2026-Q4 — квартал.

export const QUARTERS_AHEAD = 6;

const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август",
  "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];

export const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ""));
export const isQuarter = (s) => /^\d{4}-Q[1-4]$/.test(String(s || ""));

export function monthLabel(ym) {
  const [y, m] = ym.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

export function quarterLabel(yq) {
  const [y, q] = yq.split("-Q").map(Number);
  return `${q} квартал ${y}`;
}

export function quarterMonths(yq) {
  const [y, q] = yq.split("-Q").map(Number);
  return [1, 2, 3].map((i) => `${y}-${String((q - 1) * 3 + i).padStart(2, "0")}`);
}

// today — 'YYYY-MM-DD' (МСК); n кварталов начиная с текущего.
export function quartersAhead(today, n = QUARTERS_AHEAD) {
  let y = Number(today.slice(0, 4));
  let q = Math.ceil(Number(today.slice(5, 7)) / 3);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(`${y}-Q${q}`);
    q += 1;
    if (q > 4) { q = 1; y += 1; }
  }
  return out;
}

export function salesPlanItems(months, today) {
  const ms = [...new Set((months || []).filter(isMonth))].sort();
  return [
    { key: "new", label: "Новый план", icon: "＋", href: "/fin-plan", exact: true },
    ...ms.map((m) => ({ key: `m-${m}`, label: monthLabel(m), icon: "🗓", href: `/fin-plan/${m}` })),
    ...quartersAhead(today).map((q) => ({ key: `q-${q}`, label: quarterLabel(q), icon: "📊", href: `/fin-plan/${q}` })),
  ];
}

export function parsePlanSlug(slug) {
  if (isMonth(slug)) return { kind: "month", period: slug };
  if (isQuarter(slug)) return { kind: "quarter", period: slug, months: quarterMonths(slug) };
  return null;
}
