// /api/cabinets/[id]/telegram — бот и группа утренней сводки (29.12.2026). Только owner. Токен наружу не отдаётся.
import { NextResponse } from "next/server";
import { withCabinet } from "@/lib/withCabinet.js";
import { patchTelegram, readTelegram, readTelegramToken, removeTelegram, saveTelegramToken } from "@/lib/telegramConfig.js";
import { groupsFromUpdates, parseTopicLink, TOKEN_RE } from "@/lib/telegramDigest.js";
import { sendDigest } from "@/lib/telegramDigestData.js";
import { tgCall } from "@/lib/telegramSend.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error, status = 400) => NextResponse.json({ error }, { status });
async function state(id, extra = {}) {
  const { cfg, hasToken } = await readTelegram(id);
  return NextResponse.json({
    has_token: hasToken, bot: cfg.bot || null, chat_id: cfg.chat_id || null, chat_title: cfg.chat_title || null,
    thread_id: cfg.thread_id || null, thread_title: cfg.thread_title || null, is_forum: !!cfg.is_forum,
    enabled: !!cfg.enabled, last_sent_at: cfg.last_sent_at || null, ...extra,
  });
}

export const GET = withCabinet(async (req, { cabinet }) => state(cabinet.cabinet_id), { requireRole: 'owner' });

export const POST = withCabinet(async (req, { cabinet }) => {
  const id = cabinet.cabinet_id;
  const b = await req.json();
  const once = { tries: 1 }; // человек ждёт ответа — без долгих повторов
  try {
    if (b.action === "remove") { await removeTelegram(id); return state(id); }
    if (b.action === "save_token") {
      const token = String(b.token || "").trim();
      if (!TOKEN_RE.test(token)) return bad("Это не похоже на токен. Он выглядит так: 123456789:ABC… — скопируйте его целиком из @BotFather");
      const me = await tgCall(token, "getMe", {}, once); // неверный токен не сохраняем
      const old = (await readTelegram(id)).cfg;
      await saveTelegramToken(id, token);
      const patch = { bot: me.username };
      if (old.bot !== me.username) Object.assign(patch, { chat_id: null, chat_title: null, thread_id: null, thread_title: null, is_forum: false, enabled: false }); // другой бот — группу выбрать заново
      await patchTelegram(id, patch);
      return state(id);
    }
    const token = await readTelegramToken(id);
    if (!token) return bad("Сначала сохраните токен бота");
    if (b.action === "find_groups") return state(id, { groups: groupsFromUpdates(await tgCall(token, "getUpdates", {}, once)) });
    if (b.action === "set_chat") {
      const link = b.link ? parseTopicLink(b.link) : null;
      if (b.link && !link) return bad("Не похоже на ссылку раздела. Она выглядит так: https://t.me/c/1234567890/12");
      const thread = link ? link.thread : Number(b.thread_id) || null;
      const chat = await tgCall(token, "getChat", { chat_id: link ? link.chat : String(b.chat_id || "") }, once);
      if (chat.type === "private") return bad("Нужна группа, а не личный чат");
      // «печатает…» в разделе: ничего не пишет, но раздел, которого нет, Telegram отклонит
      if (thread) await tgCall(token, "sendChatAction", { chat_id: chat.id, message_thread_id: thread, action: "typing" }, once);
      await patchTelegram(id, { chat_id: String(chat.id), chat_title: chat.title || String(chat.id), is_forum: !!chat.is_forum,
        thread_id: thread, thread_title: thread ? String(b.thread_title || `раздел №${thread}`).slice(0, 128) : null });
      return state(id);
    }
    const { cfg } = await readTelegram(id);
    if (!cfg.chat_id) return bad("Сначала выберите группу");
    if (b.action === "set_enabled") { await patchTelegram(id, { enabled: b.enabled === true }); return state(id); }
    if (b.action === "send_now") { await sendDigest(cabinet, { kind: b.kind === "evening" ? "evening" : "morning", token, chatId: cfg.chat_id, threadId: cfg.thread_id, tries: 1 }); return state(id); }
    return bad("неизвестное действие");
  } catch (e) {
    console.error("[telegram]", e.message);
    if (/^Telegram \w+: 40[14]/.test(e.message)) return bad("Telegram не принял токен. Проверьте, что скопировали его целиком");
    if (/thread not found|TOPIC_/i.test(e.message)) return bad("В группе нет такого раздела. Выберите раздел заново");
    if (/^Telegram \w+: 40[03]/.test(e.message)) return bad("Бот не может писать в эту группу. Проверьте, что он добавлен в неё, и выберите группу заново");
    return bad(e.message, 502);
  }
}, { requireRole: 'owner' });
