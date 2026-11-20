// lib/noveltyData.js — БД новинок и кругов образца (миграция 087). Внутри withTenant роута, запросы последовательно.
// Правила — lib/novelty.js. Пишет только tenant.article_sample_rounds и supplier_articles.dev_started_at.
import { tenantQuery } from "./db.js";

const COLS = `id, article_id, round_no, sew_due::text AS sew_due, sew_done::text AS sew_done, arrive_due::text AS arrive_due,
  arrive_done::text AS arrive_done, decision, decision_at::text AS decision_at, note`;
const rowOf = (r) => ({ id: Number(r.id), article_id: Number(r.article_id), round_no: Number(r.round_no), sew_due: r.sew_due || null,
  sew_done: r.sew_done || null, arrive_due: r.arrive_due || null, arrive_done: r.arrive_done || null, decision: r.decision || null,
  decision_at: r.decision_at || null, note: r.note || null });

// Живые круги живых артикулов.
export async function loadRounds() {
  const rows = await tenantQuery(
    `SELECT ${COLS} FROM tenant.article_sample_rounds r
      WHERE deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM tenant.supplier_articles sa
                     WHERE sa.cabinet_id = r.cabinet_id AND sa.id = r.article_id AND sa.deleted_at IS NULL)
      ORDER BY article_id, round_no`);
  return rows.map(rowOf);
}

// Круги одного артикула под блокировкой (решение/удаление/новый круг смотрят на «последний»).
export async function lockRounds(articleId) {
  const rows = await tenantQuery(
    `SELECT ${COLS} FROM tenant.article_sample_rounds WHERE article_id = $1 AND deleted_at IS NULL ORDER BY round_no FOR UPDATE`, [articleId]);
  return rows.map(rowOf);
}

export async function roundArticle(id) {
  const rows = await tenantQuery(`SELECT article_id FROM tenant.article_sample_rounds WHERE id = $1 AND deleted_at IS NULL`, [id]);
  return rows.length ? Number(rows[0].article_id) : null;
}

// Живой артикул под блокировкой: { id, dev_started_at } | null.
export async function lockArticle(id) {
  const rows = await tenantQuery(
    `SELECT id, dev_started_at::text AS dev_started_at FROM tenant.supplier_articles WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
  return rows.length ? { id: Number(rows[0].id), dev_started_at: rows[0].dev_started_at || null } : null;
}

export async function insertRound(articleId, roundNo, v = {}, userId = null) {
  const rows = await tenantQuery(
    `INSERT INTO tenant.article_sample_rounds (cabinet_id, article_id, round_no, sew_due, sew_done, arrive_due, arrive_done, note, created_by)
     VALUES (current_setting('app.cabinet_id')::bigint, $1, $2, $3::date, $4::date, $5::date, $6::date, $7, $8) RETURNING id`,
    [articleId, roundNo, v.sew_due ?? null, v.sew_done ?? null, v.arrive_due ?? null, v.arrive_done ?? null, v.note ?? null, userId]);
  return Number(rows[0].id);
}

export async function updateRound(id, v) {
  await tenantQuery(
    `UPDATE tenant.article_sample_rounds SET sew_due = $2::date, sew_done = $3::date, arrive_due = $4::date, arrive_done = $5::date,
            note = $6, updated_at = now() WHERE id = $1 AND deleted_at IS NULL`,
    [id, v.sew_due, v.sew_done, v.arrive_due, v.arrive_done, v.note]);
}

export async function setDecision(id, decision, today) {
  await tenantQuery(
    `UPDATE tenant.article_sample_rounds SET decision = $2, decision_at = $3::date, updated_at = now() WHERE id = $1 AND deleted_at IS NULL`,
    [id, decision, decision ? today : null]);
}

export async function deleteRound(id) {
  await tenantQuery(`UPDATE tenant.article_sample_rounds SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL`, [id]);
}

// Отметить артикул новинкой / снять отметку. Круги при снятии не удаляются (просто не показываются).
export async function setDevStarted(articleId, on) {
  await tenantQuery(
    `UPDATE tenant.supplier_articles SET dev_started_at = ${on ? "COALESCE(dev_started_at, now())" : "NULL"}, updated_at = now()
      WHERE id = $1 AND deleted_at IS NULL`, [articleId]);
}
