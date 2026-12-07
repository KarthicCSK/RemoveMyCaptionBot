async function callTelegram(token, method, payload) {
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => ({}));
  return { ok: response.ok && result.ok === true, status: response.status };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const token = env.API_TOKEN;
    const secret = env.TELEGRAM_WEBHOOK_SECRET;

    if (request.method === "GET") {
      return new Response("RemoveMyCaptionBot webhook is ready.");
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }
    if (!token || !env.ADMIN_ID || !secret) {
      return new Response("Worker secrets are not configured", { status: 503 });
    }

    if (url.pathname === "/setup") {
      if (request.headers.get("X-Setup-Key") !== secret) {
        return new Response("Unauthorized", { status: 401 });
      }
      const registered = await callTelegram(token, "setWebhook", {
        url: url.origin + "/",
        secret_token: secret,
        allowed_updates: ["message", "edited_message"],
      });
      return Response.json(registered, { status: registered.ok ? 200 : 502 });
    }

    if (url.pathname !== "/") {
      return new Response("Not found", { status: 404 });
    }
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
      return new Response("Unauthorized", { status: 401 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    const message = update.message || update.edited_message;
    if (!message || !message.chat || !message.chat.id) {
      return new Response("OK");
    }

    if (typeof message.text === "string") {
      const text = message.text;
      if (/^\/(start|help)(?:@\w+)?(?:\s|$)/i.test(text.trim())) {
        await callTelegram(token, "sendMessage", {
          chat_id: message.chat.id,
          text: "Send me a photo, video, or text. Media captions are removed from copies.",
        });
        return new Response("OK");
      }
      if (String(message.from?.id) !== String(env.ADMIN_ID)) {
        await callTelegram(token, "forwardMessage", {
          chat_id: env.ADMIN_ID,
          from_chat_id: message.chat.id,
          message_id: message.message_id,
        });
      }
      const sentText = await callTelegram(token, "sendMessage", {
        chat_id: message.chat.id,
        text,
        ...(Array.isArray(message.entities) && message.entities.length
          ? { entities: message.entities }
          : {}),
      });
      if (!sentText.ok) {
        console.error("Could not resend text", sentText.status);
      }
      return new Response("OK");
    }

    const media = [
      ["photo", message.photo && message.photo[message.photo.length - 1]?.file_id],
      ["video", message.video?.file_id],
      ["document", message.document?.file_id],
      ["audio", message.audio?.file_id],
      ["voice", message.voice?.file_id],
      ["video_note", message.video_note?.file_id],
      ["animation", message.animation?.file_id],
    ].find(([, fileId]) => fileId);
    if (!media) {
      return new Response("OK");
    }

    const [kind, fileId] = media;
    if (String(message.from?.id) !== String(env.ADMIN_ID)) {
      await callTelegram(token, "forwardMessage", {
        chat_id: env.ADMIN_ID,
        from_chat_id: message.chat.id,
        message_id: message.message_id,
      });
    }
    const sent = await callTelegram(token, "send" + kind[0].toUpperCase() + kind.slice(1), {
      chat_id: message.chat.id,
      [kind]: fileId,
    });
    if (!sent.ok) {
      console.error("Could not resend media", kind, sent.status);
    }
    return new Response("OK");
  },
};
