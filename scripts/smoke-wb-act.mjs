// scripts/smoke-wb-act.mjs — смоук «Акт приёмки WB → CSV для ЧЗ» (роут marking/wb-act). Только чтение: в БД не пишет.
// Запуск: node scripts/smoke-wb-act.mjs 1 [путь к настоящему акту .xlsx] [base]
// Акт — синтетический (коды выдуманные); с путём к настоящему акту дополнительно печатает его итог.
import { readFileSync } from 'node:fs';
import { sealData } from 'iron-session';
import ExcelJS from 'exceljs';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { query } = await import('../lib/db.js');

const CAB = Number(process.argv[2] || 1);
if (CAB !== 1) { console.error('смоук — только кабинет #1'); process.exit(2); }
const REAL = process.argv[3] || null;
const BASE = process.argv[4] || 'http://127.0.0.1:3200';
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
const send = async (cookie, buf, name) => {
  const fd = new FormData();
  fd.append('file', new Blob([buf]), name);
  const r = await fetch(`${BASE}/api/cabinets/${CAB}/marking/wb-act`, { method: 'POST', headers: cookie ? { cookie } : {}, body: fd });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};

async function xlsx(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Акт принятого товара');
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const G = '04630726569343';
const codes = ['AbC,12"dEf45', 'XyZ1234567890', 'Qwe%rt*y;Ui0P'].map((s) => `01${G}21${s}`);
const act = await xlsx([
  [], [null, 'Акт приемки товара № 900001'], [null, '"23" 12 2026г.'], [],
  ['№ п\\п', 'Товар (наименование)', 'Ед. изм.', 'Фактически принято'],
  [null, null, null, 'баркод', 'артикул продавца', 'сорт, размер', 'КИЗ', 'ШК короба', 'кол-во'],
  ['1', '2', '3', '4', '5', '6', '7', '8'],
  ...codes.map((c, i) => [i + 1, 'Бюстгальтеры', 'шт.', 2054857316553, '__smoke-art', 'S', c, 'BOX', 1]),
  ['Итого', null, null, null, null, null, null, null, 3],
]);

const users = await query(`SELECT user_id, role FROM auth.memberships WHERE cabinet_id = $1 AND role IN ('owner','manager') ORDER BY role DESC, user_id`, [CAB]);
const owner = users.find((u) => u.role === 'owner'), manager = users.find((u) => u.role === 'manager');

const anon = await send(null, act, 'act.xlsx');
check('без входа → 401', anon.status === 401, anon);

const own = await cookieFor(owner.user_id);
const r = await send(own, act, 'act.xlsx');
check('владелец → 200', r.status === 200, r);
check('номер и дата акта', r.j.actNo === '900001' && r.j.actDate === '23.12.2026', r.j);
check('3 кода, 1 GTIN, без предупреждений', r.j.count === 3 && r.j.groups?.length === 1 && r.j.warnings?.length === 0, r.j);
check('CSV в формате WB', r.j.csv === `1,,,3,796,без НДС,КИЗ,"010463072656934321AbC,12""dEf45",${codes[1]},${codes[2]}\n`, r.j.csv);
check('имя файла', r.j.fileName === 'chestniy-znak-900001.csv', r.j.fileName);

if (manager) {
  const m = await send(await cookieFor(manager.user_id), act, 'act.xlsx');
  check('менеджер → 200', m.status === 200, m);
}
const noKiz = await send(own, await xlsx([['номер поставки', 'код короба', 'баркод товара']]), 'Incongruity report.xlsx');
check('xlsx без «КИЗ» → 400 с объяснением', noKiz.status === 400 && /КИЗ/.test(noKiz.j.error), noKiz);
const txt = await send(own, Buffer.from('hello'), 'act.txt');
check('не .xlsx → 400', txt.status === 400, txt);
const broken = await send(own, Buffer.from('not a zip'), 'act.xlsx');
check('битый xlsx → 400', broken.status === 400, broken);

if (REAL) {
  const x = await send(own, readFileSync(REAL), 'real.xlsx');
  console.log(`настоящий акт: ${x.status} № ${x.j.actNo} от ${x.j.actDate}, кодов ${x.j.count}, GTIN ${x.j.groups?.length}, предупреждения: ${JSON.stringify(x.j.warnings)}`);
  check('настоящий акт разобран', x.status === 200 && x.j.count > 0, x.j.error);
}
console.log(failed ? `FAILED: ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
