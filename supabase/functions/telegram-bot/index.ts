import { serve } from 'https://deno.land/std@0.224.0/http/server.ts'
import { createClient } from 'npm:@supabase/supabase-js@2.118.0'
import { recordLatency, startTimer } from '../_shared/latency.ts'
import { telegramCall } from '../_shared/notify.ts'
import { BOT_ENV, type BotName, roleOfChat } from '../_shared/telegramRoles.ts'
import { runAllChecks } from '../_shared/watch.ts'
import { type Alert, type Deps } from './commands.ts'
import { handleUpdate, type Reply, type TgUpdate, updateChatId } from './menu.ts'

// Telegram calls this function whenever someone messages a bot or taps one of its buttons. ONE function serves both bots:
//   .../telegram-bot            the Ops bot      (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_WEBHOOK_SECRET)
//   .../telegram-bot?bot=support the Support bot (TELEGRAM_SUPPORT_BOT_TOKEN, TELEGRAM_SUPPORT_CHAT_ID, TELEGRAM_SUPPORT_WEBHOOK_SECRET)
// Three locks protect it:
//   1. Telegram must send that bot's own secret in X-Telegram-Bot-Api-Secret-Token (set when the webhook is registered).
//   2. Only the chat ids listed for that bot are answered (each may carry a role, see _shared/telegramRoles.ts); every
//      other chat is ignored silently. The role decides which buttons exist and which are accepted.
//   3. Every button and command is read-only, and errors are never shown in chat.
// It always answers 200 so Telegram does not retry; deploy with --no-verify-jwt (Telegram cannot send a login token).

const timingSafeEqual = (a: string, b: string) => {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

function markup(reply: Reply) {
  if (reply.forceReply) return { force_reply: true, input_field_placeholder: reply.forceReply }
  if (reply.buttons?.length) return { inline_keyboard: reply.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) }
  if (reply.keyboard) return { keyboard: reply.keyboard.map((row) => row.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true }
  return undefined
}

serve(async (request) => {
  const timer = startTimer()
  const done = (status: number, body = 'ok') => {
    void recordLatency('telegram-bot', timer, status)
    return new Response(body, { status })
  }
  if (request.method !== 'POST') return done(405, 'Method not allowed')

  const bot: BotName = new URL(request.url).searchParams.get('bot') === 'support' ? 'support' : 'ops'
  const env = BOT_ENV[bot]

  const secret = Deno.env.get(env.secret) ?? ''
  const sent = request.headers.get('x-telegram-bot-api-secret-token') ?? ''
  if (!secret || !timingSafeEqual(secret, sent)) return done(401, 'Unauthorized')

  const botToken = Deno.env.get(env.token)
  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!botToken || !url || !serviceKey) return done(200)

  let update: TgUpdate
  try {
    update = await request.json()
  } catch {
    return done(200)
  }
  const chatId = updateChatId(update)
  const role = roleOfChat(chatId, Deno.env.get(env.chats), env.defaultRole)
  if (!role) return done(200) // strangers get no reply at all

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
  const deps: Deps = {
    snapshot: async (force) => {
      const { data, error } = await admin.rpc('platform_health_snapshot_get', { p_max_age: '5 minutes', p_force: force })
      if (error) throw error
      return data
    },
    alerts: async (snapshot) => {
      const { data, error } = await admin.rpc('platform_health_alerts', { s: snapshot })
      if (error) throw error
      return (data ?? []) as Alert[]
    },
    stats: async () => {
      const { data, error } = await admin.rpc('platform_bot_stats')
      if (error) throw error
      return data
    },
    findBusiness: async (query) => {
      const { data, error } = await admin.rpc('platform_bot_find_business', { p_query: query })
      if (error) throw error
      return data ?? []
    },
    supportQueue: async () => {
      const { data, error } = await admin.rpc('platform_bot_support_queue')
      if (error) throw error
      return data
    },
    payouts: async () => {
      const { data, error } = await admin.rpc('platform_bot_payouts')
      if (error) throw error
      return data
    },
    services: async () => (await runAllChecks()).map(({ id, name, level, detail }) => ({ id, name, level, detail })),
    ping: async () => {
      const t0 = performance.now()
      const { error } = await admin.from('plans').select('id').limit(1)
      const dbMs = error ? null : Math.round(performance.now() - t0)
      const t1 = performance.now()
      let authOk = false
      try {
        const res = await fetch(`${url}/auth/v1/health`, { headers: { apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? serviceKey }, signal: AbortSignal.timeout(5000) })
        authOk = res.ok
      } catch {
        authOk = false
      }
      return { dbMs, authOk, authMs: authOk ? Math.round(performance.now() - t1) : null }
    },
  }

  const outcome = await handleUpdate(update, { deps, role, bot })
  if (!outcome) return done(200)
  // Stops the little spinner on a tapped button (and shows a short note when the tap was refused).
  const callbackId = update.callback_query?.id
  if (callbackId) await telegramCall(botToken, 'answerCallbackQuery', { callback_query_id: callbackId, ...(outcome.toast ? { text: outcome.toast } : {}) }, 4000)
  for (const reply of outcome.replies) {
    await telegramCall(botToken, 'sendMessage', {
      chat_id: chatId,
      text: reply.text,
      disable_web_page_preview: true,
      ...(markup(reply) ? { reply_markup: markup(reply) } : {}),
    }, 8000)
  }
  return done(200)
})
