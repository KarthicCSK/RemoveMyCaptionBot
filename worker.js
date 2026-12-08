import { DurableObject } from "cloudflare:workers";

const ALBUM_PREFIX = "album:";
const ALBUM_SETTLE_MS = 1800;
const ALBUM_RETRY_MS = 5000;
const MAX_RECENT_UPDATES = 512;

async function callTelegram(token, method, payload) {
  try {
    const response = await fetch(
      "https://api.telegram.org/bot" + token + "/" + method,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    const result = await response.json().catch(() => ({}));
    return {
      ok: response.ok && result.ok === true,
      status: response.status,
      description: result.description,
    };
  } catch (error) {
    console.error("Telegram request failed", method, String(error));
    return { ok: false, status: 0 };
  }
}

function getMedia(message) {
  const options = [
    ["photo", message.photo?.[message.photo.length - 1]?.file_id],
    ["video", message.video?.file_id],
    ["document", message.document?.file_id],
    ["audio", message.audio?.file_id],
    ["voice", message.voice?.file_id],
    ["video_note", message.video_note?.file_id],
    ["animation", message.animation?.file_id],
  ];
  const found = options.find(([, fileId]) => fileId);
  if (!found) return null;
  return {
    kind: found[0],
    fileId: found[1],
    caption: typeof message.caption === "string" ? message.caption : null,
    captionEntities: Array.isArray(message.caption_entities)
      ? message.caption_entities
      : null,
  };
}

function getTargets(message, adminId, groupId) {
  return [...new Set(
    [message.chat.id, adminId, groupId]
      .filter((id) => id !== undefined && id !== null && String(id) !== "")
      .map(String),
  )];
}

function sendMethod(kind) {
  return "send" + kind.split("_").map((part) =>
    part.charAt(0).toUpperCase() + part.slice(1),
  ).join("");
}

function userIdLabel(userId) {
  return `User ID: ${userId}`;
}

async function sendAdminUserId(token, target, senderId) {
  if (!senderId) return;
  const result = await callTelegram(token, "sendMessage", {
    chat_id: target,
    text: userIdLabel(senderId),
  });
  if (!result.ok) {
    console.error("Could not send sender ID", target, result.status);
  }
}

async function forwardOneToAdmin(token, target, sourceChatId, messageId, senderId) {
  const result = await callTelegram(token, "forwardMessage", {
    chat_id: target,
    from_chat_id: sourceChatId,
    message_id: messageId,
  });
  if (result.ok) await sendAdminUserId(token, target, senderId);
  return result;
}

async function forwardAlbumToAdmin(token, target, sourceChatId, items, senderId) {
  const result = await callTelegram(token, "forwardMessages", {
    chat_id: target,
    from_chat_id: sourceChatId,
    message_ids: items.map((item) => item.messageId),
  });
  if (result.ok) await sendAdminUserId(token, target, senderId);
  return result;
}

function getCaptionPayload(media, preserveCaption, senderId) {
  const captionParts = [];
  if (preserveCaption && media.caption) captionParts.push(media.caption);
  if (senderId) captionParts.push(userIdLabel(senderId));
  if (!captionParts.length) return {};

  return {
    caption: captionParts.join("\n\n"),
    ...(preserveCaption && media.captionEntities?.length
      ? { caption_entities: media.captionEntities }
      : {}),
  };
}

async function sendOne(token, target, media, { preserveCaption = false, senderId = null } = {}) {
  if (senderId && media.kind === "video_note") {
    const labelResult = await callTelegram(token, "sendMessage", {
      chat_id: target,
      text: userIdLabel(senderId),
    });
    if (!labelResult.ok) {
      console.error("Could not send sender ID", target, labelResult.status);
    }
  }

  return callTelegram(token, sendMethod(media.kind), {
    chat_id: target,
    [media.kind]: media.fileId,
    ...(media.kind !== "video_note"
      ? getCaptionPayload(media, preserveCaption, senderId)
      : {}),
  });
}

function canSendAsAlbum(items) {
  if (items.length < 2 || items.length > 10) return false;
  const kinds = new Set(items.map((item) => item.kind));
  if ([...kinds].every((kind) => kind === "photo" || kind === "video")) {
    return true;
  }
  return kinds.size === 1 && (kinds.has("document") || kinds.has("audio"));
}

async function sendAlbumToTarget(
  token,
  target,
  items,
  { preserveCaption = false, senderId = null } = {},
) {
  if (canSendAsAlbum(items)) {
    return callTelegram(token, "sendMediaGroup", {
      chat_id: target,
      media: items.map((item, index) => ({
        type: item.kind,
        media: item.fileId,
        ...getCaptionPayload(
          item,
          preserveCaption,
          senderId && index === 0 ? senderId : null,
        ),
      })),
    });
  }

  let allOk = true;
  if (senderId) {
    const labelResult = await callTelegram(token, "sendMessage", {
      chat_id: target,
      text: userIdLabel(senderId),
    });
    allOk = labelResult.ok;
  }
  for (const item of items) {
    const result = await sendOne(token, target, item, { preserveCaption });
    allOk = allOk && result.ok;
  }
  return { ok: allOk, status: allOk ? 200 : 502 };
}

export class BotState extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.serial = Promise.resolve();
  }

  runSerial(work) {
    const result = this.serial.then(work, work);
    this.serial = result.catch(() => {});
    return result;
  }

  async fetch(request) {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    return this.runSerial(async () => {
      await this.processUpdate(update);
      return new Response("OK");
    });
  }

  async processUpdate(update) {
    const updateId = update?.update_id;
    if (Number.isInteger(updateId)) {
      const recent = (await this.ctx.storage.get("recentUpdateIds")) || [];
      if (recent.includes(updateId)) return;
      recent.push(updateId);
      await this.ctx.storage.put(
        "recentUpdateIds",
        recent.slice(-MAX_RECENT_UPDATES),
      );
    }

    const message = update?.message;
    if (!message?.chat?.id || !message.message_id) return;

    const text = typeof message.text === "string" ? message.text : null;
    if (text !== null) {
      await this.processText(message, text);
      return;
    }

    const media = getMedia(message);
    if (!media) return;

    const groupId = message.media_group_id;
    if (groupId && ["photo", "video", "document", "audio"].includes(media.kind)) {
      await this.queueAlbumMessage(message, media, String(groupId));
      return;
    }

    const groupChatId = await this.ctx.storage.get("groupChatId");
    const targets = getTargets(message, this.env.ADMIN_ID, groupChatId);
    const senderId = message.from?.id == null ? null : String(message.from.id);
    for (const target of targets) {
      const isAdmin = target === String(this.env.ADMIN_ID);
      const isGroup = groupChatId != null && target === String(groupChatId);
      let result;
      if (isAdmin) {
        result = await forwardOneToAdmin(
          this.env.API_TOKEN,
          target,
          message.chat.id,
          message.message_id,
          senderId,
        );
        if (!result.ok) {
          result = await sendOne(this.env.API_TOKEN, target, media, {
            preserveCaption: true,
            senderId,
          });
        }
      } else {
        result = await sendOne(this.env.API_TOKEN, target, media, {
          preserveCaption: isGroup,
        });
      }
      if (!result.ok) {
        console.error("Could not resend media", media.kind, target, result.status);
      }
    }
  }

  async processText(message, text) {
    if (/^\/(start|help)(?:@\w+)?(?:\s|$)/i.test(text.trim())) {
      await callTelegram(this.env.API_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text:
          "Send me text or media. Media captions are removed only from the copy sent back to you. The admin gets files forwarded with their original source and your Telegram user ID; the configured group keeps the original caption.\n\n" +
          "To set the destination group, the admin should send /setgroup@RemoveMyCaptionBot in that group.",
      });
      return;
    }

    if (/^\/groupstatus(?:@\w+)?(?:\s|$)/i.test(text.trim())) {
      if (String(message.from?.id) !== String(this.env.ADMIN_ID)) return;
      const groupChatId = await this.ctx.storage.get("groupChatId");
      await callTelegram(this.env.API_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text: groupChatId
          ? `Destination group is configured (chat ID ${groupChatId}). Use /testgroup@RemoveMyCaptionBot to check sending.`
          : "No destination group is configured yet. Send /setgroup@RemoveMyCaptionBot from the destination group as the admin.",
      });
      return;
    }

    if (/^\/testgroup(?:@\w+)?(?:\s|$)/i.test(text.trim())) {
      if (String(message.from?.id) !== String(this.env.ADMIN_ID)) return;
      const groupChatId = await this.ctx.storage.get("groupChatId");
      if (!groupChatId) {
        await callTelegram(this.env.API_TOKEN, "sendMessage", {
          chat_id: message.chat.id,
          text: "No destination group is configured. Send /setgroup@RemoveMyCaptionBot in the group first.",
        });
        return;
      }
      const result = await callTelegram(this.env.API_TOKEN, "sendMessage", {
        chat_id: groupChatId,
        text: "✅ RemoveMyCaptionBot group delivery test. Group sending is working.",
      });
      await callTelegram(this.env.API_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text: result.ok
          ? "Group test succeeded. The bot can send messages to the configured group."
          : `Group test failed (${result.status}): ${result.description || "Telegram returned no error details."} Check that the bot is still in the group and can send messages.`,
      });
      return;
    }

    if (/^\/setgroup(?:@\w+)?(?:\s|$)/i.test(text.trim())) {
      if (String(message.from?.id) !== String(this.env.ADMIN_ID)) return;
      if (!["group", "supergroup"].includes(message.chat.type)) {
        await callTelegram(this.env.API_TOKEN, "sendMessage", {
          chat_id: message.chat.id,
          text: "Run /setgroup@RemoveMyCaptionBot inside the destination group.",
        });
        return;
      }
      await this.ctx.storage.put("groupChatId", String(message.chat.id));
      const result = await callTelegram(this.env.API_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text: "This group is now configured as a copy destination.",
      });
      if (!result.ok) {
        await callTelegram(this.env.API_TOKEN, "sendMessage", {
          chat_id: this.env.ADMIN_ID,
          text: `The group ID was saved, but I could not post the confirmation in that group (${result.status}): ${result.description || "Telegram returned no error details."} Send /testgroup@RemoveMyCaptionBot here after fixing the group's bot permissions.`,
        });
      }
      return;
    }

    const groupChatId = await this.ctx.storage.get("groupChatId");
    const targets = getTargets(message, this.env.ADMIN_ID, groupChatId);
    for (const target of targets) {
      const result = await callTelegram(this.env.API_TOKEN, "sendMessage", {
        chat_id: target,
        text,
        ...(Array.isArray(message.entities) && message.entities.length
          ? { entities: message.entities }
          : {}),
      });
      if (!result.ok) {
        console.error("Could not resend text", target, result.status);
      }
    }
  }

  async queueAlbumMessage(message, media, groupId) {
    const key = ALBUM_PREFIX + encodeURIComponent(String(message.chat.id)) + ":" +
      encodeURIComponent(groupId);
    const configuredGroupId = await this.ctx.storage.get("groupChatId");
    const existing = (await this.ctx.storage.get(key)) || {
      chatId: String(message.chat.id),
      senderId: message.from?.id == null ? null : String(message.from.id),
      groupChatId: configuredGroupId == null ? null : String(configuredGroupId),
      targets: getTargets(
        message,
        this.env.ADMIN_ID,
        configuredGroupId,
      ),
      items: [],
      sentTargets: [],
      dueAt: 0,
    };

    if (!existing.items.some((item) => item.messageId === message.message_id) &&
        existing.items.length < 10) {
      existing.items.push({
        messageId: message.message_id,
        kind: media.kind,
        fileId: media.fileId,
        caption: media.caption,
        captionEntities: media.captionEntities,
      });
    }
    existing.dueAt = Date.now() + ALBUM_SETTLE_MS;
    await this.ctx.storage.put(key, existing);

    const currentAlarm = await this.ctx.storage.getAlarm();
    const scheduledAt = Math.min(currentAlarm || existing.dueAt, existing.dueAt);
    await this.ctx.storage.setAlarm(scheduledAt);
  }

  async alarm() {
    return this.runSerial(async () => {
      const now = Date.now();
      const pending = await this.ctx.storage.list({ prefix: ALBUM_PREFIX });
      let nextAlarm = null;

      for (const [key, album] of pending) {
        if (album.dueAt > now) {
          nextAlarm = nextAlarm === null ? album.dueAt : Math.min(nextAlarm, album.dueAt);
          continue;
        }

        if (!album.items.length) {
          await this.ctx.storage.delete(key);
          continue;
        }

        const items = album.items;
        const groupChatId = album.groupChatId ?? await this.ctx.storage.get("groupChatId");
        for (const target of album.targets) {
          if (album.sentTargets.includes(target)) continue;
          const isAdmin = target === String(this.env.ADMIN_ID);
          const isGroup = groupChatId != null && target === String(groupChatId);
          let result;
          if (isAdmin) {
            result = await forwardAlbumToAdmin(
              this.env.API_TOKEN,
              target,
              album.chatId,
              items,
              album.senderId,
            );
            if (!result.ok) {
              result = await sendAlbumToTarget(this.env.API_TOKEN, target, items, {
                preserveCaption: true,
                senderId: album.senderId,
              });
            }
          } else {
            result = await sendAlbumToTarget(this.env.API_TOKEN, target, items, {
              preserveCaption: isGroup,
            });
          }
          if (result.ok) {
            album.sentTargets.push(target);
            await this.ctx.storage.put(key, album);
          } else {
            console.error("Could not send album", target, result.status);
          }
        }

        if (album.sentTargets.length === album.targets.length) {
          await this.ctx.storage.delete(key);
        } else {
          album.dueAt = Date.now() + ALBUM_RETRY_MS;
          await this.ctx.storage.put(key, album);
          nextAlarm = nextAlarm === null ? album.dueAt : Math.min(nextAlarm, album.dueAt);
        }
      }

      if (nextAlarm === null) {
        await this.ctx.storage.deleteAlarm();
      } else {
        await this.ctx.storage.setAlarm(nextAlarm);
      }
    });
  }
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
    if (!token || !env.ADMIN_ID || !secret || !env.BOT_STATE) {
      return new Response("Worker secrets or bindings are not configured", {
        status: 503,
      });
    }

    if (url.pathname === "/setup") {
      if (request.headers.get("X-Setup-Key") !== secret) {
        return new Response("Unauthorized", { status: 401 });
      }
      const registered = await callTelegram(token, "setWebhook", {
        url: url.origin + "/",
        secret_token: secret,
        allowed_updates: ["message"],
      });
      return Response.json(registered, { status: registered.ok ? 200 : 502 });
    }

    if (url.pathname !== "/") {
      return new Response("Not found", { status: 404 });
    }
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
      return new Response("Unauthorized", { status: 401 });
    }

    const id = env.BOT_STATE.idFromName("remove-my-caption-bot");
    const stub = env.BOT_STATE.get(id);
    return stub.fetch("https://bot-state.internal/update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: await request.text(),
    });
  },
};
