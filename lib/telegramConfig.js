// lib/telegramConfig.js — бот и группа для утренней сводки (29.12.2026), настраивает владелец в «Настройках».
// Токен: auth.cabinets.external_keys.telegram_enc (pgcrypto, как ключи маркетплейсов); остальное — settings.telegram
// { bot, chat_id, chat_title, thread_id, thread_title, enabled, last_day, last_evening, last_sent_at }. Наружу токен не отдаётся никогда.
import { query } from "./db.js";

const masterKey = () => {
  const k = process.env.SAAS_CRED_MASTER_KEY;
  if (!k) throw new Error("не задан ключ шифрования SAAS_CRED_MASTER_KEY");
  return k;
};

export async function readTelegram(cabinetId) {
  const [r] = await query(
    `SELECT settings->'telegram' AS tg, external_keys->>'telegram_enc' AS enc FROM auth.cabinets WHERE cabinet_id = $1`, [cabinetId]);
  return { cfg: r?.tg || {}, hasToken: !!r?.enc };
}

export async function readTelegramToken(cabinetId) {
  const [r] = await query(`SELECT external_keys->>'telegram_enc' AS enc FROM auth.cabinets WHERE cabinet_id = $1`, [cabinetId]);
  if (!r?.enc) return null;
  const [d] = await query(`SELECT pgp_sym_decrypt($1::bytea, $2) AS token`, [r.enc, masterKey()]);
  return d.token;
}

export async function patchTelegram(cabinetId, patch) {
  await query(
    `UPDATE auth.cabinets SET settings = COALESCE(settings, '{}'::jsonb)
       || jsonb_build_object('telegram', COALESCE(settings->'telegram', '{}'::jsonb) || $1::jsonb) WHERE cabinet_id = $2`,
    [JSON.stringify(patch), cabinetId]);
}

export async function saveTelegramToken(cabinetId, token) {
  // ::text обязателен — урок D11 (AGENTS.md)
  const [e] = await query(`SELECT pgp_sym_encrypt($1, $2)::text AS enc`, [token, masterKey()]);
  await query(
    `UPDATE auth.cabinets SET external_keys = COALESCE(external_keys, '{}'::jsonb) || jsonb_build_object('telegram_enc', $1::text)
      WHERE cabinet_id = $2`, [e.enc, cabinetId]);
}

export async function removeTelegram(cabinetId) {
  await query(
    `UPDATE auth.cabinets SET external_keys = COALESCE(external_keys, '{}'::jsonb) - 'telegram_enc',
            settings = COALESCE(settings, '{}'::jsonb) - 'telegram' WHERE cabinet_id = $1`, [cabinetId]);
}

export const telegramEnabledCabinets = () => query(
  `SELECT cabinet_id, marketplaces FROM auth.cabinets
    WHERE status = 'active' AND settings->'telegram'->>'enabled' = 'true' AND external_keys->>'telegram_enc' IS NOT NULL ORDER BY 1`);
