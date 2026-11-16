// /api/cabinets/[id]/purchase-items — «Товары в закупке» (15.11.2026, миграция 078): позиции всех живых
// заказов одним списком со статусом, ориентировочными датами и колонками недель. Только чтение: этап и даты
// позиции правятся прежним роутом purchase-orders (line_update). Расчёт — lib/purchaseItems.js.
// Контакт поставщика и документы заказа сюда не попадают (owner-only, см. purchase-orders).
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { loadAllBundles } from "@/lib/purchaseOrdersData.js";
import { loadDirectory } from "@/lib/purchaseItemsData.js";
import { buildItems, todayMsk } from "@/lib/purchaseItems.js";
import { loadPrivacy } from "@/lib/suppliersData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withCabinet(async (req, { cabinet }) => {
  const bundles = await loadAllBundles();
  const directory = await loadDirectory();
  const { rows: raw, weeks, totals, today } = buildItems(bundles, { today: todayMsk(), directory });
  // Поставщик и текст позиции — тайна владельца: остальным условное имя и модель (lib/supplierPrivacy.js).
  const ctx = await loadPrivacy(cabinet.role, { directory });
  const rows = raw.map(ctx.entry);
  const suppliers = [...new Set(rows.map((r) => r.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  return NextResponse.json({ ok: true, rows, weeks, totals, today, suppliers, role: cabinet.role });
});
