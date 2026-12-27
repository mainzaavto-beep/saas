#!/usr/bin/env node
// scripts/smoke-article-photo.mjs — смоук крупного фото модели справочника (21.12.2026, миграция 095). Только кабинет #1.
// Заводит тестовую модель → photo_set с плашкой и крупным → список отдаёт has_full и НЕ отдаёт крупное → ?photo=<id>
// отдаёт крупное → photo_set без крупного: has_full=false, ?photo= отдаёт плашку → слишком большое крупное → 400 →
// удаляет модель из БД.
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-article-photo.mjs [cabinetId=1] [baseUrl]
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');
const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук пишет в БД — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
const CODE = '__smoke-photo-1';
const SMALL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FULL = 'data:image/jpeg;base64,' + 'A'.repeat(4000);
let failed = 0;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 300)}`); if (!cond) failed++; };
const [{ owner_user_id: uid }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [uid]);
const cookie = `saas_session=${encodeURIComponent(await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version,
  active_cabinet_id: null, touched_at: Date.now() }, { password: process.env.SAAS_SESSION_SECRET, ttl: 7 * 86400 }))}`;
const api = async (path, method = 'GET', body) => {
  const r = await fetch(`${BASE}/api/cabinets/${CAB}/${path}`, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' });
await admin.connect();
const sweep = () => admin.query(`DELETE FROM tenant.supplier_articles WHERE cabinet_id = $1 AND code = $2`, [CAB, CODE]);
await sweep();
try {
  check('создание модели', (await api('supplier-articles', 'POST', { action: 'create', code: CODE, name: 'тест фото' })).status === 200);
  const find = async () => (await api('supplier-articles')).data.items.find((a) => a.code === CODE);
  const id = (await find())?.id;
  check('photo_set с крупным', (await api('supplier-articles', 'POST', { action: 'photo_set', id, photo: SMALL, photo_full: FULL })).status === 200);
  let a = await find();
  check('список: has_full, плашка, без крупного', a?.has_full === true && a.photo === SMALL && !('photo_full' in a), a);
  check('?photo= отдаёт крупное', (await api(`supplier-articles?photo=${id}`)).data.photo === FULL);
  check('photo_set без крупного', (await api('supplier-articles', 'POST', { action: 'photo_set', id, photo: SMALL })).status === 200);
  a = await find();
  check('без крупного: has_full=false', a?.has_full === false, a);
  check('?photo= без крупного — плашка', (await api(`supplier-articles?photo=${id}`)).data.photo === SMALL);
  const big = 'data:image/jpeg;base64,' + 'A'.repeat(2_000_100);
  check('слишком большое крупное → 400', (await api('supplier-articles', 'POST', { action: 'photo_set', id, photo: SMALL, photo_full: big })).status === 400);
  check('photo_clear чистит оба', (await api('supplier-articles', 'POST', { action: 'photo_clear', id })).status === 200
    && (await admin.query(`SELECT photo, photo_full FROM tenant.supplier_articles WHERE id = $1`, [id])).rows[0]?.photo_full === null);
} finally {
  await sweep();
  check('уборка: тестовой модели нет', (await admin.query(`SELECT 1 FROM tenant.supplier_articles WHERE cabinet_id = $1 AND code = $2`, [CAB, CODE])).rowCount === 0);
  await admin.end();
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
