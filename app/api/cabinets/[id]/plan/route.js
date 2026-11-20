// /api/cabinets/[id]/plan — CRUD строк sales_plan.
// Перенос data-presenter/api/plan/route.js под tenantQuery (PG+RLS).
import { NextResponse } from "next/server";
import { tenantQuery } from "@/lib/db.js";
import { withCabinet } from "@/lib/withCabinet.js";
import { planInDirectorySql, checkPlanSku, checkPlanArticle } from "@/lib/salesPlanDirectory.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withCabinet(async (req, { cabinet }) => {
  const url = new URL(req.url);
  const period = url.searchParams.get("period");
  const platform = url.searchParams.get("platform");
  const includeArchived = url.searchParams.get("archived") === "1";

  // Жёсткое правило: только артикулы из «Справочника артикулов» (lib/salesPlanDirectory.js).
  const conds = ["status != 'deleted'", planInDirectorySql()];
  const params = [];
  if (!includeArchived) conds.push("status = 'active'");
  if (period) { conds.push("period = $" + (params.length + 1)); params.push(period); }
  if (platform) { conds.push("platform = $" + (params.length + 1)); params.push(platform); }

  const rows = await tenantQuery(
    `SELECT id, period, platform, nm_id, product_id, article_id, sku_label, category,
            qty_plan, revenue_plan, drr_plan, margin_plan_pct, buyout_rate_plan,
            price_no_spp, cost_plan, launch_date, is_new_sku, status, approved,
            note, created_at, updated_at
     FROM tenant.sales_plan WHERE ${conds.join(" AND ")}
     ORDER BY platform, COALESCE(nm_id, 0), COALESCE(product_id, 0), sku_label`,
    params
  );
  return NextResponse.json({ count: rows.length, items: rows });
});

function _toFraction(v) {
  if (v == null || v === "") return 0;
  let s = String(v).trim().replace("%", "");
  let n = Number(s);
  if (!Number.isFinite(n)) return 0;
  if (Math.abs(n) > 1) n = n / 100;
  return n;
}

export const POST = withCabinet(async (req, { cabinet, session }) => {
  const body = await req.json();
  // «Создать план на месяц» (16.11.2026): заводит месяц — он появляется в левом меню до первого товара.
  if (body.action === "create_month") {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.period || ""))) return NextResponse.json({ error: "period must be YYYY-MM" }, { status: 400 });
    await tenantQuery(
      `INSERT INTO tenant.sales_plan_months (cabinet_id, period, created_by)
       VALUES (current_setting('app.cabinet_id')::bigint, $1, $2) ON CONFLICT DO NOTHING`,
      [body.period, session?.user_id ?? null]);
    return NextResponse.json({ ok: true, period: body.period });
  }
  // «Удалить план месяца»: убирает месяц из меню и архивирует его строки на всех площадках
  // (как 🗑 у строки — status='archived'). Строки вне справочника (скрытые) не трогаем.
  if (body.action === "delete_month") {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.period || ""))) return NextResponse.json({ error: "period must be YYYY-MM" }, { status: 400 });
    const archived = await tenantQuery(
      `UPDATE tenant.sales_plan SET status='archived', updated_at=now()
        WHERE period=$1 AND status='active' AND ${planInDirectorySql()} RETURNING id`, [body.period]);
    await tenantQuery(`DELETE FROM tenant.sales_plan_months WHERE period=$1`, [body.period]);
    return NextResponse.json({ ok: true, period: body.period, archived: archived.length });
  }
  // Копирование / перенос плана (20.11.2026, решение владельца): чтобы не вбивать одинаковый план руками.
  //  copy_month {period, target}      — все видимые строки месяца (обе площадки) → target;
  //  copy_row   {id, target}          — одна строка → target;
  //  move_month {period, target}      — «переименовать» месяц: строки переезжают, target должен быть пуст.
  // Копии — черновики (approved=0). Товар, уже стоящий в target на той же площадке, ПРОПУСКАЕТСЯ (не перезаписывается).
  if (body.action === "copy_month" || body.action === "copy_row" || body.action === "move_month") {
    const ym = /^\d{4}-(0[1-9]|1[0-2])$/;
    const target = String(body.target || "");
    if (!ym.test(target)) return NextResponse.json({ error: "target must be YYYY-MM" }, { status: 400 });
    if (body.action === "copy_row") {
      const [src] = await tenantQuery(
        `SELECT * FROM tenant.sales_plan WHERE id=$1 AND status='active' AND ${planInDirectorySql()}`, [Number(body.id)]);
      if (!src) return NextResponse.json({ error: "строка плана не найдена" }, { status: 404 });
      if (src.period === target) return NextResponse.json({ error: "это тот же месяц" }, { status: 400 });
      const res = await copyPlanRows([src], target, session);
      return NextResponse.json({ ok: true, target, ...res });
    }
    const period = String(body.period || "");
    if (!ym.test(period)) return NextResponse.json({ error: "period must be YYYY-MM" }, { status: 400 });
    if (period === target) return NextResponse.json({ error: "это тот же месяц" }, { status: 400 });
    if (body.action === "copy_month") {
      const rows = await tenantQuery(
        `SELECT * FROM tenant.sales_plan WHERE period=$1 AND status='active' AND ${planInDirectorySql()} ORDER BY id`, [period]);
      const res = await copyPlanRows(rows, target, session);
      return NextResponse.json({ ok: true, target, ...res });
    }
    // move_month: в target не должно быть видимых строк — иначе планы смешаются (тогда — копирование).
    const [busy] = await tenantQuery(
      `SELECT count(*)::int AS n FROM tenant.sales_plan WHERE period=$1 AND status='active' AND ${planInDirectorySql()}`, [target]);
    if (busy.n > 0) return NextResponse.json({ error: `в плане ${target} уже есть товары (${busy.n}) — перенос смешал бы планы; используйте «Скопировать план в…»` }, { status: 400 });
    const moved = await tenantQuery(
      `UPDATE tenant.sales_plan SET period=$2, updated_at=now()
        WHERE period=$1 AND status='active' AND ${planInDirectorySql()} RETURNING id`, [period, target]);
    await tenantQuery(`DELETE FROM tenant.sales_plan_months WHERE period=$1`, [period]);
    await ensurePlanMonth(target, session);
    return NextResponse.json({ ok: true, target, moved: moved.length });
  }
  for (const f of ["period", "platform", "sku_label"]) {
    if (body[f] == null || body[f] === "") return NextResponse.json({ error: `Missing field: ${f}` }, { status: 400 });
  }
  if (!/^\d{4}-\d{2}$/.test(body.period)) return NextResponse.json({ error: "period must be YYYY-MM" }, { status: 400 });
  // Яндекс убран 20.11.2026 (владелец: на нём не продаём) — новые строки только WB/Ozon.
  if (!["WB", "OZON"].includes(body.platform)) return NextResponse.json({ error: "platform must be WB|OZON" }, { status: 400 });

  const articleId = body.article_id != null && body.article_id !== "" ? Number(body.article_id) : null;
  const nmId = body.nm_id != null && body.nm_id !== "" ? Number(body.nm_id) : null;
  const productId = body.product_id != null && body.product_id !== "" ? Number(body.product_id) : null;
  const skuLabel = String(body.sku_label);
  const category = body.category ?? null;
  const qtyPlan = Number(body.qty_plan) || 0;
  const priceNoSpp = body.price_no_spp != null && body.price_no_spp !== "" ? Number(body.price_no_spp) : null;
  let revenuePlan;
  if (priceNoSpp != null && Number.isFinite(priceNoSpp)) {
    revenuePlan = Math.round(qtyPlan * priceNoSpp * 100) / 100;
  } else {
    revenuePlan = Number(body.revenue_plan) || 0;
  }
  const costPlan = body.cost_plan != null && body.cost_plan !== "" ? Number(body.cost_plan) : null;
  const drrPlan = _toFraction(body.drr_plan);
  const marginPlanPct = _toFraction(body.margin_plan_pct);
  const buyoutRatePlan = body.buyout_rate_plan == null ? null : _toFraction(body.buyout_rate_plan);
  const launchDate = body.launch_date ?? null;
  const isNewSku = body.is_new_sku ? 1 : 0;
  const status = body.status ?? "active";
  const approved = body.approved ? 1 : 0;
  const note = body.note ?? null;

  // У строки по модели артикулы площадки пустые — факт идёт по привязкам модели при чтении.
  const vals = [body.period, body.platform, articleId != null ? null : nmId, articleId != null ? null : productId, skuLabel, category,
    qtyPlan, revenuePlan, drrPlan, marginPlanPct, buyoutRatePlan, priceNoSpp, costPlan,
    launchDate, isNewSku, status, approved, note, articleId];

  if (body.id) {
    // Правка строки: только видимой (модель жива либо артикул площадки привязан) — иначе скрытую
    // строку можно было бы «оживить» правкой. Модель и артикулы площадки правкой не меняются
    // (product_id старых строк Ozon — только заполнить пустой, как раньше).
    const [cur] = await tenantQuery(
      `SELECT id FROM tenant.sales_plan WHERE id=$1 AND ${planInDirectorySql()}`, [Number(body.id)]);
    if (!cur) return NextResponse.json({ error: "строка плана не найдена или её товара нет в «Справочнике артикулов»" }, { status: 404 });
    await tenantQuery(
      `UPDATE tenant.sales_plan SET
        sku_label=$1, category=$2, qty_plan=$3, revenue_plan=$4, drr_plan=$5,
        margin_plan_pct=$6, buyout_rate_plan=$7, price_no_spp=$8, cost_plan=$9,
        launch_date=$10, is_new_sku=$11, status=$12, approved=$13,
        note=$14, product_id=COALESCE(product_id, $15), updated_at=now()
       WHERE id=$16`,
      [skuLabel, category, qtyPlan, revenuePlan, drrPlan, marginPlanPct, buyoutRatePlan,
       priceNoSpp, costPlan, launchDate, isNewSku, status, approved, note, productId, Number(body.id)]
    );
    return NextResponse.json({ ok: true, id: body.id });
  }

  // Правило (решение владельца 16.11.2026): новая строка — только товар из справочника.
  // Основной путь — внутренний артикул (модель, article_id): карточки на площадке может ещё не быть.
  // Старый путь — артикул площадки, привязанный в справочнике (nm_id/product_id).
  const err = articleId != null
    ? await checkPlanArticle(articleId)
    : await checkPlanSku(body.platform, nmId, productId);
  if (err) return NextResponse.json({ error: err }, { status: 400 });

  // Check existing for upsert
  let existing = null;
  if (articleId != null) {
    existing = await tenantQuery(`SELECT id FROM tenant.sales_plan WHERE period=$1 AND platform=$2 AND article_id=$3 AND status='active'`, [body.period, body.platform, articleId]);
  } else if (nmId != null) {
    existing = await tenantQuery(`SELECT id FROM tenant.sales_plan WHERE period=$1 AND platform=$2 AND nm_id=$3 AND status='active'`, [body.period, body.platform, nmId]);
  } else if (productId != null) {
    existing = await tenantQuery(`SELECT id FROM tenant.sales_plan WHERE period=$1 AND platform=$2 AND product_id=$3 AND status='active'`, [body.period, body.platform, productId]);
  } else {
    existing = await tenantQuery(`SELECT id FROM tenant.sales_plan WHERE period=$1 AND platform=$2 AND sku_label=$3 AND nm_id IS NULL AND product_id IS NULL AND status='active'`, [body.period, body.platform, skuLabel]);
  }

  if (existing.length > 0) {
    await tenantQuery(
      `UPDATE tenant.sales_plan SET
        category=$1, qty_plan=$2, revenue_plan=$3, drr_plan=$4, margin_plan_pct=$5,
        buyout_rate_plan=$6, price_no_spp=$7, cost_plan=$8,
        launch_date=$9, is_new_sku=$10, approved=$11, note=$12, updated_at=now()
       WHERE id=$13`,
      [category, qtyPlan, revenuePlan, drrPlan, marginPlanPct, buyoutRatePlan,
       priceNoSpp, costPlan, launchDate, isNewSku, approved, note, existing[0].id]
    );
    return NextResponse.json({ ok: true, id: existing[0].id, updated: true });
  }

  const rows = await tenantQuery(
    `INSERT INTO tenant.sales_plan (cabinet_id, period, platform, nm_id, product_id, sku_label, category,
       qty_plan, revenue_plan, drr_plan, margin_plan_pct, buyout_rate_plan, price_no_spp, cost_plan,
       launch_date, is_new_sku, status, approved, note, article_id, created_at, updated_at)
     VALUES (current_setting('app.cabinet_id')::bigint,
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, now(), now())
     RETURNING id`,
    vals
  );
  return NextResponse.json({ ok: true, id: rows[0]?.id, created: true });
}, { requireRole: 'manager' });

async function ensurePlanMonth(period, session) {
  await tenantQuery(
    `INSERT INTO tenant.sales_plan_months (cabinet_id, period, created_by)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2) ON CONFLICT DO NOTHING`,
    [period, session?.user_id ?? null]);
}

// Копия строк плана в месяц target. Ключ «тот же товар» — как у upsert в POST: модель, иначе артикул
// площадки, иначе подпись. Уже стоящие в target — пропускаются. Возвращает { copied, skipped:[подписи] }.
async function copyPlanRows(rows, target, session) {
  let copied = 0;
  const skipped = [];
  for (const r of rows) {
    const [dup] = r.article_id != null
      ? await tenantQuery(`SELECT id FROM tenant.sales_plan WHERE period=$1 AND platform=$2 AND article_id=$3 AND status='active'`, [target, r.platform, r.article_id])
      : r.nm_id != null
        ? await tenantQuery(`SELECT id FROM tenant.sales_plan WHERE period=$1 AND platform=$2 AND nm_id=$3 AND status='active'`, [target, r.platform, r.nm_id])
        : r.product_id != null
          ? await tenantQuery(`SELECT id FROM tenant.sales_plan WHERE period=$1 AND platform=$2 AND product_id=$3 AND status='active'`, [target, r.platform, r.product_id])
          : await tenantQuery(`SELECT id FROM tenant.sales_plan WHERE period=$1 AND platform=$2 AND sku_label=$3 AND nm_id IS NULL AND product_id IS NULL AND article_id IS NULL AND status='active'`, [target, r.platform, r.sku_label]);
    if (dup) { skipped.push(`${r.sku_label} (${r.platform})`); continue; }
    await tenantQuery(
      `INSERT INTO tenant.sales_plan (cabinet_id, period, platform, nm_id, product_id, sku_label, category,
         qty_plan, revenue_plan, drr_plan, margin_plan_pct, buyout_rate_plan, price_no_spp, cost_plan,
         launch_date, is_new_sku, status, approved, note, article_id, created_at, updated_at)
       VALUES (current_setting('app.cabinet_id')::bigint,
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'active',0,$16,$17, now(), now())`,
      [target, r.platform, r.nm_id, r.product_id, r.sku_label, r.category, r.qty_plan, r.revenue_plan,
       r.drr_plan, r.margin_plan_pct, r.buyout_rate_plan, r.price_no_spp, r.cost_plan,
       r.launch_date, r.is_new_sku, r.note, r.article_id]);
    copied++;
  }
  await ensurePlanMonth(target, session);
  return { copied, skipped };
}

export const DELETE = withCabinet(async (req, { cabinet }) => {
  const url = new URL(req.url);
  const id = Number(url.searchParams.get("id"));
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  await tenantQuery(`UPDATE tenant.sales_plan SET status='archived', updated_at=now() WHERE id=$1`, [id]);
  return NextResponse.json({ ok: true });
}, { requireRole: 'manager' });
