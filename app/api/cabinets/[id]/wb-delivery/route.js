// /api/cabinets/[id]/wb-delivery — карта доставки WB: обещанный витриной срок доставки по 12 точкам
// × товары × размеры (снимок сборщика wb_delivery_probe, таймер 04:30) + факт «заказ → выкуп» по ФО.
// GET ?date=YYYY-MM-DD (битая/нет снимка → последний) &nm=<nm_id> &size=<размер>
// &from=&to= (снимки «было → стало», битые → по умолчанию) → loadWbDelivery.
// Все роли, только чтение. Расчёт — lib/wbDelivery.js, данные — lib/wbDeliveryData.js.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { loadWbDelivery } from "@/lib/wbDeliveryData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withCabinet(async (req, { params }) => {
  const cabinetId = Number(params.id);
  try {
    const qp = new URL(req.url).searchParams;
    const data = await loadWbDelivery(cabinetId, { date: qp.get("date"), nmId: qp.get("nm"), size: qp.get("size"),
      cmpFrom: qp.get("from"), cmpTo: qp.get("to") });
    return NextResponse.json(data);
  } catch (e) {
    console.error("wb-delivery GET:", e);
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
});
