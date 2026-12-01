// scripts/smoke-marking.mjs — смоук «Честного знака» (миграция 093).
// Запуск: PGPASSFILE=/root/.pgpass-admin node scripts/smoke-marking.mjs 1 [base]
// Пишет ТОЛЬКО своё и только в кабинет #1: модель справочника `__smoke-mark…`, свой GTIN и синтетические коды,
// поставщика `__smoke mark supplier`, временных менеджера и наблюдателя. Чужие строки marking_* — сверяются до/после.
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
import { PDFDocument } from 'pdf-lib';
import { supplierMark, supplierSweep } from './lib/smokeSuppliers.mjs';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');
const { gtinCheckDigitOk } = await import('../lib/marking.js');

const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук пишет в БД — только кабинет #1'); process.exit(2); }
const BASE = process.argv[3] || 'http://127.0.0.1:3200';
let failed = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 400)}`);
  if (!cond) failed++;
};

async function cookieFor(userId) {
  const [u] = await query('SELECT user_id, email, name, session_version FROM auth.users WHERE user_id = $1', [userId]);
  const seal = await sealData({ user_id: u.user_id, email: u.email, name: u.name, sv: u.session_version, active_cabinet_id: null, touched_at: Date.now() },
    { password: process.env.SAAS_SESSION_SECRET, ttl: 7 * 86400 });
  return `saas_session=${encodeURIComponent(seal)}`;
}
const url = (q = '') => `${BASE}/api/cabinets/${CAB}/marking${q}`;
const getJson = async (cookie, q = '') => {
  const r = await fetch(url(q), { headers: { cookie } });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const post = async (cookie, body) => {
  const r = await fetch(url(), { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const upload = async (cookie, gtinId, name, text) => {
  const fd = new FormData();
  fd.append('action', 'upload'); fd.append('gtin_id', String(gtinId)); fd.append('file', new Blob([text], { type: 'text/plain' }), name);
  const r = await fetch(url(), { method: 'POST', headers: { cookie }, body: fd });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const download = async (cookie, issueId, format) => {
  const r = await fetch(url(`?issue=${issueId}&format=${format}`), { headers: { cookie } });
  return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) };
};

const [{ owner_user_id }] = await query('SELECT owner_user_id FROM auth.cabinets WHERE cabinet_id = $1', [CAB]);
const own = await cookieFor(owner_user_id);

const { default: pg } = await import('pg');
const admin = new pg.Client({ host: 'localhost', user: 'postgres', database: 'saas' }); // пароль — PGPASSFILE=/root/.pgpass-admin
await admin.connect();

const TS = String(Date.now());
const CODE = `__smoke-mark-${TS}`;
const SUP_NAME = `__smoke mark supplier ${TS}`, SUP_ALIAS = `__smoke alias ${TS.slice(-5)}`;
// Тестовый GTIN: верная контрольная, нет в кабинете.
let GTIN = null;
for (let n = Number(TS.slice(-6)); !GTIN; n++) {
  const body = `0469999${String(n % 1e6).padStart(6, '0')}`;
  for (let d = 0; d < 10; d++) {
    const g = body + d;
    if (!gtinCheckDigitOk(g)) continue;
    const hit = await admin.query(`SELECT 1 FROM tenant.marking_codes WHERE cabinet_id=$1 AND gtin=$2 UNION ALL
      SELECT 1 FROM tenant.marking_gtins WHERE cabinet_id=$1 AND gtin=$2`, [CAB, g]);
    if (!hit.rowCount) GTIN = g;
    break;
  }
}
const GS = '\x1d';
const T92 = 'S'.repeat(44);
const serial = (i) => `SMK${TS.slice(-6)}${String(i).padStart(4, '0')}`; // 13 символов
const codeOf = (i) => `01${GTIN}21${serial(i)}${GS}91SM01${GS}92${T92}`;
const FILE = Array.from({ length: 50 }, (_, i) => codeOf(i)).join('\r\n') + '\r\n';

const foreign = async () => (await admin.query(
  `SELECT (SELECT count(*)::int FROM tenant.marking_codes WHERE cabinet_id=$1 AND gtin <> $2) AS codes,
          (SELECT count(*)::int FROM tenant.marking_gtins WHERE cabinet_id=$1 AND gtin <> $2) AS gtins,
          (SELECT count(*)::int FROM tenant.marking_issues i WHERE cabinet_id=$1 AND gtin_id NOT IN
             (SELECT id FROM tenant.marking_gtins WHERE cabinet_id=$1 AND gtin = $2)) AS issues`, [CAB, GTIN])).rows[0];

const foreignBefore = await foreign();
const supMark = await supplierMark(admin, CAB);
let articleId = null, gtinId = null, supId = null, strayGtinId = null;
const tempUsers = [];
async function tempUser(role) {
  const [u] = (await admin.query(`INSERT INTO auth.users (email, password_hash, name, email_verified_at)
    VALUES ($1, 'x', $2, now()) RETURNING user_id`, [`__smoke_mark_${role}_${TS}@sysell`, `__smoke ${role}`])).rows;
  tempUsers.push(u.user_id);
  await admin.query(`INSERT INTO auth.memberships (user_id, cabinet_id, role) VALUES ($1, $2, $3)`, [u.user_id, CAB, role]);
  return cookieFor(u.user_id);
}

try {
  console.log(`тестовый GTIN ${GTIN}`);
  articleId = (await admin.query(`INSERT INTO tenant.supplier_articles (cabinet_id, code, name) VALUES ($1, $2, 'смоук ЧЗ') RETURNING id`,
    [CAB, CODE])).rows[0].id;
  supId = (await admin.query(`INSERT INTO tenant.suppliers (cabinet_id, name, alias) VALUES ($1, $2, $3) RETURNING id`,
    [CAB, SUP_NAME, SUP_ALIAS])).rows[0].id;

  const g0 = await getJson(own);
  check('GET → 200, rows/issues/models/suppliers', g0.status === 200 && Array.isArray(g0.data.rows) && Array.isArray(g0.data.issues)
    && g0.data.models.some((m) => m.code === CODE) && g0.data.role === 'owner', g0.status);

  const add = await post(own, { action: 'gtin_add', gtin: GTIN, article_id: Number(articleId), size: 'M' });
  check('GTIN заведён', add.status === 200 && add.data.id > 0, add);
  gtinId = add.data.id;
  check('тот же GTIN второй раз → 400', (await post(own, { action: 'gtin_add', gtin: GTIN, article_id: Number(articleId), size: 'M' })).status === 400);
  check('GTIN с битой контрольной → 400', (await post(own, { action: 'gtin_add', gtin: GTIN.slice(0, 13) + ((+GTIN[13] + 1) % 10), article_id: Number(articleId), size: 'L' })).status === 400);

  // GTIN из карточки WB с чужим размером → отказ (проверка по карточкам). Берём ещё не заведённый.
  const wbg = (await admin.query(`SELECT b.barcode, b.tech_size, b.nm_id FROM tenant.wb_barcodes b
      WHERE b.cabinet_id = $1 AND b.barcode ~ '^0?46' AND COALESCE(b.tech_size, '') <> ''
        AND NOT EXISTS (SELECT 1 FROM tenant.marking_gtins g WHERE g.cabinet_id = b.cabinet_id AND g.deleted_at IS NULL
                        AND ltrim(g.gtin, '0') = ltrim(b.barcode, '0')) LIMIT 1`, [CAB])).rows[0];
  if (wbg) {
    const wrong = await post(own, { action: 'gtin_add', gtin: wbg.barcode, article_id: Number(articleId), size: `${wbg.tech_size}-не-тот` });
    if (wrong.status === 200) strayGtinId = wrong.data.id;
    check(`GTIN карточки WB ${wbg.nm_id} с чужим размером → 400 с пояснением`, wrong.status === 400
      && /WB/.test(wrong.data.error || '') && wrong.data.error.includes(`размер ${wbg.tech_size}`), wrong);
  } else console.log('SKIP  нет свободного GTIN в карточках WB для проверки размера');
  check('перепривязка своего GTIN (нет в карточках) → 200', (await post(own, { action: 'gtin_update', id: gtinId, size: 'M' })).status === 200);

  // 1. Загрузка и повтор того же файла.
  const u1 = await upload(own, gtinId, 'codes.txt', '﻿' + FILE);
  check('загрузка 50 кодов → принято 50', u1.status === 200 && u1.data.counts?.accepted === 50 && u1.data.counts?.total === 50, u1.data);
  const u2 = await upload(own, gtinId, 'codes.txt', FILE);
  check('повтор того же файла → принято 0, дубль в базе 50', u2.status === 200 && u2.data.counts?.accepted === 0 && u2.data.counts?.dup_in_db === 50, u2.data.counts);
  const [u3, u4] = await Promise.all([upload(own, gtinId, 'a.csv', FILE), upload(own, gtinId, 'b.csv', FILE)]);
  check('две параллельные загрузки того же файла → 0 принятых, без 500', u3.status === 200 && u4.status === 200
    && u3.data.counts.accepted + u4.data.counts.accepted === 0, [u3.status, u4.status]);
  const shortFile = `01${GTIN}21${serial(900)}\n${codeOf(0)}${GS}91SM01;лишнее\n`;
  const u5 = await upload(own, gtinId, 'short.txt', shortFile);
  check('код без криптохвоста → no_tail, отклонённые строки без хвоста', u5.status === 200 && u5.data.counts?.no_tail === 1
    && u5.data.counts?.accepted === 0 && !JSON.stringify(u5.data).includes('SM01'), u5.data);
  check('PDF-файл не принимается → 400', (await upload(own, gtinId, 'codes.pdf', FILE)).status === 400);
  const cnt = (await admin.query(`SELECT count(*)::int AS n FROM tenant.marking_codes WHERE cabinet_id=$1 AND gtin=$2`, [CAB, GTIN])).rows[0].n;
  check('в базе ровно 50 кодов', cnt === 50, cnt);

  // 2. Две одновременные выдачи по 20.
  const [i1, i2] = await Promise.all([
    post(own, { action: 'issue', gtin_id: gtinId, qty: 20, recipient_supplier: supId, note: 'смоук' }),
    post(own, { action: 'issue', gtin_id: gtinId, qty: 20, recipient_text: '__smoke цех' }),
  ]);
  check('две параллельные выдачи → 200', i1.status === 200 && i2.status === 200, [i1.data, i2.data]);
  const iss1 = i1.data.issueId, iss2 = i2.data.issueId;
  const sets = (await admin.query(`SELECT issue_id, array_agg(id) AS ids FROM tenant.marking_codes WHERE cabinet_id=$1 AND issue_id = ANY($2::bigint[]) GROUP BY issue_id`,
    [CAB, [iss1, iss2]])).rows;
  const a = new Set(sets.find((s) => Number(s.issue_id) === iss1)?.ids.map(Number) || []);
  const b = sets.find((s) => Number(s.issue_id) === iss2)?.ids.map(Number) || [];
  check('наборы кодов выдач не пересекаются, по 20', a.size === 20 && b.length === 20 && !b.some((x) => a.has(x)), [a.size, b.length]);
  const rowOf = async (ck) => (await getJson(ck)).data.rows.find((r) => r.code === CODE && r.size === 'M');
  check('свободно 10', (await rowOf(own))?.free === 10);

  // 3–4. Выдача больше остатка и кривое количество.
  const nIss = async () => (await admin.query(`SELECT count(*)::int AS n FROM tenant.marking_issues WHERE cabinet_id=$1 AND gtin_id=$2`, [CAB, gtinId])).rows[0].n;
  const before = await nIss();
  const big = await post(own, { action: 'issue', gtin_id: gtinId, qty: 11, recipient_text: '__smoke' });
  check('выдача 11 при 10 свободных → 400, free=10', big.status === 400 && big.data.free === 10, big);
  check('выдач не прибавилось, свободно по-прежнему 10', (await nIss()) === before && (await rowOf(own))?.free === 10);
  for (const qty of [0, 2.5, -5, 'abc']) {
    check(`qty=${qty} → 400`, (await post(own, { action: 'issue', gtin_id: gtinId, qty, recipient_text: 'x' })).status === 400);
  }

  // 5–6. Роли, списание, возврат, маска поставщика.
  const mgr = await tempUser('manager');
  const viewer = await tempUser('viewer');
  const codes1 = (await post(mgr, { action: 'issue_codes', issue_id: iss1 })).data.codes || [];
  check('коды выдачи — без полной строки КМ', codes1.length === 20 && codes1.every((c) => c.serialTail && !('full' in c)), codes1[0]);
  check('владелец: code_ids не списком → 400, ничего не вернулось',
    (await post(own, { action: 'return_issue', issue_id: iss1, code_ids: String(codes1[0].id) })).status === 400
    && (await post(mgr, { action: 'issue_codes', issue_id: iss1 })).data.codes.filter((c) => c.status === 'issued').length === 20);
  check('менеджер: вернуть в свободные → 403', (await post(mgr, { action: 'return_issue', issue_id: iss1 })).status === 403);
  const sp = await post(mgr, { action: 'spoil', code_ids: codes1.slice(0, 2).map((c) => c.id), reason: 'смоук: порван' });
  check('менеджер: списал 2 кода', sp.status === 200 && sp.data.count === 2, sp);
  check('списание без причины → 400', (await post(mgr, { action: 'spoil', code_ids: [codes1[5].id], reason: '' })).status === 400);
  const rt = await post(own, { action: 'return_issue', issue_id: iss1, code_ids: codes1.slice(2, 5).map((c) => c.id) });
  check('владелец: вернул 3 кода', rt.status === 200 && rt.data.count === 3, rt);
  const txt = await download(own, iss1, 'txt');
  const lines = txt.buf.toString('utf8').split('\n').filter(Boolean);
  check('TXT выдачи 1 — 15 строк (20 − 2 списано − 3 возвращено), с GS', txt.status === 200 && lines.length === 15 && lines.every((l) => l.includes(GS)), lines.length);
  check('свободно 13 после возврата', (await rowOf(own))?.free === 13);
  check('наблюдатель: скачать коды → 403', (await download(viewer, iss1, 'txt')).status === 403);
  check('наблюдатель: выдача → 403', (await post(viewer, { action: 'issue', gtin_id: gtinId, qty: 1, recipient_text: 'x' })).status === 403);
  const gm = await getJson(mgr);
  const mIss = gm.data.issues?.find((i) => i.id === iss1);
  check('менеджер видит получателя-поставщика условным именем', mIss?.recipient === SUP_ALIAS && !JSON.stringify(gm.data).includes(SUP_NAME), mIss?.recipient);
  check('владелец видит настоящее имя', (await getJson(own)).data.issues?.find((i) => i.id === iss1)?.recipient === SUP_NAME);
  check('в JSON страницы нет полных строк КМ', !JSON.stringify(gm.data).includes(serial(0)) && !JSON.stringify(gm.data).includes(T92));

  // 7. PDF и CSV.
  const pdf = await download(mgr, iss1, 'pdf');
  let pages = -1;
  try { pages = (await PDFDocument.load(pdf.buf)).getPageCount(); } catch (e) { console.error('pdf', e.message); }
  check('PDF выдачи 1 открывается, страниц = 15', pdf.status === 200 && pages === 15, [pdf.status, pages]);
  const p2 = await fetch(url(`?issue=${iss1}&format=pdf&part=2`), { headers: { cookie: own } });
  check('PDF part=2 при 15 кодах → 400 (нет такой части)', p2.status === 400, p2.status);
  const csv = await download(own, iss2, 'csv');
  check('CSV выдачи 2: заголовок + 20 строк', csv.status === 200 && csv.buf.toString('utf8').split('\r\n').filter(Boolean).length === 21);
  check('GTIN с кодами не удаляется → 400', (await post(own, { action: 'gtin_delete', id: gtinId })).status === 400);
} catch (e) {
  console.error(e);
  failed++;
} finally {
  if (gtinId) {
    await admin.query(`DELETE FROM tenant.marking_codes WHERE cabinet_id=$1 AND gtin_id=$2`, [CAB, gtinId]);
    await admin.query(`DELETE FROM tenant.marking_issues WHERE cabinet_id=$1 AND gtin_id=$2`, [CAB, gtinId]);
    await admin.query(`DELETE FROM tenant.marking_uploads WHERE cabinet_id=$1 AND gtin_id=$2`, [CAB, gtinId]);
  }
  await admin.query(`DELETE FROM tenant.marking_gtins WHERE cabinet_id=$1 AND gtin=$2`, [CAB, GTIN]);
  if (strayGtinId) await admin.query(`DELETE FROM tenant.marking_gtins WHERE cabinet_id=$1 AND id=$2
    AND NOT EXISTS (SELECT 1 FROM tenant.marking_codes c WHERE c.cabinet_id=$1 AND c.gtin_id=$2)`, [CAB, strayGtinId]);
  if (articleId) await admin.query(`DELETE FROM tenant.supplier_articles WHERE cabinet_id=$1 AND id=$2`, [CAB, articleId]);
  if (supId) await admin.query(`DELETE FROM tenant.suppliers WHERE cabinet_id=$1 AND id=$2`, [CAB, supId]);
  await supplierSweep(admin, CAB, supMark);
  for (const id of tempUsers) {
    await admin.query(`DELETE FROM auth.memberships WHERE user_id=$1`, [id]);
    await admin.query(`DELETE FROM auth.users WHERE user_id=$1`, [id]);
  }
  const left = (await admin.query(`SELECT count(*)::int AS n FROM tenant.marking_codes WHERE cabinet_id=$1 AND gtin=$2`, [CAB, GTIN])).rows[0].n;
  check('уборка: своих кодов не осталось', left === 0, left);
  const foreignAfter = await foreign();
  check('чужие строки marking_* не тронуты', JSON.stringify(foreignAfter) === JSON.stringify(foreignBefore), { foreignBefore, foreignAfter });
  await admin.end();
}
console.log(failed ? `\nFAILED: ${failed}` : '\nALL PASS');
process.exit(failed ? 1 : 0);
