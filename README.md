# RemoveMyCaptionBot

Telegram bot that removes media captions only from the copy it returns to the sender.

## Cloudflare Workers deployment

`worker.js` handles Telegram webhooks. Durable Objects collect Telegram album updates for a short settle window, then send each album together to the sender, `ADMIN_ID`, and the configured group. The sender's copy has captions removed; group copies keep original captions. Admin copies are forwarded natively so Telegram can show the original forward source and caption, and also include the sender's numeric Telegram user ID. Standalone messages stay standalone. The `BOT_STATE` binding and first SQLite-backed Durable Object migration are declared in `wrangler.toml`.

Deploy with Wrangler while keeping secrets and other variables already configured in the Cloudflare dashboard:

    pnpm dlx wrangler deploy --keep-vars

Keep `API_TOKEN`, `ADMIN_ID`, and `TELEGRAM_WEBHOOK_SECRET` in Cloudflare as encrypted secrets. After deployment, open `@RemoveMyCaptionBot` in the destination group and send `/setgroup@RemoveMyCaptionBot` as the admin. The group must allow the bot to read incoming messages and send media; promote the bot to admin if the group privacy setting prevents it from seeing ordinary messages.

In the admin's private chat with the bot, `/groupstatus@RemoveMyCaptionBot` checks whether a destination group is saved. `/testgroup@RemoveMyCaptionBot` sends a test message to that group and reports Telegram's error if delivery fails.

## Netlify deployment

Netlify uses the webhook-based Node.js function in netlify/functions/telegram.mjs. The original Python polling worker remains available for hosts that support persistent workers.

Set these environment variables in Netlify:

- API_TOKEN: a fresh Telegram bot token from BotFather. Keep it out of GitHub and chat.
- ADMIN_ID: numeric Telegram user or group ID; a username such as @username is not accepted.
- TELEGRAM_WEBHOOK_SECRET: random 32+ character value using letters, numbers, underscore, or hyphen. Use the same value when setting the webhook.

The bot sends each photo, video, document, audio, or voice message to ADMIN_ID with the sender's numeric Telegram user ID, then sends a copy back to the sender without its caption. The admin must open the bot and press Start once.

After deployment, register this URL with Telegram, replacing YOUR-SITE with the Netlify subdomain:

https://YOUR-SITE.netlify.app/.netlify/functions/telegram

To call Telegram's setWebhook API without putting the token in shell history:

    python3 - <<'PY'
    import getpass, json, urllib.parse, urllib.request

    site = input("Netlify site URL (https://...): ").rstrip("/")
    token = getpass.getpass("Telegram bot token: ")
    secret = getpass.getpass("TELEGRAM_WEBHOOK_SECRET: ")
    data = urllib.parse.urlencode({
        "url": site + "/.netlify/functions/telegram",
        "secret_token": secret,
    }).encode()
    request = urllib.request.Request(
        "https://api.telegram.org/bot" + token + "/setWebhook",
        data=data,
        method="POST",
    )
    with urllib.request.urlopen(request) as response:
        print(json.load(response))
    PY
