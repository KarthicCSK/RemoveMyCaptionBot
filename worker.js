async function callTelegram(env, method, payload) {
  const response = await fetch("https://api.telegram.org/bot" + env.API_TOKEN + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) {
    throw new Error(result.description || "Telegram API request failed");
  }
  return result.result;
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function getMedia(message) {
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    return { method: "sendPhoto", field: "photo", fileId: message.photo.at(-1).file_id };
  }
  for (const [type, method] of [
    ["video", "sendVideo"],
    ["document", "sendDocument"],
    ["audio", "sendAudio"],
    ["voice", "sendVoice"],
  ]) {
    if (message[type]?.file_id) {
      return { method, field: type, fileId: message[type].file_id };
    }
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/") return new Response("Not found", { status: 404 });
    if (request.method === "GET") {
      return new Response("RemoveMyCaptionBot webhook is online", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    if (request.method !== "POST") {
      return jsonResponse(405, { ok: false, error: "POST required" });
    }

    if (!env.API_TOKEN || !env.ADMIN_ID || !env.TELEGRAM_WEBHOOK_SECRET) {
      console.error("Missing API_TOKEN, ADMIN_ID, or TELEGRAM_WEBHOOK_SECRET.");
      return jsonResponse(500, { ok: false, error: "Bot configuration is incomplete" });
    }
    if (request.headers.get("x-telegram-bot-api-secret-token") !== env.TELEGRAM_WEBHOOK_SECRET) {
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
        await callTelegram(env, "sendMessage", {
          chat_id: message.chat.id,
          text: "👋 வணக்கம்!\nஎனக்கு Photo / Video / Document / Audio / Voice அனுப்புங்கள்.\nநான் caption-ஐ remove செய்து clean copy உங்களுக்கு அனுப்புவேன்.\n\nSend Any Files",
        });
      } catch (error) {
        console.error("Welcome reply failed:", error.message);
      }
      return jsonResponse(200, { ok: true });
    }

    const media = getMedia(message);
    if (!media) return jsonResponse(200, { ok: true });

    try {
      await callTelegram(env, "forwardMessage", {
        chat_id: env.ADMIN_ID,
        from_chat_id: message.chat.id,
        message_id: message.message_id,
      });
    } catch (error) {
      console.error("Forward to admin failed:", error.message);
    }

    try {
      await callTelegram(env, media.method, {
        chat_id: message.chat.id,
        [media.field]: media.fileId,
      });
    } catch (error) {
      console.error("Clean media reply failed:", error.message);
    }

    return jsonResponse(200, { ok: true });
  },
};
