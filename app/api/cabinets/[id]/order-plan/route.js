// /api/cabinets/[id]/order-plan — «План заказов» (20.11.2026): модели справочника × даты заказов с шагом N дней,
// в ячейке — сколько заказать, чтобы к приезду хватило на спрос окна + запас. Расчёт — lib/orderPlan.js, данные —
// lib/orderPlanData.js (спрос = план продаж, остаток = МП + свой склад + ФФ «пришло − ушло на МП», поступления =
// заказы и партии плана). Спека docs/superpowers/specs/2026-11-20-order-plan-design.md.
// GET — все члены кабинета; lastSupplier (сырое имя поставщика) вырезается из ответа для ЛЮБОЙ роли, несопоставленное
// маскирует loadOrderPlanInput (loadPrivacy по роли). POST `place` — только владелец: партии плана по размерам ячейки
// через общий шаг createPlanBatch (как production-plan `create`). Заказы, справочник, ДДС не трогает.
// scenario=year (GET-параметр / поле POST) — вторая страница /order-plan-year: спрос «2027 год как 1-й квартал»
// (yearScenarioDemand в lib/orderPlan.js); остальное — тот же расчёт.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { todayMsk, addDays } from "@/lib/purchaseItems.js";
import { buildOrderPlan, parseOrderPlanParams } from "@/lib/orderPlan.js";
import { loadOrderPlanInput } from "@/lib/orderPlanData.js";
import { createPlanBatch } from "@/lib/productionPlanData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });
const ddmmyyyy = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

const scenarioOf = (v) => (v === "year" ? "year" : null);

async function compute(params, today, role, scenario) {
  const { models, unmatched } = await loadOrderPlanInput({ today, role, scenario });
  return buildOrderPlan({ models, params, today, unmatched });
}

export const GET = withCabinet(async (req, { cabinet }) => {
  const today = todayMsk();
  const sp = new URL(req.url).searchParams;
  const params = parseOrderPlanParams(sp, today);
  const scenario = scenarioOf(sp.get("scenario"));
  const plan = await compute(params, today, cabinet.role, scenario);
  // Поставщик последнего заказа нужен только кнопке владельца на сервере — в ответ не идёт никому.
  for (const r of plan.rows) delete r.lastSupplier;
  return NextResponse.json({ ok: true, params, scenario, slots: plan.slots, rows: plan.rows, totals: plan.totals,
    unmatched: plan.unmatched, today, role: cabinet.role });
});

// { action:'place', scenario?, articleId, orderDt, rows:[{variant, qty}], cadence?, prodDays?, deliveryDays?, safetyDays?, firstOrder? }
export const POST = withCabinet(async (req, { session, cabinet }) => {
  const b = await req.json().catch(() => ({}));
  if (b?.action !== "place") return bad("unknown action");
  // Партии плана (товар и поставщик) ведут только владельцы — как production-plan `create` (решение 16.11.2026).
  if (cabinet.role !== "owner") return bad("партии плана ведут владельцы", 403);

  const rows = Array.isArray(b.rows) ? b.rows : [];
  for (const r of rows) {
    const q = Number(r?.qty);
    if (!Number.isInteger(q) || q < 1) return bad("количество — целое число от 1");
  }
  if (rows.reduce((s, r) => s + Number(r.qty), 0) <= 0) return bad("нечего ставить: количество 0");

  const today = todayMsk();
  const params = parseOrderPlanParams(b, today);
  const plan = await compute(params, today, "owner", scenarioOf(b.scenario));
  const articleId = Number(b.articleId);
  const row = plan.rows.find((r) => r.articleId === articleId);
  if (!row) return bad("модель не найдена в плане");
  if (!plan.slots.some((s) => s.orderDt === b.orderDt)) return bad("нет такой даты заказа в плане");

  const prod_dt = addDays(b.orderDt, params.prodDays);
  const delivery_dt = addDays(prod_dt, params.deliveryDays);
  const r = await createPlanBatch({
    label: row.code, supplier: row.lastSupplier || null, note: `План заказов, заказ ≈ ${ddmmyyyy(b.orderDt)}`,
    prod_dt, delivery_dt, rows: rows.map((x) => ({ variant: x.variant || null, qty: Number(x.qty) })),
  }, session?.user_id);
  return r.ok ? NextResponse.json({ ok: true, ids: r.ids }) : bad(r.error);
}, { requireRole: "manager" });
