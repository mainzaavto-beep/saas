// /api/cabinets/[id]/suppliers — справочник поставщиков (16.11.2026, миграция 084). ТОЛЬКО владелец на каждом методе:
// настоящие имена и контакты фабрик (решение владельца: сотрудники не должны увести поставщика). Остальным страницам
// сервер отдаёт условное имя — lib/supplierPrivacy.js. Правила — lib/suppliers.js, БД — lib/suppliersData.js.
// Спека docs/superpowers/specs/2026-11-16-suppliers-directory-design.md.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { validateSupplierInput } from "@/lib/suppliers.js";
import {
  listSuppliers, loadSupplier, supplierProducts, createSupplier, updateSupplier, deleteSupplier, mergeSuppliers,
  supplierConflict, liveOrdersOf,
} from "@/lib/suppliersData.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });
const ok = (extra = {}) => NextResponse.json({ ok: true, ...extra });
const posId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

export const GET = withCabinet(async (req) => {
  const id = posId(new URL(req.url).searchParams.get("id"));
  if (id) {
    const s = await loadSupplier(id);
    if (!s) return bad("поставщик не найден", 404);
    return NextResponse.json({ ok: true, supplier: s, ...(await supplierProducts(id)) });
  }
  return NextResponse.json({ ok: true, items: await listSuppliers() });
}, { requireRole: "owner" });

export const POST = withCabinet(async (req) => {
  const b = await req.json().catch(() => ({}));
  const action = b?.action;

  if (action === "create") {
    const v = validateSupplierInput(b);
    if (!v.ok) return bad(v.error);
    const c = await supplierConflict(v.value);
    if (c) return bad(c);
    return ok({ id: await createSupplier(v.value) });
  }

  if (action === "merge") {
    const from = posId(b.from_id), to = posId(b.to_id);
    if (!from || !to || from === to) return bad("выберите двух разных поставщиков");
    const a = await loadSupplier(from, { lock: true }), t = await loadSupplier(to, { lock: true });
    if (!a || !t) return bad("поставщик не найден", 404);
    await mergeSuppliers(from, t);
    return ok();
  }

  const id = posId(b?.id);
  if (!id) return bad("id required");
  const cur = await loadSupplier(id, { lock: true });
  if (!cur) return bad("поставщик не найден", 404);

  if (action === "update") {
    const pick = (k) => (b[k] === undefined ? cur[k] : b[k]);
    const v = validateSupplierInput(Object.fromEntries(
      ["name", "alias", "contact_person", "phone", "wechat", "cargo_address", "note"].map((k) => [k, pick(k)])));
    if (!v.ok) return bad(v.error);
    const c = await supplierConflict({ name: v.value.name, alias: v.value.alias || cur.alias }, id);
    if (c) return bad(c);
    await updateSupplier(id, v.value, cur);
    return ok();
  }

  if (action === "delete") {
    const n = await liveOrdersOf(id);
    if (n > 0) return bad(`у поставщика ${n} заказ(ов) — сначала объедините его с другим`);
    await deleteSupplier(id);
    return ok();
  }

  return bad("unknown action");
}, { requireRole: "owner" });
