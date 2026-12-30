#!/usr/bin/env node
// Сводки в Telegram (спека 2026-12-29-telegram-digest-design.md). Бот и группа — «Настройки» → «Сводка в Telegram».
//   node scripts/telegram-digest.mjs            — показать утренний отчёт кабинета 1, НЕ отправлять
//   node scripts/telegram-digest.mjs --evening  — показать вечерний прогноз, НЕ отправлять
//   … --send — отправить всем кабинетам, где включено (раз в день; зовут таймеры). Утром, пока данные за вчера неполные,
//     ждёт следующего тика (07:00, 07:30); с 07:55 отправляет как есть с пометкой, чего не хватает.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
for (const l of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const { query, withTenant } = await import('../lib/db.js');
const { readTelegram, readTelegramToken, telegramEnabledCabinets } = await import('../lib/telegramConfig.js');
const { digestDay, loadDigest, loadEvening, missingData, onlyOzonLate, sendDigest } = await import('../lib/telegramDigestData.js');
const { mskToday } = await import('../lib/dayForecastData.js');
const args = new Set(process.argv.slice(2));
const kind = args.has('--evening') ? 'evening' : 'morning';
const ROOT = new URL('..', import.meta.url).pathname;

// shopTax — как в lib/withCabinet.js
async function loadCabinet(id) {
  const [c] = await query('SELECT cabinet_id, marketplaces FROM auth.cabinets WHERE cabinet_id = $1', [id]);
  const shops = await query('SELECT mp_code, tax_mode FROM auth.shops WHERE cabinet_id = $1 AND is_active = true ORDER BY shop_id', [id]);
  return { ...c, cabinet_id: Number(id), shopTax: Object.fromEntries(shops.map((s) => [s.mp_code, s.tax_mode || null])) };
}

// Утром: чего не хватает; хранение Ozon дозапрашиваем сами (≈ 1 мин, пишет обычный сборщик начислений).
async function morningMissing(cabinet) {
  const check = () => withTenant(cabinet.cabinet_id, () => missingData(cabinet));
  const missing = await check();
  if (!onlyOzonLate(missing)) return missing;
  const r = spawnSync('worker/run_saas_collect.sh', ['digest'], { cwd: ROOT, stdio: 'ignore', timeout: 300000 });
  if (r.status !== 0) console.error(`дозапрос начислений Ozon: код ${r.status}`);
  return check();
}

let failed = 0;
try {
  if (!args.has('--send')) {
    const cabinet = await loadCabinet(1);
    console.log((await withTenant(1, () => (kind === 'evening' ? loadEvening : loadDigest)(cabinet))).text);
  } else {
    const list = await telegramEnabledCabinets();
    if (!list.length) console.log('сводка нигде не включена');
    const final = new Date().toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' }) >= '07:55';
    for (const { cabinet_id } of list) {
      const id = Number(cabinet_id);
      try {
        const { cfg } = await readTelegram(id);
        const day = kind === 'evening' ? mskToday() : digestDay();
        if ((kind === 'evening' ? cfg.last_evening : cfg.last_day) === day) { console.log(`кабинет ${id}: ${kind} за ${day} уже отправлен`); continue; }
        if (!cfg.chat_id) throw new Error('не выбрана группа');
        const token = await readTelegramToken(id), cabinet = await loadCabinet(id);
        if (kind === 'morning') {
          const missing = await morningMissing(cabinet);
          if (missing.length && !final) { console.log(`кабинет ${id}: жду данные (${missing.join(', ')})`); continue; }
        }
        console.log(`кабинет ${id}: ${kind} отправлен за ${await withTenant(id, () => sendDigest(cabinet, { kind, token, chatId: cfg.chat_id, threadId: cfg.thread_id }))}`);
      } catch (e) { failed++; console.error(`[telegram-digest] кабинет ${id}: ${e.message}`); }
    }
  }
} catch (e) { failed++; console.error(`[telegram-digest] ${e.message}`); }
process.exit(failed ? 1 : 0);
