// lib/purchaseNeed.js — страница «Потребность» (06.10.2026): сколько закупить, чтобы
// хватило на горизонт (дефолт 30 дней) при скорости продаж последних N полных дней.
// Чистые функции, БД не трогает (данные собирает lib/purchaseNeedData.js).
//
// Строка = физический товар: связная компонента позиций склада/ФФ и артикулов МП
// (union-find, как строки матрицы /warehouses — lib/warehousesMetrics.js buildMatrix).
// Позиция с привязками WB и Ozon (ff_inventory_skus) сводит их в одну строку; артикул
// без привязки — отдельная строка своей площадки.
//
// Остаток товара = доступно на МП (WB quantity, Ozon fbo_present − fbo_reserved — как на
// /stocks) + свой склад/ФФ (ff_inventory.qty) + в пути (возвраты от клиента WB и отгрузки
// на МП без приёмки). Закупить = purchaseNeedQty (lib/supplyPlan.js — та же формула, что
// колонка «К закупке» на /stocks): ⌈скорость × горизонт − остаток⌉, не меньше 0.
// «Закупить с учётом заказанного» (27.10.2026) — та же формула, где к «в пути» добавлено заказанное
// у поставщика и ещё не принятое на ФФ (позиции заказов закупки с артикулом площадки либо, с 15.11.2026,
// текстовые позиции, привязанные к артикулам через справочник артикулов поставщика; lib/purchaseNeedData.js).
// «Закупить с учётом плана» (15.11.2026, решение владельца: «план учитывать отдельной колонкой») — третья цифра:
// к «в пути» добавлено и заказанное, и партии «Производственного плана» (ещё не заказаны, вписаны руками).
// Две прежние цифры (needQty, needQtyOrdered) план не меняет.
import { velocityPerDay, coverageDays } from "./stockCoverage.js";
import { purchaseNeedQty } from "./supplyPlan.js";

const PLATFORMS = ["wb", "ozon"];
const skuNode = (platform, key) => `${platform}:${Number(key)}`;
const statusKey = (platform, key) => (platform === "wb" ? `wb|${key}|0` : `ozon|0|${key}`);

function makeDsu() {
  const parent = new Map();
  const add = (x) => { if (!parent.has(x)) parent.set(x, x); };
  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(x) !== root) { const next = parent.get(x); parent.set(x, root); x = next; }
    return root;
  };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  return { add, find, union, nodes: () => [...parent.keys()] };
}

/**
 * Целое qty по долям весов (метод наибольших остатков): сумма частей = qty. Веса все нулевые → поровну.
 * Равные остатки — раньше тот, кто раньше в списке.
 */
export function splitByWeight(qty, weights) {
  const n = weights.length, total = Math.max(0, Math.round(Number(qty) || 0));
  if (n === 0) return [];
  const w = weights.map((x) => Math.max(0, Number(x) || 0));
  const sum = w.reduce((a, x) => a + x, 0);
  const exact = w.map((x) => (sum > 0 ? (total * x) / sum : total / n));
  const parts = exact.map(Math.floor);
  let rest = total - parts.reduce((a, x) => a + x, 0);
  const order = exact.map((x, i) => [x - parts[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let i = 0; rest > 0; i = (i + 1) % n, rest--) parts[order[i][1]] += 1;
  return parts;
}

/**
 * @param positions  [{id, internal_name, qty, unit_cost, skus:[{platform, sku_key, name?, im_url?}]}]
 * @param mpStock    [{platform, sku_key, available, inWayFrom?, name?, im_url?, cost?, offer?}]
 *                   offer — артикул продавца (Ozon offer_id, напр. «коричн-цвет-L»)
 * @param orders     [{platform, sku_key, qty}] — заказы за окно windowDays
 * @param inTransit  [{ff_inventory_id, qty, platform?}] — отгружено на МП, приёмки ещё нет
 * @param ordered    [{platform, sku_key, qty}] — заказано у поставщика, ещё не принято на ФФ
 * @param orderedShared [{qty, targets:[{platform, sku_key}]}] — то же, но заказ записан текстом и привязан к
 *                   нескольким артикулам через справочник артикулов поставщика (15.11.2026); qty делится между
 *                   артикулами по доле их заказов за окно (нет продаж — поровну), неактивные артикулы пропускаются,
 *                   пока есть активные. «Закупить» (needQty) это не меняет — только «с учётом заказанного».
 * @param plannedShared [{qty, targets:[{platform, sku_key}]}] — партии «Производственного плана» (не заказаны),
 *                   привязанные к артикулам через тот же справочник; делятся так же, как orderedShared. Идут
 *                   только в третью цифру «с учётом плана» (needQtyPlanned); needQty и needQtyOrdered не меняют.
 * @param status     карта статусов statusMap() (lib/finItems.js); нет записи → active
 * @param platform   "all" | "wb" | "ozon" — фильтр площадки (07.10.2026): в строке остаются
 *                   только артикулы площадки (остаток МП, продажи, возвраты в пути) и отгрузки
 *                   на неё; свой склад/ФФ общий для обеих площадок — учитывается целиком.
 */
export function buildPurchaseNeed({ positions = [], mpStock = [], orders = [], inTransit = [], ordered = [], orderedShared = [], plannedShared = [], status = {}, windowDays, horizonDays, platform = "all" }) {
  const pfOk = (pf) => platform === "all" || pf === platform;
  const dsu = makeDsu();
  const posById = new Map();
  for (const p of positions) {
    const node = `pos:${p.id}`;
    posById.set(node, p);
    dsu.add(node);
    for (const s of p.skus || []) {
      if (!PLATFORMS.includes(s.platform) || s.sku_key == null) continue;
      dsu.add(skuNode(s.platform, s.sku_key));
      dsu.union(node, skuNode(s.platform, s.sku_key));
    }
  }
  const skuInfo = new Map(); // node → {platform, key, available, inWayFrom, orders, name, im_url, cost}
  const info = (platform, key) => {
    const node = skuNode(platform, key);
    dsu.add(node);
    if (!skuInfo.has(node)) skuInfo.set(node, { platform, key: Number(key), available: 0, inWayFrom: 0, orders: 0, ordered: 0, planned: 0, name: null, im_url: null, cost: null, offer: null });
    return skuInfo.get(node);
  };
  for (const s of mpStock) {
    if (!PLATFORMS.includes(s.platform) || s.sku_key == null) continue;
    const x = info(s.platform, s.sku_key);
    x.available += Math.max(0, Number(s.available) || 0);
    x.inWayFrom += Number(s.inWayFrom) || 0;
    x.name = x.name || s.name || null;
    x.im_url = x.im_url || s.im_url || null;
    x.offer = x.offer || s.offer || null;
    if (x.cost == null && Number(s.cost) > 0) x.cost = Number(s.cost);
  }
  for (const o of orders) {
    if (!PLATFORMS.includes(o.platform) || o.sku_key == null) continue;
    info(o.platform, o.sku_key).orders += Number(o.qty) || 0;
  }
  for (const o of ordered) {
    if (!PLATFORMS.includes(o.platform) || o.sku_key == null) continue;
    info(o.platform, o.sku_key).ordered += Number(o.qty) || 0;
  }
  // Заказанное «на несколько артикулов сразу» (текстовая позиция заказа → справочник артикулов поставщика):
  // делится между артикулами по доле продаж за окно, чтобы в итогах не задвоилось.
  // Партии производственного плана приходят тем же путём (название → справочник → артикулы) и делятся так же.
  const share = (list, field) => {
    for (const o of list) {
      const targets = (o.targets || []).filter((t) => PLATFORMS.includes(t.platform) && t.sku_key != null);
      const live = targets.filter((t) => status[statusKey(t.platform, Number(t.sku_key))] !== "inactive");
      const nodes = (live.length ? live : targets).map((t) => info(t.platform, t.sku_key));
      const parts = splitByWeight(o.qty, nodes.map((x) => x.orders));
      nodes.forEach((x, i) => { x[field] += parts[i]; });
    }
  };
  share(orderedShared, "ordered");
  share(plannedShared, "planned");
  for (const p of positions) for (const s of p.skus || []) {
    if (!PLATFORMS.includes(s.platform) || s.sku_key == null) continue;
    const x = info(s.platform, s.sku_key);
    x.name = x.name || s.name || null;
    x.im_url = x.im_url || s.im_url || null;
  }
  const transitByPos = new Map();
  for (const t of inTransit) {
    if (t.platform && !pfOk(t.platform)) continue;
    const k = `pos:${t.ff_inventory_id}`;
    transitByPos.set(k, (transitByPos.get(k) || 0) + (Number(t.qty) || 0));
  }

  const groups = new Map();
  for (const node of dsu.nodes()) {
    const root = dsu.find(node);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(node);
  }

  const rows = [];
  const unlinked = [];
  for (const nodes of groups.values()) {
    const poss = nodes.filter((n) => posById.has(n)).map((n) => posById.get(n));
    const skus = nodes.filter((n) => skuInfo.has(n)).map((n) => skuInfo.get(n));
    if (skus.length === 0) {
      for (const p of poss) unlinked.push({ id: p.id, name: p.internal_name || `#${p.id}`, qty: Number(p.qty) || 0 });
      continue;
    }
    // Товар виден, если хоть один его артикул активен; неактивные артикулы без позиции
    // склада в компоненте сами по себе строку не дают.
    const active = skus.filter((s) => status[statusKey(s.platform, s.key)] !== "inactive");
    if (active.length === 0) continue;
    // Артикулы, попавшие в товар только через связь с позицией, учитываются целиком
    // (физически тот же товар); одиночный неактивный артикул отброшен выше.
    const counted = (poss.length > 0 ? skus : active).filter((s) => pfOk(s.platform));
    if (counted.length === 0) continue;

    const mpQty = counted.reduce((a, s) => a + s.available, 0);
    const ownQty = poss.reduce((a, p) => a + (Number(p.qty) || 0), 0);
    const transitQty = counted.reduce((a, s) => a + s.inWayFrom, 0)
      + poss.reduce((a, p) => a + (transitByPos.get(`pos:${p.id}`) || 0), 0);
    const ordersQty = counted.reduce((a, s) => a + s.orders, 0);
    const velocity = velocityPerDay(ordersQty, windowDays);
    const orderedQty = counted.reduce((a, s) => a + s.ordered, 0);
    const plannedQty = counted.reduce((a, s) => a + s.planned, 0);
    const stock = mpQty + ownQty;
    if (stock + transitQty + orderedQty + plannedQty === 0 && velocity === 0) continue;

    const needQty = purchaseNeedQty({ velocity, available: stock, inWayFrom: transitQty, leadDays: 0, targetDays: horizonDays }) ?? 0;
    const needQtyOrdered = purchaseNeedQty({ velocity, available: stock, inWayFrom: transitQty + orderedQty, leadDays: 0, targetDays: horizonDays }) ?? 0;
    const needQtyPlanned = purchaseNeedQty({ velocity, available: stock, inWayFrom: transitQty + orderedQty + plannedQty, leadDays: 0, targetDays: horizonDays }) ?? 0;
    // Себестоимость единицы: позиция склада с наибольшим остатком, иначе override артикула.
    const posCost = [...poss].sort((a, b) => (Number(b.qty) || 0) - (Number(a.qty) || 0))
      .map((p) => Number(p.unit_cost)).find((v) => v > 0);
    const unitCost = posCost ?? counted.map((s) => s.cost).find((v) => v > 0) ?? null;
    const byPf = (pf) => counted.filter((s) => s.platform === pf).sort((a, b) => a.key - b.key);
    const named = counted.find((s) => s.name);
    rows.push({
      key: counted.map((s) => skuNode(s.platform, s.key)).sort()[0],
      name: named?.name || poss[0]?.internal_name || `${counted[0].platform.toUpperCase()} ${counted[0].key}`,
      imUrl: counted.find((s) => s.im_url)?.im_url || null,
      skus: { wb: byPf("wb").map((s) => s.key), ozon: byPf("ozon").map((s) => s.key) },
      // Артикулы продавца Ozon в том же порядке, что skus.ozon (без offer_id — пропуск).
      offers: { ozon: [...new Set(byPf("ozon").map((s) => s.offer).filter(Boolean))] },
      mpQty, ownQty, transitQty, ordersQty, orderedQty, plannedQty,
      velocity,
      coverageDays: coverageDays(stock, transitQty, velocity),
      needQty,
      unitCost,
      needCost: unitCost == null ? null : needQty * unitCost,
      needQtyOrdered,
      needCostOrdered: unitCost == null ? null : needQtyOrdered * unitCost,
      needQtyPlanned,
      needCostPlanned: unitCost == null ? null : needQtyPlanned * unitCost,
    });
  }

  rows.sort((a, b) => {
    const ca = a.coverageDays, cb = b.coverageDays;
    if (ca == null && cb == null) return b.mpQty + b.ownQty - (a.mpQty + a.ownQty);
    if (ca == null) return 1;
    if (cb == null) return -1;
    return ca - cb;
  });
  unlinked.sort((a, b) => b.qty - a.qty);
  const toBuy = rows.filter((r) => r.needQty > 0);
  return {
    rows,
    unlinked,
    totals: {
      items: rows.length,
      toBuyItems: toBuy.length,
      needQty: toBuy.reduce((a, r) => a + r.needQty, 0),
      needCost: toBuy.reduce((a, r) => a + (r.needCost || 0), 0),
      orderedQty: rows.reduce((a, r) => a + r.orderedQty, 0),
      needQtyOrdered: rows.reduce((a, r) => a + r.needQtyOrdered, 0),
      needCostOrdered: rows.reduce((a, r) => a + (r.needQtyOrdered > 0 ? r.needCostOrdered || 0 : 0), 0),
      plannedQty: rows.reduce((a, r) => a + r.plannedQty, 0),
      needQtyPlanned: rows.reduce((a, r) => a + r.needQtyPlanned, 0),
      needCostPlanned: rows.reduce((a, r) => a + (r.needQtyPlanned > 0 ? r.needCostPlanned || 0 : 0), 0),
    },
  };
}
