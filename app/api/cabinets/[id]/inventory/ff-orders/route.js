// /api/cabinets/[id]/inventory/ff-orders — «На ФФ из закупок ≈» (02.12.2026, спека
// docs/superpowers/specs/2026-12-02-ff-stock-from-receipts-design.md; двухэтапное списание 21.12.2026 —
// docs/superpowers/specs/2026-12-21-ff-two-stage-writeoff-design.md).
// GET (все члены кабинета) → { models: [{articleId, code, name, photo, hasCards, accepted, transit, toWb, toOzon, shortage,
//   ff, sizes[]}], totals, unmatched[], supplies: { list[], cancelledHidden } }.
// POST {action:'ship'|'unship', platform:'wb'|'ozon', supplyId} — ручная отметка «Отгружено» (owner/manager).
// Принятое без модели (unmatched) — названия через маску поставщиков (loadPrivacy): сотруднику без кодов фабрики.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { loadDirectory } from "@/lib/purchaseItemsData.js";
import { loadPrivacy } from "@/lib/suppliersData.js";
import { loadFfFromOrders, setSupplyShipped } from "@/lib/ffFromOrdersData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withCabinet(async (req, { cabinet }) => {
  const directory = await loadDirectory();
  const ctx = await loadPrivacy(cabinet.role, { directory });
  return NextResponse.json({ ...(await loadFfFromOrders({ directory, ctx })), role: cabinet.role });
});

export const POST = withCabinet(async (req, { session }) => {
  const b = await req.json().catch(() => ({}));
  if (b?.action !== "ship" && b?.action !== "unship") return NextResponse.json({ error: "неизвестное действие" }, { status: 400 });
  const r = await setSupplyShipped({ platform: b.platform, supplyId: b.supplyId, shipped: b.action === "ship", userId: session?.user_id });
  if (r.error) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json({ ok: true });
}, { requireRole: "manager" });
