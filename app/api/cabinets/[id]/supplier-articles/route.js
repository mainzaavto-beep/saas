// /api/cabinets/[id]/supplier-articles — справочник моделей (16.11.2026, миграции 078/082). Главная строка —
// внутренний артикул продавца (модель, размеры внутри); к нему — названия/артикулы у поставщиков (несколько
// поставщиков), карточки WB/Ozon (несколько на каждой площадке) и фото. По справочнику «Товары в закупке», план,
// график денег и «Потребность» собирают позиции заказов в один товар. Пишет только свои таблицы (+ перенос
// сохранённого под старым ключом товара — carryOverLabelData). Правила — lib/purchaseItems.js, БД —
// lib/purchaseItemsData.js. Спека docs/superpowers/specs/2026-11-16-internal-articles-directory-design.md.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { tenantQuery } from "@/lib/db.js";
import { loadAllBundles } from "@/lib/purchaseOrdersData.js";
import { loadDirectory, carryOverLabelData } from "@/lib/purchaseItemsData.js";
import { normLabel, directoryUsage, directoryConflict, validateArticleInput, validateAliasInput, validateLinkInput } from "@/lib/purchaseItems.js";
import { validatePhotoInput, validateFullPhoto } from "@/lib/productionPlan.js";
import { ensureSupplierId } from "@/lib/suppliersData.js";
import { staffConflict } from "@/lib/supplierPrivacy.js";
import { buildItems, todayMsk } from "@/lib/purchaseItems.js";
import { buildNovelties } from "@/lib/novelty.js";
import { loadRounds, insertRound, setDevStarted } from "@/lib/noveltyData.js";
import { directorySizeUsage, buildSupplierArticlesXlsx } from "@/lib/supplierArticlesXlsx.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });
const ok = (extra = {}) => NextResponse.json({ ok: true, ...extra });
const posId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

export const GET = withCabinet(async (req, { cabinet }) => {
  // ?photo=<id> — крупное фото одной модели для просмотра по клику (21.12.2026); нет крупного — плашка.
  const photoId = posId(new URL(req.url).searchParams.get("photo"));
  if (photoId) {
    const [r] = await tenantQuery(`SELECT COALESCE(photo_full, photo) AS photo FROM tenant.supplier_articles WHERE id = $1 AND deleted_at IS NULL`, [photoId]);
    return NextResponse.json({ ok: true, photo: r?.photo || null }, { headers: { "Cache-Control": "private, max-age=60" } });
  }
  const directory = await loadDirectory();
  const bundles = await loadAllBundles();
  const { usage, unbound } = directoryUsage(directory, bundles);
  // Метка «Разработка / Первый заказ / Боевой» (19.11.2026) — тем же расчётом, что в «Производственном плане».
  const { badges, novelties } = buildNovelties(directory, await loadRounds(), buildItems(bundles, { today: todayMsk(), directory }).rows);
  const stageBy = new Map(novelties.map((n) => [n.id, n.stage]));
  const items = directory.map((a) => ({ ...a, usage: usage.get(a.id) || { lines: 0, qty: 0, orders: 0 },
    badge: badges[`a:${a.id}`] || null, stage: stageBy.get(a.id) || null }));
  const suppliers = [...new Set(bundles.map((b) => b.order.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  // Названия товара у фабрик, поставщики и тексты позиций заказов — тайна владельца (16.11.2026): сотрудник видит
  // модель, фото и карточки WB/Ozon, но не алиасы, не блок «из заказов» и не список поставщиков.
  // &format=xlsx — выгрузка в Excel с фото (30.11.2026): в файле названия у поставщиков, поэтому только владелец.
  if (new URL(req.url).searchParams.get("format") === "xlsx") {
    if (cabinet.role !== "owner") return bad("выгрузка справочника — только владельцу", 403);
    const day = todayMsk();
    const buf = await buildSupplierArticlesXlsx(items, directorySizeUsage(directory, bundles), { day: day.split("-").reverse().join(".") });
    return new NextResponse(Buffer.from(buf), { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="supplier-articles-${day}.xlsx"`,
      "Cache-Control": "no-store",
    } });
  }
  if (cabinet.role !== "owner") {
    return NextResponse.json({ ok: true, items: items.map(({ aliases, ...a }) => { void aliases; return { ...a, aliases: [] }; }),
      unbound: [], suppliers: [], role: cabinet.role });
  }
  return NextResponse.json({ ok: true, items, unbound, suppliers, role: cabinet.role });
});

async function insertAlias(articleId, alias) {
  await tenantQuery(
    `INSERT INTO tenant.supplier_article_aliases (cabinet_id, article_id, supplier, code, supplier_id)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4)`,
    [articleId, alias.supplier, alias.code, await ensureSupplierId(alias.supplier)]);
  await carryOverLabelData(articleId, alias.code);
}

export const POST = withCabinet(async (req, { session, cabinet }) => {
  const b = await req.json().catch(() => ({}));
  const action = b?.action;
  // Названия у поставщиков ведут владельцы (16.11.2026); удаление модели стирает и её названия у фабрик — тоже владелец.
  if (cabinet.role !== "owner") {
    if (["alias_add", "alias_delete", "delete"].includes(action)) return bad("названия у поставщиков ведут владельцы", 403);
    // Новинки и их этапы ведут владельцы (19.11.2026).
    if (["dev_set", "dev_clear"].includes(action) || b?.novelty) return bad("новинки ведут владельцы", 403);
    if (b) delete b.alias;
  }
  const directory = await loadDirectory();

  // Действия без id модели — до проверки id.
  if (action === "create") {
    const v = validateArticleInput(b);
    if (!v.ok) return bad(v.error);
    let alias = null;
    if (b.alias) {
      const va = validateAliasInput(b.alias);
      if (!va.ok) return bad(va.error);
      alias = va.value;
    }
    const conflict = cabinet.role !== "owner" ? staffConflict(directory, { code: v.value.code, name: v.value.name }, null)
      : directoryConflict(directory, { code: v.value.code, aliasCode: alias?.code }, null);
    if (conflict) return bad(conflict);
    const r = await tenantQuery(
      `INSERT INTO tenant.supplier_articles (cabinet_id, code, name, note)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3) RETURNING id`,
      [v.value.code, v.value.name, v.value.note]);
    const id = Number(r[0].id);
    await carryOverLabelData(id, v.value.code);
    if (v.value.name) await carryOverLabelData(id, v.value.name);
    if (alias) await insertAlias(id, alias);
    // «+ Новинка» (только владелец — проверено выше): отметка и первый круг образца (даты — потом, в плане).
    if (b.novelty) {
      await setDevStarted(id, true);
      await insertRound(id, 1, {}, session?.user_id);
    }
    return ok({ id });
  }

  if (action === "link_delete") {
    const linkId = posId(b.link_id);
    if (!linkId) return bad("link_id обязателен");
    const r = await tenantQuery(`DELETE FROM tenant.supplier_article_links WHERE id = $1 RETURNING id`, [linkId]);
    if (!r.length) return bad("привязка не найдена", 404);
    return ok();
  }

  if (action === "alias_delete") {
    const aliasId = posId(b.alias_id);
    if (!aliasId) return bad("alias_id обязателен");
    const r = await tenantQuery(`DELETE FROM tenant.supplier_article_aliases WHERE id = $1 RETURNING id`, [aliasId]);
    if (!r.length) return bad("название не найдено", 404);
    return ok();
  }

  const id = posId(b?.id);
  if (!id) return bad("id обязателен");
  const cur = (await tenantQuery(
    `SELECT id, code, name, note FROM tenant.supplier_articles WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]))[0];
  if (!cur) return bad("модель не найдена", 404);

  if (action === "update") {
    const v = validateArticleInput({ ...cur, ...b });
    if (!v.ok) return bad(v.error);
    const conflict = cabinet.role !== "owner" ? staffConflict(directory, { code: v.value.code, name: v.value.name }, id)
      : directoryConflict(directory, { code: v.value.code }, id);
    if (conflict) return bad(conflict);
    await tenantQuery(
      `UPDATE tenant.supplier_articles SET code = $2, name = $3, note = $4, updated_at = now() WHERE id = $1`,
      [id, v.value.code, v.value.name, v.value.note]);
    if (v.value.code !== cur.code) await carryOverLabelData(id, v.value.code);
    if (v.value.name && v.value.name !== cur.name) await carryOverLabelData(id, v.value.name);
    return ok();
  }

  // Удаление модели мягкое; названия у поставщиков удаляются жёстко, чтобы их можно было отдать другой модели.
  // Привязки карточек остаются в БД (читаются только у живых моделей).
  // Отметить модель новинкой / снять отметку (круги не удаляются — просто не показываются).
  if (action === "dev_set" || action === "dev_clear") {
    await setDevStarted(id, action === "dev_set");
    return ok();
  }

  if (action === "delete") {
    await tenantQuery(`DELETE FROM tenant.supplier_article_aliases WHERE article_id = $1`, [id]);
    await tenantQuery(`UPDATE tenant.supplier_articles SET deleted_at = now(), updated_at = now() WHERE id = $1`, [id]);
    return ok();
  }

  if (action === "alias_add") {
    const va = validateAliasInput(b);
    if (!va.ok) return bad(va.error);
    const conflict = directoryConflict(directory, { aliasCode: va.value.code }, id);
    if (conflict) return bad(conflict);
    const own = directory.find((a) => a.id === id);
    if ((own?.aliases || []).some((al) => normLabel(al.code) === normLabel(va.value.code))) return ok({ duplicate: true });
    await insertAlias(id, va.value);
    return ok();
  }

  if (action === "photo_set" || action === "photo_clear") {
    let photo = null, full = null;
    if (action === "photo_set") {
      if (b.photo === undefined) return bad("нет фото");
      const v = validatePhotoInput({ key: `a:${id}`, photo: b.photo });
      if (!v.ok) return bad(v.error);
      photo = v.value.photo;
      const vf = validateFullPhoto(b.photo_full);
      if (!vf.ok) return bad(vf.error);
      full = vf.value;
    }
    await tenantQuery(`UPDATE tenant.supplier_articles SET photo = $2, photo_full = $3, updated_at = now() WHERE id = $1`, [id, photo, full]);
    return ok();
  }

  if (action === "link_add") {
    const v = validateLinkInput(b);
    if (!v.ok) return bad(v.error);
    const l = v.value;
    // Одна карточка — одна модель: иначе непонятно, к какому товару относить позицию заказа.
    const other = (await tenantQuery(
      `SELECT sa.code FROM tenant.supplier_article_links k
         JOIN tenant.supplier_articles sa ON sa.cabinet_id = k.cabinet_id AND sa.id = k.supplier_article_id AND sa.deleted_at IS NULL
        WHERE k.platform = $1 AND COALESCE(k.nm_id, k.product_id) = $2 AND k.supplier_article_id <> $3 LIMIT 1`,
      [l.platform, l.platform === "wb" ? l.nm_id : l.product_id, id]))[0];
    if (other) return bad(`эта карточка уже привязана к модели «${other.code}» — сначала отвяжите её там`);
    const r = await tenantQuery(
      `INSERT INTO tenant.supplier_article_links (cabinet_id, supplier_article_id, platform, nm_id, product_id, variant)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING RETURNING id`,
      [id, l.platform, l.nm_id, l.product_id, l.variant]);
    return ok({ link_id: r.length ? Number(r[0].id) : null, duplicate: !r.length });
  }

  return bad("неизвестное действие");
}, { requireRole: "manager" });
