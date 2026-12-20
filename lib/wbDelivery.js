// Карта доставки WB — чистое ядро (без БД): обещанный витриной срок по точкам и субъектам.
// Строки снимка — tenant.wb_delivery_probe (миграция 094, сборщик wb_delivery_probe):
// { nm_id, size_name, in_stock, hours, dist_km, wh_id, qty_at_wh }.
// Спека docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md.

// Шкала цвета: ≤ 24 / 24–48 / 48–72 / 72–120 / > 120 ч.
export const BUCKETS = [24, 48, 72, 120];
export function bucketOf(hours) {
  if (hours == null || !Number.isFinite(Number(hours))) return null;
  const i = BUCKETS.findIndex((b) => hours <= b);
  return i === -1 ? BUCKETS.length : i;
}

// Снимок старше суток с запасом — таймер не отработал.
export const STALE_HOURS = 26;
export function isStale(collectedAtIso, nowIso) {
  if (!collectedAtIso) return true;
  return (Date.parse(nowIso) - Date.parse(collectedAtIso)) / 3600e3 > STALE_HOURS;
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function matches(r, { nmId, size } = {}) {
  if (nmId != null && nmId !== "" && Number(r.nm_id) !== Number(nmId)) return false;
  if (size != null && size !== "" && String(r.size_name) !== String(size)) return false;
  return true;
}

// Срок точки — медиана по товарам (спека): у товара — медиана по его размерам в наличии, затем медиана
// по товарам; товар с пятью размерами весит как товар с одним. n — размеров в наличии; без наличия —
// только счётчик outOfStock.
export function pointSummary(rows, filter = {}) {
  const sel = (rows || []).filter((r) => matches(r, filter));
  const byNm = new Map();
  let n = 0;
  for (const r of sel) {
    if (!r.in_stock || r.hours == null) continue;
    n += 1;
    const k = Number(r.nm_id);
    if (!byNm.has(k)) byNm.set(k, []);
    byNm.get(k).push(Number(r.hours));
  }
  const perItem = [...byNm.values()].map(median);
  return { hours: median(perItem), n, outOfStock: sel.filter((r) => !r.in_stock).length };
}

export function pointsView(points, rowsByPoint, filter = {}) {
  return (points || []).map((p) => {
    const base = { code: p.code, city: p.city, subject: p.subject, fo: p.fo, cluster: p.cluster, lat: p.lat, lon: p.lon };
    if (p.dest == null) return { ...base, status: "no_dest", hours: null, n: 0, outOfStock: 0, bucket: null };
    const s = pointSummary(rowsByPoint?.[p.code] || [], filter);
    // товар в снимке точки есть, но ни одного размера в наличии — «нет в наличии», не «нет данных»
    const status = s.hours != null ? "ok" : s.outOfStock > 0 ? "out_of_stock" : "no_data";
    return { ...base, status, ...s, bucket: bucketOf(s.hours) };
  });
}

function km(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const c = Math.sin(lat1 * r) * Math.sin(lat2 * r) + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return 6371 * Math.acos(Math.max(-1, Math.min(1, c)));
}

// Цвет субъекта: своя точка → её срок; иначе ближайшая (по центроиду) точка того же ФО — оценка.
export function subjectFill(subjects, view) {
  const ok = (view || []).filter((p) => p.status === "ok");
  const out = new Map();
  for (const s of subjects || []) {
    const own = ok.find((p) => p.subject === s.name);
    if (own) {
      out.set(s.name, { hours: own.hours, bucket: own.bucket, pointCode: own.code, estimated: false });
      continue;
    }
    const [lon, lat] = s.centroid || [];
    let best = null;
    let bestKm = Infinity;
    for (const p of ok) {
      if (p.fo !== s.fo || lat == null) continue;
      const d = km(lat, lon, p.lat, p.lon);
      if (d < bestKm) { bestKm = d; best = p; }
    }
    out.set(s.name, best
      ? { hours: best.hours, bucket: best.bucket, pointCode: best.code, estimated: true }
      : { hours: null, bucket: null, pointCode: null, estimated: false });
  }
  return out;
}

// Факт «заказ → выкуп» ФО рядом с обещанием; меньше MIN_FACT_N заказов — не сравниваем.
export const MIN_FACT_N = 10;
export function factCompare(promiseHours, fact) {
  const promiseDays = promiseHours == null ? null : Math.round((promiseHours / 24) * 10) / 10;
  return {
    promiseDays,
    factDays: fact?.medianDays ?? null,
    enough: !!fact && fact.n >= MIN_FACT_N,
  };
}

export function worstItems(rows, limit = 5) {
  return (rows || [])
    .filter((r) => r.in_stock && r.hours != null)
    .sort((a, b) => b.hours - a.hours)
    .slice(0, limit)
    .map((r) => ({ nmId: Number(r.nm_id), size: r.size_name, hours: r.hours, distKm: r.dist_km, whId: r.wh_id, qtyAtWh: r.qty_at_wh }));
}

// ── «Было → стало» (спека docs/superpowers/specs/2026-12-20-wb-delivery-compare-design.md) ──
const addDays = (iso, d) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 864e5).toISOString().slice(0, 10);
const uniqAsc = (dates) => [...new Set((dates || []).filter(Boolean))].sort();

// «Стало» — последний снимок; «Было» — последний снимок не позже чем за 7 дней до него, иначе самый ранний.
export const DEFAULT_COMPARE_DAYS = 7;
export function defaultCompareDates(dates) {
  const asc = uniqAsc(dates);
  const to = asc.at(-1) ?? null;
  if (asc.length < 2) return { from: null, to };
  const target = addDays(to, -DEFAULT_COMPARE_DAYS);
  const from = [...asc].reverse().find((d) => d <= target) ?? asc[0];
  return { from, to };
}

// Кнопка поставки: «Было» — последний снимок строго до даты поставки; «Стало» — снимок через afterDays
// после приёмки (date_close), не позже последнего. reason — сравнения нет; note — подпись к сравнению.
export const SUPPLY_AFTER_DAYS = [3, 7, 14];
export function supplyCompareDates(supply, dates, afterDays = 7) {
  const asc = uniqAsc(dates);
  const firstDate = asc[0] ?? null;
  const latest = asc.at(-1) ?? null;
  const from = [...asc].reverse().find((d) => d < supply.date) ?? null;
  if (!from) return { from: null, to: null, reason: "no_before", note: null, firstDate };
  let to = latest;
  let note = null;
  if (!supply.dateClose) note = "not_accepted";
  else {
    const target = addDays(supply.dateClose, afterDays);
    if (target > latest) note = "too_early";
    else to = [...asc].reverse().find((d) => d <= target);
  }
  if (!to || to <= from) return { from, to: null, reason: "no_after", note: null, firstDate };
  return { from, to, reason: null, note, firstDate };
}

// Сторона товара в одном снимке точки: срок — медиана по размерам в наличии; склад — ближайший размер в наличии.
function itemSide(rows) {
  if (!rows?.length) return { status: "absent", hours: null, whId: null, distKm: null };
  const ok = rows.filter((r) => r.in_stock && r.hours != null);
  if (!ok.length) return { status: "out_of_stock", hours: null, whId: null, distKm: null };
  const near = [...ok].sort((a, b) => (a.dist_km ?? Infinity) - (b.dist_km ?? Infinity))[0];
  return { status: "ok", hours: median(ok.map((r) => Number(r.hours))), whId: near.wh_id ?? null, distKm: near.dist_km ?? null };
}

// Разница меньше часа — «без изменений».
export const SAME_HOURS = 1;
const byDiff = (a, b) => (a.diff == null) - (b.diff == null) || (a.diff ?? 0) - (b.diff ?? 0);

// Сравнение двух снимков: город = медиана по товарам в наличии на обеих датах, товар = медиана по размерам в наличии.
// diff = стало − было (минус = быстрее), только если обе стороны в наличии.
export function compareSnapshots(points, rowsFrom, rowsTo, filter = {}) {
  const summary = { faster: 0, slower: 0, same: 0, noData: 0 };
  if (!rowsFrom || !rowsTo) return { cities: [], summary };
  const group = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!matches(r, filter)) continue;
      const nm = Number(r.nm_id);
      if (!m.has(r.point_code)) m.set(r.point_code, new Map());
      const p = m.get(r.point_code);
      if (!p.has(nm)) p.set(nm, []);
      p.get(nm).push(r);
    }
    return m;
  };
  const A = group(rowsFrom);
  const B = group(rowsTo);
  const cities = (points || []).filter((p) => p.dest != null).map((p) => {
    const a = A.get(p.code) || new Map();
    const b = B.get(p.code) || new Map();
    const items = [...new Set([...a.keys(), ...b.keys()])].map((nm) => {
      const before = itemSide(a.get(nm));
      const after = itemSide(b.get(nm));
      const both = before.status === "ok" && after.status === "ok";
      return {
        nmId: nm, before, after,
        diff: both ? after.hours - before.hours : null,
        newWh: both && before.whId != null && after.whId != null && before.whId !== after.whId,
      };
    }).sort(byDiff);
    // Город — медиана по товарам, которые в наличии на ОБЕИХ датах: появившийся/пропавший товар не двигает итог.
    const pair = items.filter((i) => i.diff != null);
    const before = median(pair.map((i) => i.before.hours));
    const after = median(pair.map((i) => i.after.hours));
    const diff = pair.length ? after - before : null;
    if (diff == null) summary.noData += 1;
    else if (Math.abs(diff) < SAME_HOURS) summary.same += 1;
    else if (diff < 0) summary.faster += 1;
    else summary.slower += 1;
    return { code: p.code, city: p.city, before, after, diff, n: pair.length, items };
  }).sort(byDiff);
  return { cities, summary };
}

// Поставка без приёмки дольше STALLED_SUPPLY_DAYS дней — вероятно, не состоялась (в каб. #1 висят статусом 3
// неделями): кнопка с пометкой, на графике не отмечается.
export const STALLED_SUPPLY_DAYS = 10;
export function isStalledSupply(supply, todayIso) {
  return !supply.dateClose && supply.date < addDays(todayIso, -STALLED_SUPPLY_DAYS);
}
