// lib/ffFromOrders.js — «На ФФ из закупок ≈» на /inventory (02.12.2026, спека
// docs/superpowers/specs/2026-12-02-ff-stock-from-receipts-design.md). Чистое ядро, БД не трогает.
// Остаток на ФФ = принято по «✓ Учтено» − ушло поставками WB/Ozon после первой приёмки модели — тот же расчёт,
// что «На ФФ ≈» в «Честном знаке» (loadMarkingNeed) и «План заказов»: по размеру max(0, принято − ушло).
// С 21.12.2026 «ушло» в два этапа (спека docs/superpowers/specs/2026-12-21-ff-two-stage-writeoff-design.md, ядро
// lib/mpSupplyState.js): «едет на МП» (предварительно), «принято WB/Ozon» (окончательно), «недостача» при приёмке.
// Вход: directory (loadDirectory), per (aggregateSupply().per: arrivedBy/variants по normLabel размера),
// toMp: Map(articleId → sumSupplyBySize), unmatchedAccepted (aggregateSupply, уже с маской);
// supplyItems — строки поставок на МП за окно списка (loadMpSupplyItems), today.
import { sortSizes } from "./buyout.js";
import { ffLeft } from "./orderPlan.js";
import { supplySummary } from "./mpSupplyState.js";

const EMPTY = () => ({ provisional: new Map(), final: new Map(), shortage: new Map() });

export function buildFfFromOrders({ directory = [], per = new Map(), toMp = new Map(), unmatchedAccepted = [],
  supplyItems = [], today = null }) {
  const models = [];
  const totals = { accepted: 0, transit: 0, toWb: 0, toOzon: 0, shortage: 0, ff: 0 };
  for (const a of directory) {
    const p = per.get(a.id);
    if (!p || !p.arrivedBy?.size) continue;
    const hasCards = (a.links || []).some((l) => l.nm_id != null || l.product_id != null);
    const mp = toMp.get(a.id) || { wb: EMPTY(), ozon: EMPTY() };
    const nameOf = (k) => p.variants?.get(k)?.variant || k;
    const keys = [...p.arrivedBy.keys()].filter((k) => (p.arrivedBy.get(k) || 0) > 0);
    if (!keys.length) continue;
    const byName = new Map(keys.map((k) => [nameOf(k), k]));
    const sizes = sortSizes([...byName.keys()]).map((size) => {
      const k = byName.get(size);
      const accepted = p.arrivedBy.get(k) || 0;
      if (!hasCards) return { size, accepted, transit: null, toWb: null, toOzon: null, shortage: null, ff: accepted };
      const transit = (mp.wb.provisional.get(k) || 0) + (mp.ozon.provisional.get(k) || 0);
      const toWb = mp.wb.final.get(k) || 0, toOzon = mp.ozon.final.get(k) || 0;
      const shortage = (mp.wb.shortage.get(k) || 0) + (mp.ozon.shortage.get(k) || 0);
      return { size, accepted, transit, toWb, toOzon, shortage, ff: ffLeft(accepted, transit + toWb + toOzon + shortage) };
    });
    const sum = (f) => sizes.reduce((s, x) => s + (x[f] || 0), 0);
    const m = {
      articleId: a.id, code: a.code, name: a.name || a.code,
      photo: a.photo || (a.links || []).find((l) => l.photo)?.photo || null,
      hasCards, accepted: sum("accepted"),
      transit: hasCards ? sum("transit") : null, toWb: hasCards ? sum("toWb") : null, toOzon: hasCards ? sum("toOzon") : null,
      shortage: hasCards ? sum("shortage") : null, ff: sum("ff"), sizes,
    };
    for (const f of Object.keys(totals)) totals[f] += m[f] || 0;
    models.push(m);
  }
  models.sort((x, y) => y.ff - x.ff || String(x.code).localeCompare(String(y.code), "ru"));
  return { models, totals, unmatched: unmatchedAccepted, supplies: buildSupplyList(directory, supplyItems, today) };
}

// Список «Поставки на МП»: поставки с карточками моделей справочника. Строка = поставка: состояние, штуки по этапам,
// модели (код · шт), ручная отметка. Отменённые без отметки скрыты (cancelledHidden — сколько).
const STATE_RANK = { shipped: 0, accepting: 1, planned: 2, accepted: 3, cancelled: 4 };
export function buildSupplyList(directory, items, today) {
  const owner = new Map(); // `${platform}:${sku}` → модель
  for (const a of directory) for (const l of a.links || []) {
    if (l.nm_id != null) owner.set(`wb:${l.nm_id}`, a);
    if (l.product_id != null) owner.set(`ozon:${l.product_id}`, a);
  }
  const groups = new Map();
  for (const it of items) {
    const a = owner.get(`${it.platform}:${it.sku}`);
    if (!a) continue;
    const key = `${it.platform}:${it.supplyId}`;
    if (!groups.has(key)) groups.set(key, { rows: [], models: new Map() });
    const g = groups.get(key);
    g.rows.push(it);
    g.models.set(a.code, (g.models.get(a.code) || 0) + (Number(it.declared) || 0));
  }
  const list = [];
  let cancelledHidden = 0;
  for (const g of groups.values()) {
    const f = g.rows[0];
    const s = supplySummary(g.rows, { today });
    if (s.state === "cancelled" && !s.markedButCancelled) { cancelledHidden++; continue; }
    list.push({
      platform: f.platform, supplyId: f.supplyId, number: f.number, warehouse: f.warehouse || null,
      supplyDate: f.supplyDate || null, createdAt: f.createdAt || null, status: f.deleted ? "deleted" : f.status,
      shippedAt: f.shippedAt || null, ...s,
      models: [...g.models].map(([code, qty]) => ({ code, qty })).sort((x, y) => String(x.code).localeCompare(String(y.code), "ru")),
    });
  }
  list.sort((x, y) => (STATE_RANK[x.state] - STATE_RANK[y.state]) || String(y.supplyDate || y.createdAt || "")
    .localeCompare(String(x.supplyDate || x.createdAt || "")));
  return { list, cancelledHidden };
}
