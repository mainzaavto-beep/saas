"use client";
import { C, soft } from "@/lib/palette.js";
import { useRouter } from "next/navigation";
import { monthLabel, quarterLabel, quarterMonths } from "@/lib/salesPlanNav.js";

import { useEffect, useState, useCallback } from "react";

// =====================================================================
//  /finance/plan — UI плана продаж (заявка №29).
//
//  Режимы — подразделы слева (решение владельца 16.11.2026, lib/salesPlanNav.js):
//  «Новый план» (/fin-plan, PlanNewPage) → месячные планы (/fin-plan/YYYY-MM, PlanMonthPage,
//  редактируемые) → кварталы (/fin-plan/YYYY-QN, PlanQuarterPage: свод 3 месяцев + KPI-цели).
//  «Потребность» убрана (есть «Закупки → Потребность»). В план — только артикулы из
//  «Справочника артикулов» (lib/salesPlanDirectory.js).
//
//  Источники:
//    /api/plan        — список строк sales_plan (CRUD)
//    /api/cabinets/${cabinetId}/plan/fact   — план-факт (факт WB из wb_data.db)
//    /api/cabinets/${cabinetId}/plan/targets — KPI-цели квартал/год
//    /api/cabinets/${cabinetId}/plan/approve — утвердить строку
//
//  Формулы совпадают с Python fin/plan.py (эталон, сверено копейка в копейку).
//  Редактируемые поля плана (7): qty_plan, price_no_spp (Цена без СПП, ₽/шт),
//  cost_plan (Себест ₽/шт, правка 2026-06-26), drr_plan (%), margin_plan_pct (%),
//  buyout_rate_plan (% выкупа).
//  Сумма ₽ (revenue_plan) — РАСЧЁТНОЕ: Продажи шт × Цена без СПП.
//  ROI план/факт — РАСЧЁТНОЕ: Прибыль ₽ / (Себест × Продажи шт). NULL если Себест не задан.
//  Заказы шт (qty_orders_plan) — RO: Продажи шт / % выкупа (NULL/0 → = продажи шт).
// =====================================================================

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10000) / 10000);
const money = (v) => {
  const x = r2(v);
  return x == null ? "—" : new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(x) + " ₽";
};
const num = (v) => (v == null || !Number.isFinite(v) ? "—" : new Intl.NumberFormat("ru-RU").format(v));
const pct = (v, digits = 1) => {
  if (v == null || !Number.isFinite(v)) return "—";
  const x = digits === 4 ? r4(v) : r2(v);
  return (x * 100).toFixed(digits) + "%"; // доля → проценты
};

// Яндекс убран 20.11.2026 (решение владельца: на нём не продаём); ?platform=YA → WB (normPlatform).
// «Все» (20.11.2026, решение владельца): обе площадки в одной таблице — строки как есть (правятся),
// ИТОГО по обеим. Сервер про ALL не знает: страница грузит WB и Ozon и склеивает (fetchPlanFact).
const PLATFORMS = [{ v: "ALL", l: "Все" }, { v: "WB", l: "WB" }, { v: "OZON", l: "Ozon" }];
const MP_LABEL = { WB: "WB", OZON: "Ozon", ALL: "WB + Ozon" };
const mpLabel = (p) => MP_LABEL[p] || p;
const normPlatform = (p) => (PLATFORMS.some((o) => o.v === p) ? p : "WB");
// Следующий месяц 'YYYY-MM' — подстановка по умолчанию в «скопировать в…».
const nextYm = (ym) => { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
// Копирование/перенос плана (POST plan action copy_month|move_month|copy_row) → { ok, data|error }.
async function planXfer(cabinetId, body) {
  const r = await fetch(`/api/cabinets/${cabinetId}/plan`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  return r.ok ? { ok: true, data: d } : { ok: false, error: d.error || String(r.status) };
}
const copyReport = (d) => `Скопировано: ${d.copied}` + (d.skipped?.length ? `\nПропущено (уже есть в ${d.target}): ${d.skipped.length}\n— ${d.skipped.join("\n— ")}` : "");
const planUrl = (cabinetId, slug, platform) =>
  `/cabinets/${cabinetId}/fin-plan${slug ? "/" + slug : ""}${platform && platform !== "WB" ? "?platform=" + platform : ""}`;

// Площадка — в адресе (?platform=), чтобы после создания плана Ozon открылся именно Ozon.
function usePlatform(cabinetId, slug, initial) {
  const router = useRouter();
  const [platform, setP] = useState(normPlatform(initial));
  const setPlatform = (p) => { setP(p); router.replace(planUrl(cabinetId, slug, p), { scroll: false }); };
  return [platform, setPlatform];
}

function PlanHead({ title, subtitle, platform, setPlatform, children }) {
  return (
    <>
      <div style={{ marginBottom: 14 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>{title}</h1>
        {subtitle && <p style={{ margin: "3px 0 0", color: C.muted, fontSize: 13 }}>{subtitle}</p>}
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-end", marginBottom: 14, flexWrap: "wrap" }}>
        <Field label="Платформа">
          <Seg>
            {PLATFORMS.map((o) => (
              <SegBtn key={o.v} active={platform === o.v} onClick={() => setPlatform(o.v)}>{o.l}</SegBtn>
            ))}
          </Seg>
        </Field>
        {children}
      </div>
    </>
  );
}

const mainStyle = { width: "100%", margin: 0, padding: "20px 18px", fontFamily: FONT, color: C.ink };

// Создать строку плана (общая для «Нового плана» и формы внутри месяца).
// Проценты в форме вводятся «как есть» (45 = 45 %); пусто → null. Сервер хранит доли.
const pctIn = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v) / 100);

async function createPlanRow(cabinetId, { period, platform, d, qty, price, cost, buyout, drr, margin }) {
  const priceVal = Number(price);
  const costVal = Number(cost);
  const r = await fetch(`/api/cabinets/${cabinetId}/plan`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      period, platform,
      sku_label: d.code && d.name && d.name !== d.code ? `${d.code} ${d.name}` : (d.name || d.code),
      qty_plan: Number(qty) || 0,
      // Цена без СПП (правка 2026-06-26). Сервер считает revenue_plan = qty × price.
      price_no_spp: Number.isFinite(priceVal) ? priceVal : 0,
      // Планируемая себестоимость (правка 2026-06-26); null если не введена.
      cost_plan: cost !== "" && Number.isFinite(costVal) ? costVal : null,
      // % выкупа: пусто → не задан (заказы = продажи); ДРР и прибыль: пусто → 0.
      buyout_rate_plan: pctIn(buyout),
      drr_plan: pctIn(drr) ?? 0,
      margin_plan_pct: pctIn(margin) ?? 0,
      is_new_sku: 0,
      // Строка ставится на внутренний артикул (модель справочника); факт — по её карточкам WB/Ozon.
      article_id: d.article_id,
    }),
  });
  if (r.ok) return null;
  const e = await r.json().catch(() => ({}));
  return e.error || String(r.status);
}

const skuOptionLabel = (d, platform) => {
  const name = d.name && d.name !== d.code ? ` — ${d.name}` : "";
  const mp = platform === "OZON" ? "Ozon" : platform === "WB" ? "WB" : null;
  const cards = !mp ? "" : d.skus.length ? ` · ${mp}: ${d.skus.map((x) => x.sku).join(", ")}` : ` · нет карточки ${mp}`;
  return `${d.code}${name}${cards}`;
};
const dirLinkFor = (cabinetId) => <a href={`/cabinets/${cabinetId}/supplier-articles`} style={{ color: C.accent }}>«Справочнике артикулов»</a>;

// План-факт месяца одной площадки либо «Все» (WB + Ozon склеены; справочник формы — по площадкам
// в directoryBy; строки одного товара — рядом, WB раньше Ozon).
async function fetchPlanFact(cabinetId, period, platform) {
  const one = (p) => fetch(`/api/cabinets/${cabinetId}/plan/fact?period=${period}&platform=${p}`).then((r) => r.json())
    .then((d) => { if (d.error) throw new Error(d.error); return d; });
  if (platform !== "ALL") return one(platform);
  const [wb, oz] = await Promise.all([one("WB"), one("OZON")]);
  const nameOf = (it) => String(it.article_code || it.name || it.sku_label || "");
  const items = [...(wb.items || []), ...(oz.items || [])].sort((a, b) =>
    nameOf(a).localeCompare(nameOf(b), "ru", { numeric: true }) || (a.platform === b.platform ? 0 : a.platform === "WB" ? -1 : 1));
  return { ...wb, items, directory: [], directoryBy: { WB: wb.directory || [], OZON: oz.directory || [] } };
}

// Загрузка план-факта месяца (строки плана + справочник для формы).
function usePlanFact(cabinetId, period, platform) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setData(null); setError(null);
    fetchPlanFact(cabinetId, period, platform)
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(String(e.message || e)); });
    return () => { cancelled = true; };
  }, [cabinetId, period, platform, tick]);
  return { data, setData, error, reload: () => setTick((t) => t + 1) };
}

// =====================================================================
//  Месячный план в прежнем виде (решение владельца 16.11.2026): «План продаж», площадка, период и
//  прежняя таблица месяца + кнопка «Создать план на <месяц>» — заводит выбранный месяц
//  (tenant.sales_plan_months, миграция 081), и он появляется слева. /fin-plan — период выбирается
//  на месте (дефолт — текущий месяц), /fin-plan/YYYY-MM — месяц из адреса, смена периода = переход.
// =====================================================================
function PlanMonthView({ cabinetId, routePeriod, initialPlatform }) {
  const router = useRouter();
  const nowYm = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }).slice(0, 7);
  const [localPeriod, setLocalPeriod] = useState(nowYm);
  const period = routePeriod || localPeriod;
  const [platform, setPlatform] = usePlatform(cabinetId, routePeriod || "", initialPlatform);
  const { data, setData, error, reload } = usePlanFact(cabinetId, period, platform);
  const [savingKey, setSavingKey] = useState(null);
  const [busy, setBusy] = useState(false);
  // Строки добавились/удалились — обновить план и левое меню.
  const onChanged = () => { reload(); router.refresh(); };

  const changePeriod = (ym) => {
    if (!/^\d{4}-\d{2}$/.test(ym)) return;
    if (routePeriod) router.push(planUrl(cabinetId, ym, platform));
    else setLocalPeriod(ym);
  };

  const createMonth = async () => {
    setBusy(true);
    const r = await fetch(`/api/cabinets/${cabinetId}/plan`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create_month", period }),
    });
    setBusy(false);
    if (!r.ok) { const e = await r.json().catch(() => ({})); alert("Не создалось: " + (e.error || r.status)); return; }
    if (routePeriod) reload(); else router.push(planUrl(cabinetId, period, platform));
    router.refresh(); // месяц появится в левом меню
  };

  const deleteMonth = async () => {
    const n = data?.monthRows || 0;
    const what = n ? `\n\nВместе с ним удалятся все товары плана месяца: ${n} шт. на всех площадках.` : "";
    if (!confirm(`Удалить план на ${monthLabel(period).toLowerCase()}?${what}`)) return;
    setBusy(true);
    const r = await fetch(`/api/cabinets/${cabinetId}/plan`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_month", period }),
    });
    setBusy(false);
    if (!r.ok) { const e = await r.json().catch(() => ({})); alert("Не удалилось: " + (e.error || r.status)); return; }
    if (routePeriod) router.push(planUrl(cabinetId, "", platform)); else reload();
    router.refresh(); // месяц уйдёт из левого меню
  };

  // Скопировать / перенести весь месяц: xfer = 'copy' | 'move' | null, target — месяц назначения.
  const [xfer, setXfer] = useState(null);
  const [target, setTarget] = useState("");
  const openXfer = (kind) => { setXfer(kind); setTarget(nextYm(period)); };
  const runXfer = async () => {
    if (!/^\d{4}-\d{2}$/.test(target)) { alert("Выберите месяц"); return; }
    if (xfer === "move" && !confirm(`Перенести план ${monthLabel(period).toLowerCase()} целиком в ${monthLabel(target).toLowerCase()}?\nСтарый месяц исчезнет из меню.`)) return;
    setBusy(true);
    const res = await planXfer(cabinetId, { action: xfer === "move" ? "move_month" : "copy_month", period, target });
    setBusy(false);
    if (!res.ok) { alert((xfer === "move" ? "Не перенеслось: " : "Не скопировалось: ") + res.error); return; }
    setXfer(null);
    if (xfer === "move") { router.push(planUrl(cabinetId, target, platform)); router.refresh(); return; }
    alert(copyReport(res.data));
    router.refresh(); // месяц назначения появится в левом меню
  };

  const created = !!data?.monthCreated;
  const hasRows = (data?.monthRows || 0) > 0;
  return (
    <main style={mainStyle}>
      <div style={{ marginBottom: 14 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>План продаж</h1>
        <p style={{ margin: "3px 0 0", color: C.muted, fontSize: 13 }}>
          План-факт по SKU · {mpLabel(platform)} · {period}
        </p>
      </div>

      <div style={{ display: "flex", gap: 12, alignItems: "flex-end", marginBottom: 14, flexWrap: "wrap" }}>
        <Field label="Платформа">
          <Seg>
            {PLATFORMS.map((o) => (
              <SegBtn key={o.v} active={platform === o.v} onClick={() => setPlatform(o.v)}>{o.l}</SegBtn>
            ))}
          </Seg>
        </Field>
        <Field label="Период (ГГГГ-ММ)">
          <input type="month" value={period} onChange={(e) => changePeriod(e.target.value)} style={inputStyle} />
        </Field>
        {data && (created
          ? <>
              <span style={{ fontSize: 13, color: C.pos, paddingBottom: 9 }}>✓ План на {monthLabel(period).toLowerCase()} создан</span>
              <button onClick={deleteMonth} disabled={busy}
                style={{ ...miniBtnStyle, padding: "8px 14px", color: C.neg, borderColor: soft("neg", 40), opacity: busy ? 0.5 : 1 }}>
                Удалить план месяца
              </button>
            </>
          : <button onClick={createMonth} disabled={busy} style={{ ...resetBtnStyle, opacity: busy ? 0.5 : 1 }}>
              Создать план на {monthLabel(period).toLowerCase()}
            </button>)}
        {hasRows && !xfer && <>
          <button onClick={() => openXfer("copy")} disabled={busy} style={{ ...miniBtnStyle, padding: "8px 14px" }}
            title="Копия всех товаров месяца (WB и Ozon) в другой месяц; уже стоящие там товары не трогаются">⧉ Скопировать план в…</button>
          <button onClick={() => openXfer("move")} disabled={busy} style={{ ...miniBtnStyle, padding: "8px 14px" }}
            title="Перенести весь план в другой месяц (переименовать месяц); месяц назначения должен быть пустым">↦ Перенести месяц…</button>
        </>}
        {xfer && (
          <div style={{ display: "flex", gap: 8, alignItems: "flex-end", padding: "6px 10px", border: `1px solid ${C.line}`, borderRadius: 8, background: C.surface }}>
            <Field label={xfer === "move" ? "Перенести в месяц" : "Скопировать в месяц"}>
              <input type="month" value={target} onChange={(e) => setTarget(e.target.value)} style={inputStyle} />
            </Field>
            <button onClick={runXfer} disabled={busy} style={{ ...resetBtnStyle, opacity: busy ? 0.5 : 1 }}>{xfer === "move" ? "Перенести" : "Скопировать"}</button>
            <button onClick={() => setXfer(null)} style={{ ...miniBtnStyle, padding: "8px 12px" }}>Отмена</button>
          </div>
        )}
      </div>

      {error ? <Centered>⚠️ Ошибка: {error}</Centered>
        : !data ? <Centered>Загрузка плана…</Centered>
        : <MonthPlan cabinetId={cabinetId} data={data} setData={setData} platform={platform} period={period}
            savingKey={savingKey} setSavingKey={setSavingKey} onChanged={onChanged} />}
    </main>
  );
}

export function PlanNewPage({ cabinetId, initialPlatform }) {
  return <PlanMonthView cabinetId={cabinetId} initialPlatform={initialPlatform} />;
}

export function PlanMonthPage({ cabinetId, period, initialPlatform }) {
  return <PlanMonthView key={period} cabinetId={cabinetId} routePeriod={period} initialPlatform={initialPlatform} />;
}

// =====================================================================
//  Квартал (/fin-plan/YYYY-QN): свод 3 месяцев (по месяцам и по товарам) + KPI-цели квартала.
// =====================================================================
export function PlanQuarterPage({ cabinetId, period, initialPlatform }) {
  const [platform, setPlatform] = usePlatform(cabinetId, period, initialPlatform);
  return (
    <main style={mainStyle}>
      <PlanHead title={`План продаж · ${quarterLabel(period)}`}
        subtitle={`Свод месячных планов ${quarterMonths(period).map(monthLabel).join(" · ")} · ${mpLabel(platform)}`}
        platform={platform} setPlatform={setPlatform} />
      <QuarterView cabinetId={cabinetId} quarter={period} platform={platform} />
    </main>
  );
}

// =====================================================================
//  Месячный план (редактируемый)
// =====================================================================
function MonthPlan({ cabinetId, data, setData, platform, period, savingKey, setSavingKey, onChanged }) {
  const items = data.items || [];

  // Сохранение одного поля (6 редактируемых: qty_plan, price_no_spp, drr_plan,
  // margin_plan_pct, buyout_rate_plan; revenue_plan — больше НЕ редактируемое,
  // онo расчётное = Продажи шт × Цена без СПП) → POST /api/plan.
  // ПОЛЯ В ДОЛЯХ (drr_plan, margin_plan_pct, buyout_rate_plan): в БД хранятся
  // как 0.09=9%, а NumCell для unit="%" отдаёт ПРОЦЕНТЫ (как видит пользователь,
  // напр. 9). Бэкенд (_toFraction) и оптимистичный локальный апдейт ждут ДОЛЮ.
  // Поэтому проценты → доля: rawValue/100. Без этого оптимистичный апдейт клал
  // бы 9 в drr_plan, и перерендер (value=×100) показывал 9×100=900% (баг).
  const PCT_FIELDS = new Set(["drr_plan", "margin_plan_pct", "buyout_rate_plan"]);
  const saveField = useCallback(async (row, field, rawValue) => {
    const key = `${row.id}-${field}`;
    setSavingKey(key);
    // Поля-доли: % → доля для локального состояния (согласовано с БД и фактом).
    const storeValue = (PCT_FIELDS.has(field) && rawValue != null)
      ? rawValue / 100
      : rawValue;
    // Оптимистичный апдейт: мгновенно меняем локально.
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((it) => {
          if (it.id !== row.id) return it;
          const next = { ...it, [field]: storeValue };
          // Пересчёт Суммы ₽ (правка 2026-06-26): Продажи шт × Цена без СПП.
          // Триггерится правкой любого из двух. Бэкенд делает то же (источник истины),
          // это лишь мгновенный отклик в UI.
          if (field === "qty_plan" || field === "price_no_spp") {
            const qty = next.qty_plan || 0;
            const price = next.price_no_spp;
            next.revenue_plan = (price != null && Number.isFinite(price)) ? r2(qty * price) : 0;
          }
              // Пересчёт производных (margin_plan_rub).
              if (field === "price_no_spp" || field === "qty_plan" || field === "margin_plan_pct") {
                next.margin_plan_rub = r2((next.revenue_plan || 0) * (next.margin_plan_pct || 0));
                if (next.margin_fact_rub != null) next.margin_fulfill = next.margin_plan_rub ? r4(next.margin_fact_rub / next.margin_plan_rub) : null;
              }
              // ДРР ₽ = Сумма × ДРР % (как на сервере) — иначе строка ИТОГО отставала бы до перезагрузки.
              if (field === "price_no_spp" || field === "qty_plan" || field === "drr_plan") {
                next.drr_plan_rub = r2((next.revenue_plan || 0) * (next.drr_plan || 0));
              }
              // Пересчёт ROI (план) — правка 2026-06-26: Пр ₽ / (Себест × Продажи шт).
              // Триггерится правкой себест/продаж/цены/маржи% (всё, что меняет число или знаменатель).
              if (field === "cost_plan" || field === "qty_plan" || field === "price_no_spp" || field === "margin_plan_pct") {
                const cost = next.cost_plan;
                const qty = next.qty_plan || 0;
                const costTotal = (cost != null && cost > 0 && qty > 0) ? cost * qty : null;
                next.cost_total_plan = costTotal != null ? r2(costTotal) : null;
                next.roi_plan = (costTotal != null && costTotal > 0 && next.margin_plan_rub != null)
                  ? r4(next.margin_plan_rub / costTotal)
                  : null;
              }
          // Пересчёт Заказов шт (правка 2026-06-26): продажи шт / % выкупа.
          // buyout_rate_plan в долях; null/≤0 → заказы = продажи (как 100% выкупа).
          if (field === "qty_plan" || field === "buyout_rate_plan") {
            const rate = next.buyout_rate_plan;
            const qty = next.qty_plan || 0;
            next.qty_orders_plan = (rate != null && rate > 0) ? Math.round(qty / rate) : qty;
          }
          // Пересчёт %выполнения при правке плана.
          if (field === "qty_plan" && next.qty_fact != null) {
            next.qty_fulfill = (rawValue || 0) > 0 ? r4(next.qty_fact / rawValue) : null;
          }
          if ((field === "price_no_spp" || field === "qty_plan") && next.revenue_fact != null) {
            next.revenue_fulfill = (next.revenue_plan || 0) > 0 ? r4(next.revenue_fact / next.revenue_plan) : null;
          }
          return next;
        }),
      };
    });
    try {
      const body = { ...row, [field]: storeValue };
      const r = await fetch(`/api/cabinets/${cabinetId}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        throw new Error(e.error || r.status);
      }
    } catch (e) {
      alert("Не сохранилось: " + e.message);
    } finally {
      setSavingKey(null);
    }
  }, [setSavingKey, setData]);

  // Утверждение строки.
  const approve = async (row) => {
    await fetch(`/api/cabinets/${cabinetId}/plan/approve?id=${row.id}`, { method: "POST" });
    setData((prev) => prev ? { ...prev, items: prev.items.map((it) => it.id === row.id ? { ...it, approved: 1 } : it) } : prev);
  };

  // Копия одной строки в другой месяц (товар уже есть там — пропуск, ничего не перезаписывается).
  const copyRow = async (row) => {
    const t = prompt(`Скопировать «${row.name || row.sku_label}» (${row.platform}) в месяц (ГГГГ-ММ):`, nextYm(period));
    if (t == null) return;
    const ym = t.trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) { alert("Месяц в формате ГГГГ-ММ, например 2027-01"); return; }
    const res = await planXfer(cabinetId, { action: "copy_row", id: row.id, target: ym });
    if (!res.ok) { alert("Не скопировалось: " + res.error); return; }
    alert(res.data.copied ? `Скопировано в ${monthLabel(ym).toLowerCase()}` : `Не скопировано: «${row.name || row.sku_label}» уже есть в плане ${monthLabel(ym).toLowerCase()}`);
    onChanged(); // месяц назначения появится в меню
  };

  // Удаление (архив).
  const remove = async (row) => {
    if (!confirm(`Удалить строку "${row.sku_label}"?`)) return;
    await fetch(`/api/cabinets/${cabinetId}/plan?id=${row.id}`, { method: "DELETE" });
    setData((prev) => prev ? { ...prev, items: prev.items.filter((it) => it.id !== row.id) } : prev);
    onChanged();
  };

  return (
    <>
      {/* KPI-сводка */}
      <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
        <Kpi label="SKU в плане" value={items.length} />
        <Kpi label="План выручки" value={money(items.reduce((s, i) => s + (i.revenue_plan || 0), 0))} />
        <Kpi label="План маржи" value={money(items.reduce((s, i) => s + (i.margin_plan_rub || 0), 0))} />
        <Kpi label="Факт выручки" value={money(items.reduce((s, i) => s + (i.revenue_fact || 0), 0))} />
        <Kpi label="План шт" value={num(items.reduce((s, i) => s + (i.qty_plan || 0), 0))} />
        <Kpi label="Факт шт" value={num(items.reduce((s, i) => s + (i.qty_fact || 0), 0))} />
      </div>

      <div style={{ overflowX: "auto", border: `1px solid ${C.line}`, borderRadius: 10, background: C.surface }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
          <thead>
            {/* Верхний ряд: Артикул | МП | ПЛАН (colspan=11) | ФАКТ (colspan=7) | %вып (colspan=2) | Действия */}
            <tr style={{ background: C.surfaceAlt, borderBottom: `1px solid ${C.line}` }}>
              <th rowSpan={2} style={{ ...thStyle, textAlign: "left", minWidth: 150, maxWidth: 170 }}>Артикул</th>
              <th rowSpan={2} style={{ ...thStyle, minWidth: 80 }}>Статус</th>
              <th colSpan={11} style={{ ...thStyle, borderBottom: `1px solid ${C.line}`, color: C.accent }}>ПЛАН</th>
              <th colSpan={7} style={{ ...thStyle, borderBottom: `1px solid ${C.line}`, color: C.blue }}>ФАКТ</th>
              <th rowSpan={2} style={{ ...thStyle, minWidth: 70 }}>%вып</th>
              <th rowSpan={2} style={{ ...thStyle, minWidth: 70 }}>Действия</th>
            </tr>
            {/* ПЛАН = Заказы шт | % выкупа | Продажи шт | Цена без СПП | Себест | Сумма ₽ | ДРР % | ДРР ₽ | Пр % | Пр ₽ | ROI */}
            <tr style={{ background: C.surfaceAlt, borderBottom: `1px solid ${C.line}` }}>
              <Th right>Заказы шт</Th><Th right>% выкупа</Th><Th right>Продажи шт</Th><Th right>Цена без СПП</Th><Th right>Себест</Th><Th right>Сумма ₽</Th><Th right>ДРР %</Th><Th right>ДРР ₽</Th><Th right>Пр %</Th><Th right>Пр ₽</Th><Th right>ROI</Th>
              <Th right>шт</Th><Th right>сумма ₽</Th><Th right>ДРР %</Th><Th right>ДРР ₽</Th><Th right>Пр %</Th><Th right>Пр ₽</Th><Th right>ROI</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id} style={{ borderBottom: `1px solid ${soft("line", 20)}` }}>
                {/* Артикул — композитная ячейка с фото */}
                <td style={{ padding: "8px", maxWidth: 170 }}>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <Thumb url={it.im_url} isNew={it.is_new} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 120 }} title={it.name || it.sku_label}>
                        {it.is_new && "🆕 "}{it.name || it.sku_label}
                      </div>
                      <div style={{ fontSize: 11, color: C.faint }}>
                        {platform === "ALL" && <b style={{ color: it.platform === "WB" ? C.pink : C.blue, marginRight: 4 }}>{mpLabel(it.platform)}</b>}
                        {it.article_code ? `${it.article_code} · ` : ""}
                        {it.skus?.length
                          ? `${it.platform === "OZON" ? "pid" : "nm"} ${it.skus.join(", ")}`
                          : (it.article_id ? "нет карточки" : "—")}
                        {it.category ? ` · ${it.category}` : ""}
                      </div>
                    </div>
                  </div>
                </td>
                {/* Статус строки (✓ утверждён / черновик / 🆕 новый SKU) */}
                <td style={{ padding: "8px" }}>
                  {it.is_new ? (
                    <Badge bg={`${soft("pink", 13)}`} color={C.pink}>🆕 старт {it.launch_date ? it.launch_date.slice(5, 10) : "—"}</Badge>
                  ) : it.approved ? (
                    <Badge bg={`${soft("pos", 13)}`} color={C.pos}>✓ утверждён</Badge>
                  ) : (
                    <Badge bg={`${soft("accent", 13)}`} color={C.accent}>черновик</Badge>
                  )}
                </td>
                {/* ПЛАН (11 колонок). Заказы шт/Сумма ₽/ROI — RO. Цена/Себест/Пр%/ДРР% — ✏️.
                    Сумма ₽ = Продажи шт × Цена без СПП. ROI = Пр ₽ / (Себест × Продажи шт). */}
                <Td right style={{ color: C.muted, fontVariantNumeric: "tabular-nums" }}>{num(it.qty_orders_plan)}</Td>
                <NumCell row={it} field="buyout_rate_plan" value={it.buyout_rate_plan != null ? it.buyout_rate_plan * 100 : null} onSave={saveField} savingKey={savingKey} unit="%" />
                <NumCell row={it} field="qty_plan" value={it.qty_plan} onSave={saveField} savingKey={savingKey} int />
                <NumCell row={it} field="price_no_spp" value={it.price_no_spp} onSave={saveField} savingKey={savingKey} />
                <NumCell row={it} field="cost_plan" value={it.cost_plan} onSave={saveField} savingKey={savingKey} />
                <Td right style={{ color: C.muted, fontVariantNumeric: "tabular-nums" }}>{money(it.revenue_plan)}</Td>
                <NumCell row={it} field="drr_plan" value={it.drr_plan != null ? it.drr_plan * 100 : 0} onSave={saveField} savingKey={savingKey} unit="%" />
                <Td right style={{ color: C.muted }}>{money(it.drr_plan_rub)}</Td>
                <NumCell row={it} field="margin_plan_pct" value={it.margin_plan_pct != null ? it.margin_plan_pct * 100 : 0} onSave={saveField} savingKey={savingKey} unit="%" />
                <Td right style={{ color: C.muted }}>{money(it.margin_plan_rub)}</Td>
                <Td right style={{ color: it.roi_plan != null && it.roi_plan < 0 ? C.neg : C.muted, fontWeight: 600 }}>{pct(it.roi_plan, 0)}</Td>
                {/* ФАКТ (7 колонок, все RO — серым). ROI факт = Пр факт ₽ / (Себест × Факт шт). */}
                <Td right muted>{it.is_new || it.is_waiting ? <span style={{ color: C.faint }}>—</span> : num(it.qty_fact)}</Td>
                <Td right muted>{it.is_new || it.is_waiting ? <span style={{ color: C.faint }}>—</span> : money(it.revenue_fact)}</Td>
                <Td right muted>{it.is_new || it.is_waiting ? <span style={{ color: C.faint }}>—</span> : pct(it.drr_fact)}</Td>
                <Td right muted>{it.is_new || it.is_waiting ? <span style={{ color: C.faint }}>—</span> : money(it.drr_fact_rub)}</Td>
                <Td right muted>{it.is_new || it.is_waiting ? <span style={{ color: C.faint }}>—</span> : pct(it.margin_fact_pct)}</Td>
                <Td right muted>{it.is_new || it.is_waiting ? <span style={{ color: C.faint }}>—</span> : money(it.margin_fact_rub)}</Td>
                <Td right style={{ color: it.roi_fact != null && it.roi_fact < 0 ? C.neg : C.muted, fontWeight: 600 }}>{it.is_new || it.is_waiting ? <span style={{ color: C.faint }}>—</span> : pct(it.roi_fact, 0)}</Td>
                {/* %вып */}
                <td style={{ padding: "8px", textAlign: "right", fontVariantNumeric: "tabular-nums", fontSize: 11.5 }}>
                  {it.is_new || it.is_waiting ? (
                    <span style={{ color: C.faint }}>—</span>
                  ) : (
                    <>
                      <div><span style={{ color: C.faint }}>шт </span><FulfillPct value={it.qty_fulfill} /></div>
                      <div><span style={{ color: C.faint }}>пр </span><FulfillPct value={it.margin_fulfill} /></div>
                    </>
                  )}
                </td>
                {/* Действия */}
                <td style={{ padding: "8px", display: "flex", gap: 4, alignItems: "center" }}>
                  {!it.approved && <button onClick={() => approve(it)} style={miniBtnStyle} title="Утвердить">✓</button>}
                  <button onClick={() => copyRow(it)} style={miniBtnStyle} title="Скопировать товар в другой месяц">⧉</button>
                  <button onClick={() => remove(it)} style={miniBtnStyle} title="Удалить">🗑</button>
                </td>
              </tr>
            ))}
            {items.length > 0 && <MonthTotalRow items={items} />}
            {items.length === 0 && (
              <tr><td colSpan={21} style={{ padding: 30, textAlign: "center", color: C.muted }}>
                Нет строк плана за {period} / {mpLabel(platform)}. Создайте через «+».
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      <NewPlanForm cabinetId={cabinetId} directory={data.directory || []} directoryBy={data.directoryBy} planned={items} period={period} platform={platform} onCreated={onChanged} />
    </>
  );
}

// Форма добавления SKU. Правило (решение владельца 16.11.2026): в план — только товары из
// «Справочника артикулов» (/supplier-articles). Ставится ВНУТРЕННИЙ АРТИКУЛ (модель): план строится
// на будущее, карточки WB/Ozon может ещё не быть — факт появится, когда её привяжут в справочнике.
// Сервер проверяет то же самое (lib/salesPlanDirectory.js).
function NewPlanForm({ cabinetId, directory: dirOne, directoryBy, planned: plannedAll, period, platform: viewPlatform, onCreated }) {
  const [open, setOpen] = useState(false);
  // В виде «Все» площадка выбирается в форме; справочник и «уже в плане» — по выбранной площадке.
  const [mp, setMp] = useState("WB");
  const platform = viewPlatform === "ALL" ? mp : viewPlatform;
  const directory = viewPlatform === "ALL" ? (directoryBy?.[platform] || []) : dirOne;
  const planned = (plannedAll || []).filter((it) => it.platform === platform);
  const [aid, setAid] = useState("");
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState(""); // цена без СПП (₽/шт); Сумма ₽ = qty × price
  const [cost, setCost] = useState("");   // планируемая себестоимость (₽/шт); для ROI
  const [buyout, setBuyout] = useState(""); // % выкупа (45 = 45 %); заказы = продажи ÷ выкуп
  const [drr, setDrr] = useState("");       // ДРР, % от суммы
  const [margin, setMargin] = useState(""); // прибыль, % от суммы

  // Уже стоящие в плане месяца модели (и модели, чья карточка стоит старой строкой) — не предлагаем.
  const takenArt = new Set((planned || []).filter((it) => it.article_id != null).map((it) => it.article_id));
  const takenSku = new Set((planned || []).filter((it) => it.article_id == null).flatMap((it) => it.skus || []));
  const options = directory.filter((d) => !takenArt.has(d.article_id) && !d.skus.some((x) => takenSku.has(x.sku)));
  const dirLink = dirLinkFor(cabinetId);

  const submit = async () => {
    const d = directory.find((x) => String(x.article_id) === aid);
    if (!d) { alert("Выберите товар из справочника"); return; }
    const err = await createPlanRow(cabinetId, { period, platform, d, qty, price, cost, buyout, drr, margin });
    if (err) { alert("Ошибка: " + err); return; }
    setOpen(false); setAid(""); setQty(""); setPrice(""); setCost(""); setBuyout(""); setDrr(""); setMargin("");
    onCreated();
  };

  if (!open) {
    return (
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 14 }}>
        <button onClick={() => setOpen(true)} disabled={!options.length && viewPlatform !== "ALL"}
          style={{ ...resetBtnStyle, opacity: options.length || viewPlatform === "ALL" ? 1 : 0.5, cursor: options.length || viewPlatform === "ALL" ? "pointer" : "default" }}>+ Добавить SKU</button>
        <span style={{ fontSize: 13, color: C.muted }}>
          {viewPlatform === "ALL"
            ? <>Внутренние артикулы из {dirLink}; площадка (WB или Ozon) выбирается в форме.</>
            : directory.length === 0
            ? <>В план ставятся внутренние артикулы из {dirLink} — там пока пусто.</>
            : options.length === 0
              ? <>Все товары из {dirLink} уже в плане месяца.</>
              : <>Внутренние артикулы из {dirLink}; карточку WB/Ozon можно привязать позже — факт подтянется сам.</>}
        </span>
      </div>
    );
  }
  return (
    <div style={{ marginTop: 14, padding: 14, border: `1px solid ${C.line}`, borderRadius: 10, background: C.surface }}>
      <div style={{ fontWeight: 700, marginBottom: 10 }}>Новый SKU в план {period} / {mpLabel(platform)}</div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        {viewPlatform === "ALL" && (
          <Field label="Площадка">
            <select value={mp} onChange={(e) => { setMp(e.target.value); setAid(""); }} style={inputStyle}>
              <option value="WB">WB</option>
              <option value="OZON">Ozon</option>
            </select>
          </Field>
        )}
        <Field label="Внутренний артикул">
          <select value={aid} onChange={(e) => setAid(e.target.value)} style={{ ...inputStyle, minWidth: 280 }}>
            <option value="">— выберите —</option>
            {options.map((d) => (
              <option key={d.article_id} value={String(d.article_id)}>{skuOptionLabel(d, platform)}</option>
            ))}
          </select>
        </Field>
        <Field label="Продажи шт"><input type="number" value={qty} onChange={(e) => setQty(e.target.value)} style={inputStyle} /></Field>
        <Field label="Цена без СПП ₽"><input type="number" value={price} onChange={(e) => setPrice(e.target.value)} style={inputStyle} /></Field>
        <Field label="Себест ₽/шт"><input type="number" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="плановая" style={inputStyle} /></Field>
        <Field label="% выкупа"><input type="number" value={buyout} onChange={(e) => setBuyout(e.target.value)} placeholder="напр. 45" style={{ ...inputStyle, width: 90 }} /></Field>
        <Field label="ДРР %"><input type="number" value={drr} onChange={(e) => setDrr(e.target.value)} placeholder="0" style={{ ...inputStyle, width: 90 }} /></Field>
        <Field label="Прибыль %"><input type="number" value={margin} onChange={(e) => setMargin(e.target.value)} placeholder="0" style={{ ...inputStyle, width: 90 }} /></Field>
        <button onClick={submit} style={{ ...miniBtnStyle, padding: "9px 18px", fontSize: 13 }}>Создать</button>
        <button onClick={() => setOpen(false)} style={{ ...miniBtnStyle, padding: "9px 14px", fontSize: 13 }}>Отмена</button>
      </div>
    </div>
  );
}

// Строка ИТОГО месяца: штуки и рубли — суммы; проценты — из сумм (не среднее по строкам);
// цена и себестоимость — средневзвешенные по штукам. Факт — только строки с фактом.
function MonthTotalRow({ items }) {
  const S = (f, rows = items) => rows.reduce((s, i) => s + (Number(i[f]) || 0), 0);
  const div = (a, b) => (b ? a / b : null);
  const qty = S("qty_plan"), orders = S("qty_orders_plan"), rev = S("revenue_plan");
  const drrRub = S("drr_plan_rub"), prRub = S("margin_plan_rub");
  const costRows = items.filter((i) => i.cost_total_plan != null);
  const costTotal = S("cost_total_plan", costRows), costQty = S("qty_plan", costRows);
  const priceRows = items.filter((i) => i.price_no_spp != null);
  // ROI итога — по строкам, где задана себестоимость (как в строке: без себеста ROI нет).
  const roi = div(S("margin_plan_rub", costRows), costTotal);
  const fRows = items.filter((i) => !i.is_new && !i.is_waiting && i.qty_fact != null);
  const fQty = S("qty_fact", fRows), fRev = S("revenue_fact", fRows), fAd = S("drr_fact_rub", fRows);
  const fPr = S("margin_fact_rub", fRows);
  const fCostRows = fRows.filter((i) => i.cost_fact_rub > 0);
  const fRoi = div(S("margin_fact_rub", fCostRows), S("cost_fact_rub", fCostRows));
  const hasFact = fRows.length > 0;
  const R = (v) => <td style={tdFootR}>{v}</td>;
  const dash = <span style={{ color: C.faint }}>—</span>;
  return (
    <tr style={{ background: C.surfaceAlt, borderTop: `2px solid ${C.line}` }}>
      <td style={tdFootL}>ИТОГО</td>
      <td style={tdFootR}>{items.length} SKU</td>
      {R(num(orders))}
      {R(pct(div(qty, orders)))}
      {R(num(qty))}
      {R(money(div(S("revenue_plan", priceRows), S("qty_plan", priceRows))))}
      {R(costQty ? money(costTotal / costQty) : dash)}
      {R(money(rev))}
      {R(pct(div(drrRub, rev)))}
      {R(money(drrRub))}
      {R(pct(div(prRub, rev)))}
      {R(<span style={{ color: prRub < 0 ? C.neg : C.ink }}>{money(prRub)}</span>)}
      {R(roi != null ? <span style={{ color: roi < 0 ? C.neg : C.ink }}>{pct(roi, 0)}</span> : dash)}
      {R(hasFact ? num(fQty) : dash)}
      {R(hasFact ? money(fRev) : dash)}
      {R(hasFact ? pct(div(fAd, fRev)) : dash)}
      {R(hasFact ? money(fAd) : dash)}
      {R(hasFact ? pct(div(fPr, fRev)) : dash)}
      {R(hasFact ? <span style={{ color: fPr < 0 ? C.neg : C.ink }}>{money(fPr)}</span> : dash)}
      {R(fRoi != null ? <span style={{ color: fRoi < 0 ? C.neg : C.ink }}>{pct(fRoi, 0)}</span> : dash)}
      <td style={{ ...tdFootR, fontSize: 11.5 }}>
        {hasFact ? <>
          <div><span style={{ color: C.faint, fontWeight: 400 }}>шт </span><FulfillPct value={div(fQty, qty)} /></div>
          <div><span style={{ color: C.faint, fontWeight: 400 }}>пр </span><FulfillPct value={div(fPr, prRub)} /></div>
        </> : dash}
      </td>
      <td style={tdFootR}></td>
    </tr>
  );
}

// Агрегат строк план-факта → { plan, fact } (сумма, ДРР %/₽, прибыль %/₽); % — из сумм.
function aggPlanFact(items) {
  const planRev = sum(items, "revenue_plan");
  const planAdRub = sum(items, "drr_plan_rub");
  const planProfitRub = sum(items, "margin_plan_rub");
  const factRev = sum(items, "revenue_fact");
  const factAdRub = sum(items, "ad_spend");
  const factProfitRub = sum(items, "margin_fact_rub");
  return {
    plan: { rev: planRev, drrPct: planRev > 0 ? planAdRub / planRev : null, drrRub: planAdRub,
            profitPct: planRev > 0 ? planProfitRub / planRev : null, profitRub: planProfitRub },
    fact: { rev: factRev, drrPct: factRev > 0 ? factAdRub / factRev : null, drrRub: factAdRub,
            profitPct: factRev > 0 ? factProfitRub / factRev : null, profitRub: factProfitRub },
  };
}

const RU0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const fmtMoney = (v) => (v == null || !Number.isFinite(v) ? "—" : RU0.format(v));
const fmtPct = (v) => (v == null || !Number.isFinite(v) ? "—" : (v * 100).toFixed(1) + "%");
const profitColor = (v) => ((v || 0) >= 0 ? C.pos : C.neg);
const fulfillColor = (v) => (v == null ? C.ink : v >= 100 ? C.pos : v >= 80 ? C.accent : C.neg);

// Свод квартала: план-факт трёх месяцев (по месяцам и по товарам) + KPI-цели квартала.
// Источник — тот же /plan/fact по каждому месяцу (строки только из справочника).
function QuarterView({ cabinetId, quarter, platform }) {
  const months = quarterMonths(quarter);
  const [byMonth, setByMonth] = useState(null); // { 'YYYY-MM': items[] }
  const [err, setErr] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setByMonth(null); setErr(null);
    Promise.all(months.map((mm) =>
      fetchPlanFact(cabinetId, mm, platform).then((d) => [mm, d.items || []])
    )).then((pairs) => { if (!cancelled) setByMonth(Object.fromEntries(pairs)); })
      .catch((e) => { if (!cancelled) setErr(String(e.message || e)); });
    return () => { cancelled = true; };
  }, [cabinetId, quarter, platform]);

  if (err) return <Centered>⚠️ {err}</Centered>;
  if (!byMonth) return <Centered>Загрузка {quarterLabel(quarter)}…</Centered>;

  const all = months.flatMap((mm) => byMonth[mm]);
  const total = aggPlanFact(all);
  const profitFulfill = total.plan.profitRub > 0 ? (total.fact.profitRub / total.plan.profitRub) * 100 : null;
  const revFulfill = total.plan.rev > 0 ? (total.fact.rev / total.plan.rev) * 100 : null;

  // Товары квартала: ключ — внутренний артикул, иначе артикул площадки, иначе имя.
  // В виде «Все» — товар × площадка (как в месяце: WB и Ozon отдельными строками).
  const skuKey = (it) => (platform === "ALL" ? it.platform + ":" : "") + (it.article_id != null ? `a:${it.article_id}`
    : String((it.platform === "OZON" ? it.product_id : it.nm_id) ?? it.sku_label));
  const skus = new Map();
  for (const mm of months) for (const it of byMonth[mm]) {
    const k = skuKey(it);
    if (!skus.has(k)) skus.set(k, { key: k, label: (platform === "ALL" ? `${mpLabel(it.platform)} · ` : "") + (it.name || it.sku_label), im: it.im_url, sku: it.article_code || (it.skus || []).join(", ") || null, byMonth: {} });
    skus.get(k).byMonth[mm] = [...(skus.get(k).byMonth[mm] || []), it];
  }
  const skuRows = [...skus.values()].map((r) => ({ ...r, total: aggPlanFact(months.flatMap((mm) => r.byMonth[mm] || [])) }))
    .sort((a, b) => b.total.plan.rev - a.total.plan.rev);

  const subtotal = { background: C.surfaceAlt, fontWeight: 700, borderTop: `1px solid ${C.line}` };
  const box = { overflowX: "auto", border: `1px solid ${C.line}`, borderRadius: 10, background: C.surface, marginBottom: 16 };
  const PFCells = ({ a, foot }) => {
    const td = foot ? tdFootR : null;
    const cell = (v, extra) => foot ? <td style={{ ...td, ...extra }}>{v}</td> : <Td right style={extra}>{v}</Td>;
    return (<>
      {cell(fmtMoney(a.plan.rev))}{cell(fmtPct(a.plan.drrPct), { color: C.muted })}{cell(fmtMoney(a.plan.drrRub), { color: C.muted })}
      {cell(fmtPct(a.plan.profitPct), { color: C.muted })}{cell(fmtMoney(a.plan.profitRub))}
      {cell(fmtMoney(a.fact.rev))}{cell(fmtPct(a.fact.drrPct), { color: C.muted })}{cell(fmtMoney(a.fact.drrRub), { color: C.muted })}
      {cell(fmtPct(a.fact.profitPct), { color: profitColor(a.fact.profitRub) })}
      {cell(fmtMoney(a.fact.profitRub), { color: profitColor(a.fact.profitRub), fontWeight: 700 })}
    </>);
  };
  const PFHead = ({ first }) => (
    <thead>
      <tr style={{ background: C.surfaceAlt, borderBottom: `1px solid ${C.line}` }}>
        <th rowSpan={2} style={{ ...thStyle, textAlign: "left", minWidth: 140 }}>{first}</th>
        <th colSpan={5} style={{ ...thStyle, borderBottom: `1px solid ${C.line}`, color: C.accent }}>ПЛАН</th>
        <th colSpan={5} style={{ ...thStyle, borderBottom: `1px solid ${C.line}`, color: C.blue }}>ФАКТ</th>
      </tr>
      <tr style={{ background: C.surfaceAlt, borderBottom: `1px solid ${C.line}` }}>
        <Th right>Сумма ₽</Th><Th right>ДРР %</Th><Th right>ДРР ₽</Th><Th right>Прибыль %</Th><Th right>Прибыль ₽</Th>
        <Th right>Сумма ₽</Th><Th right>ДРР %</Th><Th right>ДРР ₽</Th><Th right>Прибыль %</Th><Th right>Прибыль ₽</Th>
      </tr>
    </thead>
  );

  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
        <Kpi label="План выручки" value={money(total.plan.rev)} />
        <Kpi label="Факт выручки" value={money(total.fact.rev)} />
        <Kpi label="%вып выручки" value={revFulfill == null ? "—" : revFulfill.toFixed(0) + "%"} color={fulfillColor(revFulfill)} />
        <Kpi label="План прибыли" value={money(total.plan.profitRub)} />
        <Kpi label="Факт прибыли" value={money(total.fact.profitRub)} color={profitColor(total.fact.profitRub)} />
        <Kpi label="%вып прибыли" value={profitFulfill == null ? "—" : profitFulfill.toFixed(0) + "%"} color={fulfillColor(profitFulfill)} />
      </div>

      <div style={{ fontWeight: 700, margin: "4px 0 8px" }}>По месяцам</div>
      <div style={box}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
          <PFHead first="Месяц" />
          <tbody>
            {months.map((mm) => (
              <tr key={mm} style={{ borderBottom: `1px solid ${soft("line", 13)}` }}>
                <Td left>
                  {byMonth[mm].length
                    ? <a href={planUrl(cabinetId, mm, platform)} style={{ color: C.accent }}>{monthLabel(mm)}</a>
                    : <span style={{ color: C.muted }}>{monthLabel(mm)} · плана нет</span>}
                </Td>
                <PFCells a={aggPlanFact(byMonth[mm])} />
              </tr>
            ))}
            <tr style={subtotal}>
              <td style={tdFootL}>ИТОГО {quarterLabel(quarter)}</td>
              <PFCells a={total} foot />
            </tr>
          </tbody>
        </table>
      </div>

      <div style={{ fontWeight: 700, margin: "4px 0 8px" }}>По товарам</div>
      <div style={box}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
          <thead>
            <tr style={{ background: C.surfaceAlt, borderBottom: `1px solid ${C.line}` }}>
              <th rowSpan={2} style={{ ...thStyle, textAlign: "left", minWidth: 220 }}>Товар</th>
              {months.map((mm) => <th key={mm} colSpan={2} style={{ ...thStyle, borderBottom: `1px solid ${C.line}` }}>{monthLabel(mm)}</th>)}
              <th colSpan={5} style={{ ...thStyle, borderBottom: `1px solid ${C.line}`, color: C.accent }}>КВАРТАЛ</th>
            </tr>
            <tr style={{ background: C.surfaceAlt, borderBottom: `1px solid ${C.line}` }}>
              {months.map((mm) => <FragmentByKey key={mm}><Th right>План ₽</Th><Th right>Факт ₽</Th></FragmentByKey>)}
              <Th right>План ₽</Th><Th right>Факт ₽</Th><Th right>%вып</Th><Th right>Прибыль план</Th><Th right>Прибыль факт</Th>
            </tr>
          </thead>
          <tbody>
            {skuRows.map((r) => {
              const f = r.total.plan.rev > 0 ? (r.total.fact.rev / r.total.plan.rev) * 100 : null;
              return (
                <tr key={r.key} style={{ borderBottom: `1px solid ${soft("line", 13)}` }}>
                  <Td left>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <Thumb url={r.im} />
                      <div><div style={{ fontWeight: 600 }}>{r.label}</div><div style={{ fontSize: 11, color: C.muted }}>{r.sku ?? ""}</div></div>
                    </div>
                  </Td>
                  {months.map((mm) => {
                    const a = aggPlanFact(r.byMonth[mm] || []);
                    const has = (r.byMonth[mm] || []).length > 0;
                    return (
                      <FragmentByKey key={mm}>
                        <Td right muted={!has}>{has ? fmtMoney(a.plan.rev) : "—"}</Td>
                        <Td right muted={!has}>{has ? fmtMoney(a.fact.rev) : "—"}</Td>
                      </FragmentByKey>
                    );
                  })}
                  <Td right style={{ fontWeight: 700 }}>{fmtMoney(r.total.plan.rev)}</Td>
                  <Td right style={{ fontWeight: 700 }}>{fmtMoney(r.total.fact.rev)}</Td>
                  <Td right style={{ color: fulfillColor(f), fontWeight: 700 }}>{f == null ? "—" : f.toFixed(0) + "%"}</Td>
                  <Td right>{fmtMoney(r.total.plan.profitRub)}</Td>
                  <Td right style={{ color: profitColor(r.total.fact.profitRub), fontWeight: 700 }}>{fmtMoney(r.total.fact.profitRub)}</Td>
                </tr>
              );
            })}
            {skuRows.length === 0 && (
              <tr><td colSpan={1 + months.length * 2 + 5} style={{ padding: 30, textAlign: "center", color: C.muted }}>
                На {quarterLabel(quarter)} / {mpLabel(platform)} месячных планов нет. Создайте их в «Новый план» слева.
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {platform === "ALL"
        ? <div style={{ fontSize: 13, color: C.muted, marginTop: 8 }}>KPI-цели квартала задаются по площадке — переключитесь на WB или Ozon.</div>
        : <KpiTargetsEditor cabinetId={cabinetId} targetPeriod={quarter} platform={platform} />}
    </>
  );
}

// Хелпер: Fragment с key (чтобы React не ругался на map внутри tbody).
function FragmentByKey({ children }) {
  return <>{children}</>;
}

// Сумма поля по items (с защитой от null).
function sum(items, field) {
  let s = 0;
  for (const it of items) {
    const v = Number(it[field]);
    if (Number.isFinite(v)) s += v;
  }
  return s;
}

// Редактор KPI-целей (plan_targets).
function KpiTargetsEditor({ cabinetId, targetPeriod, platform }) {
  const [targets, setTargets] = useState(null);
  const [editing, setEditing] = useState(null);

  const loadTargets = () => {
    fetch(`/api/cabinets/${cabinetId}/plan/targets?period=${targetPeriod}&platform=${platform}`)
      .then((r) => r.json())
      .then((d) => setTargets(d.items?.[0] || null));
  };
  useEffect(loadTargets, [targetPeriod, platform]);

  const saveTarget = async (field, val) => {
    const body = { target_period: targetPeriod, platform, [field]: val };
    if (targets) {
      body.revenue_target = targets.revenue_target;
      body.margin_target_pct = targets.margin_target_pct;
      body.profit_target = targets.profit_target;
      body.drr_target = targets.drr_target;
    }
    body[field] = val;
    await fetch(`/api/cabinets/${cabinetId}/plan/targets`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setEditing(null);
    loadTargets();
  };

  return (
    <div style={{ padding: 14, border: `1px solid ${C.line}`, borderRadius: 10, background: C.surface }}>
      <div style={{ fontWeight: 700, marginBottom: 10 }}>
        KPI-цели {targetPeriod} / {platform}
      </div>
      {!targets && <div style={{ color: C.muted, fontSize: 12 }}>Цели не заданы. Заполните поля.</div>}
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
        <TargetField label="Выручка ₽" value={targets?.revenue_target} onSave={(v) => saveTarget("revenue_target", v)} editing={editing} setEditing={setEditing} field="revenue_target" />
        <TargetField label="Маржа %" value={targets?.margin_target_pct != null ? targets.margin_target_pct * 100 : null} onSave={(v) => saveTarget("margin_target_pct", v)} editing={editing} setEditing={setEditing} field="margin_target_pct" unit="%" />
        <TargetField label="Прибыль ₽" value={targets?.profit_target} onSave={(v) => saveTarget("profit_target", v)} editing={editing} setEditing={setEditing} field="profit_target" />
        <TargetField label="ДРР %" value={targets?.drr_target != null ? targets.drr_target * 100 : null} onSave={(v) => saveTarget("drr_target", v)} editing={editing} setEditing={setEditing} field="drr_target" unit="%" />
      </div>
    </div>
  );
}

function TargetField({ label, value, onSave, editing, setEditing, field, unit }) {
  const [draft, setDraft] = useState("");
  const isEditing = editing === field;
  return (
    <Field label={label}>
      {isEditing ? (
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <input
            autoFocus
            type="number"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") onSave(Number(draft)); if (e.key === "Escape") setEditing(null); }}
            style={{ ...inputStyle, width: 110 }}
          />
          <button onClick={() => onSave(Number(draft))} style={miniBtnStyle}>✓</button>
        </div>
      ) : (
        <button onClick={() => { setDraft(value ?? ""); setEditing(field); }} style={{ ...inputStyle, cursor: "pointer", textAlign: "right", width: 130 }}>
          {value == null ? "—" : unit === "%" ? (Number(value)).toFixed(1) + "%" : new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(value)}
        </button>
      )}
    </Field>
  );
}

// =====================================================================
//  Инлайн-редактируемая ячейка. Поля: qty_plan (int), price_no_spp,
//  cost_plan, drr_plan/margin_plan_pct/buyout_rate_plan (unit="%",
//  value уже в ПРОЦЕНТАХ — компонент умножение не делает).
//  Конверсия % → доля для локального стейта делается в saveField (PCT_FIELDS).
// =====================================================================
function NumCell({ row, field, value, onSave, savingKey, int, unit }) {
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(false);

  useEffect(() => { setText(String(value ?? "")); }, [value]);

  const commit = () => {
    setEditing(false);
    let n = int ? parseInt(text) : parseFloat(text);
    if (!Number.isFinite(n)) { setText(String(value ?? "")); return; }
    if (n === value) return;
    onSave(row, field, n);
  };

  const key = `${row.id}-${field}`;
  const saving = savingKey === key;

  if (editing) {
    return (
      <td style={{ padding: "4px 8px" }}>
        <input
          autoFocus
          type="number"
          step={int ? 1 : "any"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") { setText(String(value ?? "")); setEditing(false); } }}
          style={{ ...inputStyle, width: 80, padding: "4px 6px" }}
        />
      </td>
    );
  }
  return (
    <td style={{ padding: "8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
      <button
        onClick={() => setEditing(true)}
        style={{ background: "transparent", border: "none", cursor: "pointer", color: C.ink, fontFamily: "inherit", fontSize: 12.5, fontVariantNumeric: "tabular-nums", padding: 0 }}
        title="Кликни чтобы править"
      >
        {value == null ? <span style={{ color: C.faint }}>—</span> : (int ? num(value) : unit === "%" ? r2(value) + "%" : new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(value))}
        {saving ? " ⏳" : ""}
      </button>
    </td>
  );
}

function FulfillPct({ value }) {
  if (value == null) return <span style={{ color: C.faint }}>—</span>;
  const p = value * 100;
  const color = p >= 100 ? C.pos : p >= 80 ? C.accent : C.neg;
  return <span style={{ color, fontWeight: 600 }}>{p.toFixed(0)}%</span>;
}

// =====================================================================
//  Хелперы UI
// =====================================================================
const thStyle = { padding: "10px 8px", fontSize: 11, color: C.muted, textTransform: "uppercase", fontWeight: 600, whiteSpace: "nowrap", textAlign: "center" };
function Th({ children, right }) {
  return <th style={{ ...thStyle, textAlign: right ? "right" : "left" }}>{children}</th>;
}
function Td({ children, right, left, muted, style }) {
  return <td style={{ padding: "8px 8px", fontSize: 12.5, whiteSpace: "nowrap", textAlign: right ? "right" : left ? "left" : "center", fontVariantNumeric: right ? "tabular-nums" : "normal", color: muted ? C.muted : undefined, ...style }}>{children}</td>;
}
const tdFootL = { padding: "10px 8px", fontSize: 12.5, fontWeight: 800, color: C.ink, textAlign: "left", whiteSpace: "nowrap" };
const tdFootR = { padding: "10px 8px", fontSize: 12.5, fontWeight: 800, color: C.ink, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };

function Kpi({ label, value, color }) {
  return (
    <div style={{ padding: "12px 16px", borderRadius: 10, background: C.surface, border: `1px solid ${C.line}`, minWidth: 130 }}>
      <div style={{ fontSize: 10, color: C.faint, textTransform: "uppercase", letterSpacing: 0.4, fontWeight: 600, marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 800, color: color || C.ink, fontVariantNumeric: "tabular-nums" }}>{value}</div>
    </div>
  );
}

function Badge({ bg, color, children }) {
  return <span style={{ padding: "2px 8px", borderRadius: 6, fontSize: 11, fontWeight: 700, background: bg, color, whiteSpace: "nowrap" }}>{children}</span>;
}

function Seg({ children }) {
  return <div style={{ display: "inline-flex", border: `1px solid ${C.line}`, borderRadius: 9, overflow: "hidden" }}>{children}</div>;
}
function SegBtn({ active, onClick, children }) {
  return <button onClick={onClick} style={{ padding: "8px 14px", cursor: "pointer", fontSize: 13, fontWeight: 600, border: "none", background: active ? C.accent : C.surfaceAlt, color: active ? "var(--accentInk)" : C.ink, fontFamily: "inherit" }}>{children}</button>;
}
function Field({ label, children }) {
  return (
    <label style={{ display: "inline-flex", flexDirection: "column", gap: 3 }}>
      <span style={{ fontSize: 10, color: C.faint, textTransform: "uppercase", letterSpacing: 0.4, fontWeight: 600 }}>{label}</span>
      <div style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>{children}</div>
    </label>
  );
}
const inputStyle = { padding: "7px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surfaceAlt, color: C.ink, fontSize: 13, fontFamily: "inherit" };
const resetBtnStyle = { padding: "8px 16px", borderRadius: 8, cursor: "pointer", fontSize: 13, fontWeight: 700, border: `1px solid ${C.accent}`, background: C.accent, color: "var(--accentInk)", fontFamily: "inherit" };
const miniBtnStyle = { padding: "4px 8px", borderRadius: 6, cursor: "pointer", fontSize: 13, fontWeight: 600, border: `1px solid ${C.line}`, background: C.surfaceAlt, color: C.ink, fontFamily: "inherit" };

function Centered({ children }) {
  return <div style={{ minHeight: "80vh", display: "grid", placeItems: "center", color: C.muted, fontFamily: FONT, background: C.bg, padding: 20, textAlign: "center" }}>{children}</div>;
}

// Мини-фото товара для композитной ячейки (как на /products/orders).
function Thumb({ url, isNew }) {
  const [err, setErr] = useState(false);
  // Фото есть (у модели без карточки — фото из «Справочника артикулов») — показываем его;
  // значок 🆕 — только когда фото нет (метка «🆕» и так стоит перед названием).
  if (isNew && (!url || err)) {
    return (
      <div style={{ width: 36, height: 36, borderRadius: 6, flexShrink: 0, background: `${soft("pink", 13)}`, border: `1px solid ${soft("pink", 33)}`, display: "grid", placeItems: "center", color: C.pink, fontSize: 16 }}>🆕</div>
    );
  }
  if (!url || err) {
    return (
      <div style={{ width: 36, height: 36, borderRadius: 6, flexShrink: 0, background: C.surfaceAlt, border: `1px solid ${C.line}`, display: "grid", placeItems: "center", color: C.faint, fontSize: 14 }}>🖼</div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" width={36} height={36} onError={() => setErr(true)} style={{ width: 36, height: 36, objectFit: "cover", borderRadius: 6, flexShrink: 0, border: `1px solid ${C.line}` }} />
  );
}
