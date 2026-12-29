// /api/cabinets/[id]/money-split — «Распределение денег» (28.12.2026): выплаты МП по конвертам. Только владелец.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { loadMoneySplit, distributePayout, undoPayout, addSpend, deleteSpend } from "@/lib/moneySplitData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const mskToday = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);

export const GET = withCabinet(async (req, { cabinet }) => NextResponse.json(
  await loadMoneySplit({ cabinetId: cabinet.cabinet_id, shopTax: cabinet.shopTax, today: mskToday() })), { requireRole: "owner" });

export const POST = withCabinet(async (req, { cabinet, session }) => {
  const b = await req.json();
  const ctx = { cabinetId: cabinet.cabinet_id, shopTax: cabinet.shopTax, today: mskToday(), userId: session.user_id };
  try {
    switch (b.action) {
      case "distribute": await distributePayout(b, ctx); break;
      case "undo": await undoPayout(b.ref); break;
      case "spend": return NextResponse.json({ ok: true, id: await addSpend(b, ctx) });
      case "spend_delete": await deleteSpend(b.id); break;
      default: return NextResponse.json({ error: `неизвестное действие: ${b.action}` }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e.status) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e; // 500 → withCabinet откатывает транзакцию
  }
}, { requireRole: "owner" });
