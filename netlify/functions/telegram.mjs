async function callTelegram(token, method, payload) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) {
    throw new Error(result.description || `Telegram API returned HTTP ${response.status}`);
  }
  return result.result;
}

function mediaFor(message) {
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    return { method: "sendPhoto", field: "photo", fileId: message.photo.at(-1).file_id };
  }
  for (const [type, method] of [["video", "sendVideo"], ["document", "sendDocument"], ["audio", "sendAudio"], ["voice", "sendVoice"]]) {
    if (message[type]?.file_id) return { method, field: type, fileId: message[type].file_id };
  }
  return null;
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export default async (request) => {
  if (request.method !== "POST") return jsonResponse(405, { ok: false, error: "POST required" });

  const token = process.env.API_TOKEN;
  const adminId = process.env.ADMIN_ID;
  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!token || !adminId || !webhookSecret || !/^-?\d+$/.test(adminId)) {
    console.error("Missing or invalid API_TOKEN, ADMIN_ID, or TELEGRAM_WEBHOOK_SECRET.");
    return jsonResponse(500, { ok: false, error: "Bot configuration is incomplete" });
  }

  if (request.headers.get("x-telegram-bot-api-secret-token") !== webhookSecret) {
    return jsonResponse(401, { ok: false, error: "Invalid webhook secret" });
  }

  let update;
  try {
    update = await request.json();
  } catch {
    return jsonResponse(400, { ok: false, error: "Invalid JSON" });
  }

  const message = update.message;
  if (!message?.chat?.id) return jsonResponse(200, { ok: true });

  if (typeof message.text === "string" && /^\/(start|help)(?:@\w+)?(?:\s|$)/.test(message.text)) {
    try {
      await callTelegram(token, "sendMessage", {
        chat_id: message.chat.id,
        text: "👋 வணக்கம்!\nஎனக்கு Photo / Video / Document / Audio / Voice அனுப்புங்கள்.\nநான் caption-ஐ remove செய்து clean copy உங்களுக்கு அனுப்புவேன்.\n\nSend Any Files",
      });
    } catch (error) {
      console.error("Welcome reply failed:", error.message);
    }
    return jsonResponse(200, { ok: true });
  }

  const media = mediaFor(message);
  if (!media) return jsonResponse(200, { ok: true });

  try {
    await callTelegram(token, "forwardMessage", {
      chat_id: adminId,
      from_chat_id: message.chat.id,
      message_id: message.message_id,
    });
  } catch (error) {
    console.error("Forward to admin failed:", error.message);
  }

  try {
    await callTelegram(token, media.method, {
      chat_id: message.chat.id,
      [media.field]: media.fileId,
    });
  } catch (error) {
    console.error("Clean media reply failed:", error.message);
  }

  // Acknowledge updates to prevent webhook retries from duplicating the forward.
  return jsonResponse(200, { ok: true });
};
