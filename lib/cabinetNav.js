// lib/cabinetNav.js — навигация кабинета: раздел (сверху) → пункт (слева) → вкладки (над страницей).
// Чистые данные и функции, без React и БД — общие для layout.js (сервер, фильтр по роли) и
// CabinetNav.jsx (клиент, подсветка по пути). Спека docs/superpowers/specs/2026-10-18-nav-sections-design.md.
// href — путь внутри кабинета (без /cabinets/<id>); "" — Главная.
// roles — видимость пункта (нет поля — видят все); только витрина, доступ режет сервер (requireRole).

export const NAV = [
  {
    key: "analytics", label: "Аналитика", icon: "📊",
    items: [
      { key: "home", label: "Главная", icon: "🏠", href: "" },
      { key: "kpi", label: "Дашборд показателей", icon: "📈", href: "/kpi" },
      { key: "rnp", label: "РНП (пульс)", icon: "💓", href: "/rnp" },
      { key: "summary", label: "Сводка по товарам", icon: "📦", href: "/summary" },
      {
        key: "orders", label: "Заказы", icon: "🧾",
        tabs: [
          { label: "Заказы", href: "/orders" },
          { label: "Матрица заказов", href: "/order-matrix" },
          { label: "Заказы по времени", href: "/timing" },
          { label: "География", href: "/geo" },
          { label: "Доставка WB", href: "/wb-delivery" },
        ],
      },
      { key: "search", label: "Поиск и запросы", icon: "🔎", href: "/search" },
      { key: "abc", label: "ABC анализ", icon: "🔤", href: "/abc" },
      { key: "reviews", label: "Отзывы", icon: "⭐", href: "/reviews" },
    ],
  },
  {
    key: "goods", label: "Товары", icon: "🏷️",
    items: [
      { key: "stocks", label: "Склады и индексы", icon: "🏬", href: "/stocks" },
      {
        key: "stock", label: "Остатки", icon: "📚",
        tabs: [
          { label: "Остатки на МП", href: "/mp-stock" },
          { label: "Остатки склад/ФФ", href: "/inventory" },
          { label: "Отгрузки", href: "/shipments" },
          { label: "Перемещение", href: "/move" },
        ],
      },
      { key: "buyout", label: "Процент выкупа", icon: "🔁", href: "/buyout" },
      { key: "items", label: "Себестоимость", icon: "🧮", href: "/items" },
    ],
  },
  {
    // План продаж — отдельный раздел верхнего уровня (решение владельца 16.11.2026: ключевой экран).
    // Слева: «Новый план» → созданные месяцы → 6 кварталов; месяцы и кварталы подставляет layout.js
    // (withSalesPlanItems + lib/salesPlanNav.js), здесь — только постоянный пункт.
    key: "sales-plan", label: "План продаж", icon: "🎯",
    items: [
      { key: "new", label: "Новый план", icon: "＋", href: "/fin-plan", exact: true },
      // ВРЕМЕННО (16.11.2026): прежний вид страницы для сравнения — удалить вместе с /fin-plan-old.
      { key: "fin-plan-old", label: "Старый вид (временно)", icon: "🕘", href: "/fin-plan-old" },
    ],
  },
  {
    key: "purchases", label: "Закупки", icon: "🛒",
    items: [
      { key: "fin-purchases", label: "Закупки", icon: "🛒", href: "/fin-purchases" },
      { key: "purchase-items", label: "Товары в закупке", icon: "📦", href: "/purchase-items" },
      { key: "production-plan", label: "Производственный план", icon: "🏭", href: "/production-plan" },
      { key: "order-plan", label: "План заказов", icon: "🗓", href: "/order-plan" },
      { key: "order-plan-year", label: "План заказов на 2027", icon: "📆", href: "/order-plan-year" },
      { key: "supplier-articles", label: "Справочник артикулов", icon: "🔗", href: "/supplier-articles" },
      { key: "marking", label: "Честный знак", icon: "🏷", href: "/marking" },
      { key: "suppliers", label: "Поставщики", icon: "📇", href: "/suppliers", roles: ["owner"] },
      { key: "cost-calc", label: "Калькулятор себестоимости", icon: "🧮", href: "/cost-calc" },
      { key: "deliveries", label: "Доставлено на склад", icon: "🚚", href: "/deliveries" },
      { key: "purchase-need", label: "Потребность", icon: "📋", href: "/purchase-need" },
      { key: "purchase-plan", label: "План закупок", icon: "🗓️", href: "/fin-purchase-plan" },
    ],
  },
  {
    key: "finance", label: "Финансы", icon: "💰",
    items: [
      {
        key: "profit", label: "Прибыль", icon: "📊",
        tabs: [
          { label: "Сводка по прибыли", href: "/pnl" },
          { label: "Юнит-экономика", href: "/unit" },
        ],
      },
      {
        key: "money", label: "Деньги", icon: "💳",
        tabs: [
          { label: "ДДС", href: "/fin-dds" },
          { label: "План поступлений", href: "/fin-income" },
          { label: "Платёжный календарь", href: "/fin-calendar" },
          { label: "График", href: "/fin-schedule" },
        ],
      },
      { key: "money-split", label: "Распределение денег", icon: "✉️", href: "/money-split", roles: ["owner"] },
      {
        key: "costs", label: "Расходы", icon: "🧾",
        tabs: [
          { label: "Сопутств. расходы", href: "/fin-manual" },
          { label: "Самовыкупы", href: "/fin-self-buyouts" },
        ],
      },
      { key: "balance", label: "Баланс", icon: "⚖️", href: "/fin-balance", roles: ["owner"] },
      { key: "bonus", label: "Премия", icon: "🏆", href: "/bonus", roles: ["owner", "manager"] },
    ],
  },
  {
    key: "team", label: "Команда", icon: "👥",
    items: [
      { key: "tasks", label: "Задачи", icon: "✅", href: "/tasks" },
      { key: "tasks-calendar", label: "Календарь", icon: "🗓", href: "/tasks-calendar" },
    ],
  },
];

// Страницы без своего пункта меню подсвечивают «родителя» (значение — href из NAV).
export const ALIASES = {
  "/detail": "/summary",
  "/buyer-portrait": "/summary",
  "/briefing": "",
  "/warehouses": "/stocks",
  "/ff-stock": "/inventory",
};

// Страницы вне разделов: доступны из правого угла сверху и из блока пользователя слева.
export const OUTSIDE = ["/alerts", "/whats-new", "/support", "/billing", "/settings", "/team", "/content"];

// Подставить пункты раздела «План продаж» (месяцы/кварталы динамические — lib/salesPlanNav.js).
export function withSalesPlanItems(nav, items) {
  // Постоянные пункты раздела, кроме «Новый план» (он уже в items), идут в конец списка.
  return nav.map((s) => (s.key === "sales-plan"
    ? { ...s, items: [...items, ...s.items.filter((i) => !items.some((x) => x.key === i.key))] } : s));
}

const canSee = (role) => (x) => !x.roles || x.roles.includes(role);

// Дерево без недоступных роли пунктов; пустые разделы/пункты выпадают.
export function navForRole(nav, role) {
  return nav
    .map((s) => ({
      ...s,
      items: s.items
        .filter(canSee(role))
        .map((i) => (i.tabs ? { ...i, tabs: i.tabs.filter(canSee(role)) } : i))
        .filter((i) => !i.tabs || i.tabs.length),
    }))
    .filter((s) => s.items.length);
}

// Куда ведёт клик: раздел → первый пункт, пункт с вкладками → первая вкладка.
export function firstHref(node) {
  if (node.items) return firstHref(node.items[0]);
  if (node.tabs) return node.tabs[0].href;
  return node.href;
}

export function allHrefs(nav) {
  return nav.flatMap((s) => s.items.flatMap((i) => (i.tabs ? i.tabs.map((t) => t.href) : [i.href])));
}

// Путь внутри кабинета → активные раздел/пункт/вкладка. Совпадение — сам href или его подпуть
// (/orders/123 → /orders, но /order-matrix ≠ /orders). Вне меню — все null.
// Пункт с exact: true совпадает только сам; его подпути без своего пункта (напр. /fin-plan/2025-01)
// подсвечивают раздел без активного пункта.
export function resolveNav(path, nav) {
  const p = (path || "").replace(/\/+$/, "");
  const under = (href) => (href === "" ? p === "" : p === href || p.startsWith(href + "/"));
  const aliasFrom = Object.keys(ALIASES).find(under);
  const target = aliasFrom !== undefined ? ALIASES[aliasFrom] : null;
  const hit = (href) => (target !== null ? href === target : under(href));
  for (const s of nav) {
    for (const i of s.items) {
      if (i.tabs) {
        const t = i.tabs.find((x) => hit(x.href));
        if (t) return { sectionKey: s.key, itemKey: i.key, tabHref: t.href };
      } else if (i.exact ? p === i.href : hit(i.href)) {
        return { sectionKey: s.key, itemKey: i.key, tabHref: null };
      }
    }
  }
  for (const s of nav) {
    if (s.items.some((i) => i.exact && i.href !== "" && under(i.href))) return { sectionKey: s.key, itemKey: null, tabHref: null };
  }
  return { sectionKey: null, itemKey: null, tabHref: null };
}
