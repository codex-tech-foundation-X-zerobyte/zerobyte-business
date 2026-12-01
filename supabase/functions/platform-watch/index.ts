import { serve } from 'https://deno.land/std@0.224.0/http/server.ts'
import { createClient } from 'npm:@supabase/supabase-js@2.118.0'
import { recordLatency, startTimer } from '../_shared/latency.ts'
import { notify } from '../_shared/notify.ts'
import { decide, type WatchState } from '../_shared/statusPages.ts'
import { runAllChecks } from '../_shared/watch.ts'

// Run every 2 minutes by a scheduler (see docs/TELEGRAM-BOTS.md). Each run:
//   1. checks our database, sign-in, website(s) and the public status pages of Supabase, GitHub, Cloudflare and Vercel,
//      and messages the Ops bot when something goes DOWN and again when it is back (never twice for the same trouble);
//   2. messages the Support bot when a customer writes a new support message.
// Callers must send the shared secret in the x-cron-secret header (the same ALERT_CRON_SECRET as platform-alerts).
const timingSafeEqual = (a: string, b: string) => {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

type SupportRow = { business: string; messages: number; first: boolean }

serve(async (request) => {
  const timer = startTimer()
  const reply = (body: Record<string, unknown>, status = 200) => {
    void recordLatency('platform-watch', timer, status)
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405)
  const secret = Deno.env.get('ALERT_CRON_SECRET') ?? ''
  if (!secret || !timingSafeEqual(secret, request.headers.get('x-cron-secret') ?? '')) return reply({ error: 'Unauthorized' }, 401)

  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !serviceKey) return reply({ error: 'Server configuration is incomplete' }, 500)
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
  const now = Date.now()

  // ---- 1. downtime
  let announced = 0
  try {
    const checks = await runAllChecks()
    const { data: rows } = await admin.from('platform_watch_state').select('key,value').like('key', 'svc:%')
    const known = new Map<string, WatchState>((rows ?? []).map((r: { key: string; value: WatchState }) => [r.key, r.value]))
    const messages: string[] = []
    const updates: { key: string; value: WatchState; updated_at: string }[] = []
    for (const check of checks) {
      const { next, message } = decide(known.get(`svc:${check.id}`), check, now)
      updates.push({ key: `svc:${check.id}`, value: next, updated_at: new Date(now).toISOString() })
      if (message) messages.push(message)
    }
    if (updates.length) await admin.from('platform_watch_state').upsert(updates)
    if (messages.length) {
      await notify('downtime', messages.join('\n\n'), { bot: 'ops' })
      // The support team hears about outages too, so they know why customers are writing in.
      await notify('downtime', messages.join('\n\n'), { bot: 'support' })
      announced = messages.length
    }
  } catch (error) {
    console.error(JSON.stringify({ evt: 'platform-watch-checks-failed', message: error instanceof Error ? error.message : 'unknown' }))
  }

  // ---- 2. new support messages
  let supportSent = 0
  try {
    const { data: cursorRow } = await admin.from('platform_watch_state').select('value').eq('key', 'support_cursor').maybeSingle()
    const until = new Date(now).toISOString()
    const since = (cursorRow?.value as { at?: string } | null)?.at
    if (since) {
      const { data } = await admin.rpc('platform_watch_support_new', { p_since: since, p_until: until })
      const rows = (data ?? []) as SupportRow[]
      for (const row of rows) {
        const text = row.first
          ? `💬 New support chat from ${row.business}`
          : `💬 ${row.business} wrote ${row.messages === 1 ? 'again' : `${row.messages} new messages`}`
        supportSent += await notify('support', `${text}\nReply in the Messages page of the admin console.`)
      }
    }
    await admin.from('platform_watch_state').upsert({ key: 'support_cursor', value: { at: until }, updated_at: until })
  } catch (error) {
    console.error(JSON.stringify({ evt: 'platform-watch-support-failed', message: error instanceof Error ? error.message : 'unknown' }))
  }

  return reply({ announced, supportSent })
})
