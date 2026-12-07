# RemoveMyCaptionBot

Telegram bot that returns photos and media without their caption.

## Netlify deployment

Netlify uses the webhook-based Node.js function in netlify/functions/telegram.mjs. The original Python polling worker remains available for hosts that support persistent workers.

Set these environment variables in Netlify:

- API_TOKEN: a fresh Telegram bot token from BotFather. Keep it out of GitHub and chat.
- ADMIN_ID: numeric Telegram user or group ID; a username such as @username is not accepted.
- TELEGRAM_WEBHOOK_SECRET: random 32+ character value using letters, numbers, underscore, or hyphen. Use the same value when setting the webhook.

The bot forwards each photo, video, document, audio, or voice message to ADMIN_ID, then sends a copy back to the sender without its caption. The admin must open the bot and press Start once.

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
