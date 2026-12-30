// lib/telegramSend.js — вызов Bot API Telegram (29.12.2026). Токен в URL запроса, поэтому из ошибок он вырезается.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function tgCall(token, method, body, { tries = 5, fetchImpl = fetch, wait = sleep } = {}) {
  let last = "";
  for (let i = 0; i < tries; i++) {
    let pause = 5000 * 2 ** i; // 5, 10, 20, 40 с
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}),
        signal: AbortSignal.timeout(20000),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) return j.result;
      last = `${r.status} ${j.description || ""}`.trim();
      const moved = j.parameters?.migrate_to_chat_id; // группу превратили в супергруппу — номер сменился
      if (moved && body?.chat_id && String(body.chat_id) !== String(moved)) {
        body = { ...body, chat_id: moved };
        pause = 0;
      } else if (r.status !== 429 && r.status < 500) break; // неверный токен/группа — повтор не поможет
      if (j.parameters?.retry_after) pause = Math.max(pause, j.parameters.retry_after * 1000);
    } catch (e) {
      last = [e.message, e.cause?.code].filter(Boolean).join(" ");
    }
    if (i < tries - 1) await wait(pause);
  }
  throw new Error(`Telegram ${method}: ${last.split(token).join("***")}`);
}
