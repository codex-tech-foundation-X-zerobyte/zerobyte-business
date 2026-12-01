import { BOT_ENV, type BotName, recipientsFor, type Topic } from './telegramRoles.ts'

// Sends automatic Telegram notices (payments, errors, downtime, new support messages). Nothing here may ever break
// the thing that triggered it: every failure is swallowed, and slow sends are cut off after a few seconds.

export type Button = { text: string; data: string }

const botForTopic = (topic: Topic): BotName => (topic === 'support' ? 'support' : 'ops')

export async function telegramCall(token: string, method: string, body: Record<string, unknown>, timeoutMs = 6000): Promise<boolean> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return res.ok
  } catch {
    return false
  }
}

/** Sends `text` to every chat of the right bot whose role should hear about this topic. Returns how many got it. */
export async function notify(topic: Topic, text: string, options: { bot?: BotName; buttons?: Button[][] } = {}): Promise<number> {
  const bot = options.bot ?? botForTopic(topic)
  const env = BOT_ENV[bot]
  const token = Deno.env.get(env.token)
  if (!token) return 0
  const recipients = recipientsFor(Deno.env.get(env.chats), env.defaultRole, topic)
  const results = await Promise.all(
    recipients.map((recipient) =>
      telegramCall(token, 'sendMessage', {
        chat_id: recipient.chatId,
        text: text.length > 3900 ? `${text.slice(0, 3880)}\n…(shortened)` : text,
        disable_web_page_preview: true,
        ...(options.buttons
          ? { reply_markup: { inline_keyboard: options.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } }
          : {}),
      }),
    ),
  )
  return results.filter(Boolean).length
}

const lastSent = new Map<string, number>()

/** The same trouble can repeat many times a minute (every retry, every visitor). Say it once per window. */
export async function notifyOnce(key: string, topic: Topic, text: string, windowMs = 10 * 60 * 1000): Promise<void> {
  const now = Date.now()
  if (now - (lastSent.get(key) ?? 0) < windowMs) return
  lastSent.set(key, now)
  await notify(topic, text)
}

/**
 * Lets a notice finish after the response has been sent when the platform allows it (Supabase Edge Functions do),
 * so a customer never waits for Telegram. Elsewhere it simply runs to completion.
 */
export function background(promise: Promise<unknown>): Promise<unknown> {
  const safe = promise.catch(() => undefined)
  try {
    const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime
    if (runtime?.waitUntil) {
      runtime.waitUntil(safe)
      return Promise.resolve()
    }
  } catch {
    /* fall through */
  }
  return safe
}
