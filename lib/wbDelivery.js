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
