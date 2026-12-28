// /api/cabinets/[id]/day-forecast — «Прогноз прибыли сегодня» (Главная, 25.12.2026).
// GET ?day=today|yesterday (по умолчанию today) → { today, day, generatedAt, platforms: { wb, ozon }: { orders, cancelled, noHistory, ordersRub, raw, tax, ads,
//   profit, revenue, margin (%), sd, items[], calibration, lastOrderAt }, total }.
// Расчёт — lib/dayForecast.js (метод и окна — в шапке), данные — lib/dayForecastData.js. GET за сегодня
// перезаписывает снимок дня (tenant.day_profit_forecast, миграция 098) — для самопроверки через 21 день; за вчера — только чтение.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { loadDayForecast } from "@/lib/dayForecastData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withCabinet(async (req, { cabinet }) => {
  try {
    const marketplaces = Object.keys(cabinet.shop_names || {}).filter((m) => m === "wb" || m === "ozon");
    const day = new URL(req.url).searchParams.get("day") || "today";
    return NextResponse.json(await loadDayForecast({ shopTax: cabinet.shopTax || {}, marketplaces, day }));
  } catch (e) {
    console.error("day-forecast GET:", e);
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
});
