# Telegram bots: alerts, buttons, support bot, downtime watcher

One Edge function (`telegram-bot`) serves **two bots**. You do not need a new bot per admin: Telegram has no "sub-bots",
but one bot can serve many people, and each person sees only the buttons their **role** allows.

| Bot | Webhook address | Secrets |
|---|---|---|
| Ops (payments, errors, downtime, reports) | `.../functions/v1/telegram-bot` | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET` |
| Support (new customer messages, queue) | `.../functions/v1/telegram-bot?bot=support` | `TELEGRAM_SUPPORT_BOT_TOKEN`, `TELEGRAM_SUPPORT_CHAT_ID`, `TELEGRAM_SUPPORT_WEBHOOK_SECRET` |

## Roles (how several admins share one bot)
`TELEGRAM_CHAT_ID` is a list. Each entry is a Telegram chat id, optionally `:role`:
`TELEGRAM_CHAT_ID="111222333, 444555666:finance, 777888999:support, 123456:moderation"`
No role = `super` on the Ops bot, `support` on the Support bot. An unknown role gets **no access** (a typo cannot grant power).
Roles: `super` (everything), `platform`, `finance` (payments, payouts, trials), `support`, `moderation`.
Add an admin = add their chat id to the secret and redeploy nothing (secrets are read on the next call; redeploy if it does not pick up).
To find a chat id: the person messages the bot, then open `https://api.telegram.org/bot<TOKEN>/getUpdates`.

## What is sent automatically
- **Payment received** (business, amount, plan) and **payment failed / amount mismatch / could not be recorded / Paystack not answering / wrong secret key**: to super, platform, finance. Each problem is announced once per payment.
- **Downtime**: our database, sign-in, website(s) and the public status pages of Supabase, GitHub, Cloudflare, Vercel. Messaged when something is DOWN (two checks in a row) or has been degraded 15+ minutes, and again when it is back.
- **Support**: "New support chat from X" / "X wrote again" to the Support bot (no message text is sent to Telegram).

## Buttons
`/start` or `/menu` shows tappable buttons (Health, Services up?, Payments, Payouts, Support queue, Users, Trials, Errors,
Capacity, Security, Customers, Find a business, Alerts, Ping, Fresh scan). Slash commands still work. All are read-only.

## Set up (PowerShell, once)
1. `npm run supabase:push` (migration `20261130090000_bot_support_watch_payouts.sql`) then `npm run supabase:functions:deploy`.
2. Create the Support bot in @BotFather. Secrets:
```powershell
supabase secrets set TELEGRAM_SUPPORT_BOT_TOKEN=xxxx TELEGRAM_SUPPORT_CHAT_ID=1234 TELEGRAM_SUPPORT_WEBHOOK_SECRET=$(-join ((48..57)+(97..122) | Get-Random -Count 40 | % {[char]$_}))
```
3. Register webhooks (**now include `callback_query`**, needed for buttons), for each bot:
```powershell
Invoke-RestMethod "https://api.telegram.org/bot$token/setWebhook" -Method Post -ContentType 'application/json' -Body (@{
  url = "https://YOUR-REF.supabase.co/functions/v1/telegram-bot"   # support bot: add ?bot=support
  secret_token = $webhookSecret
  allowed_updates = @("message","callback_query")
} | ConvertTo-Json)
```
4. Schedule the watcher every 2 minutes (same `ALERT_CRON_SECRET` as platform-alerts; needs pg_cron + pg_net):
```sql
select cron.schedule('platform-watch', '*/2 * * * *', $$
  select net.http_post(url := 'https://YOUR-REF.supabase.co/functions/v1/platform-watch',
    headers := jsonb_build_object('x-cron-secret', 'THE-SAME-SECRET', 'Content-Type', 'application/json'), body := '{}'::jsonb);
$$);
```
Optional secret `WATCH_URLS` (comma list of extra sites to watch). `SITE_URL` and the Vercel address are watched by default.

## Limits to know
- The watcher runs on Supabase. If Supabase is **completely** down it cannot report itself; add one free external monitor (for example Better Stack) on your Supabase auth health address as a safety net.
- Status-page addresses are in `supabase/functions/_shared/statusPages.ts`; if a provider changes theirs, edit it there. An unreadable page is shown as "could not tell", never as an outage.
- Telegram buttons are read-only on purpose. Actions that change money or accounts (approve payout, gift plan) are NOT in the bot: they would bypass the admin console's two-step sign-in. See CHANGES.md.
- In a group, everyone in the group can tap the buttons; keep the bots in private chats or private groups.
