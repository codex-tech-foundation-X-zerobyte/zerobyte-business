// Shared Paystack helpers for the three payment Edge Functions.
//
// The secret key lives ONLY in the function secret PAYSTACK_SECRET_KEY:
//   supabase secrets set PAYSTACK_SECRET_KEY="sk_test_..."
// It is never sent to the browser, never put in a VITE_* variable, and never written to a file in this repo.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { background, notify, notifyOnce } from './notify.ts'

// Overridable only so the payment tests can point at a local fake Paystack. Production never sets it.
const PAYSTACK_API = Deno.env.get('PAYSTACK_API_URL') ?? 'https://api.paystack.co'

export const paystackSecret = () => Deno.env.get('PAYSTACK_SECRET_KEY') ?? ''

export type PaystackTransaction = {
  status: string
  amount: number
  currency: string
  id: number | string
  channel?: string
  paid_at?: string | null
  reference: string
  // Paystack's own record of what we asked for and what it charged on top (non-zero when the customer bears the fees).
  requested_amount?: number | null
  fees?: number | null
}

async function paystackFetch(path: string, init: RequestInit = {}) {
  const secret = paystackSecret()
  if (!secret) throw new Error('PAYSTACK_SECRET_KEY is not set')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    return await fetch(`${PAYSTACK_API}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { ...(init.headers ?? {}), Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    })
  } finally {
    clearTimeout(timer)
  }
}

export async function initializeTransaction(input: {
  email: string
  amountKobo: number
  currency: string
  reference: string
  callbackUrl: string
  metadata: Record<string, string>
}) {
  const response = await paystackFetch('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({
      email: input.email,
      amount: input.amountKobo,
      currency: input.currency,
      reference: input.reference,
      callback_url: input.callbackUrl,
      metadata: input.metadata,
    }),
  })
  const payload = (await response.json().catch(() => null)) as {
    status?: boolean
    message?: string
    data?: { authorization_url?: string; access_code?: string }
  } | null
  if (!response.ok || !payload?.status || !payload.data?.authorization_url)
    throw new Error(payload?.message ?? 'Paystack could not start the payment')
  // The browser will be sent to this address, so only ever hand it a real Paystack checkout page.
  const target = new URL(payload.data.authorization_url)
  if (
    target.protocol !== 'https:' ||
    !(target.hostname === 'paystack.com' || target.hostname.endsWith('.paystack.com'))
  )
    throw new Error('Unexpected checkout address')
  return { authorizationUrl: target.toString() }
}

// Asks Paystack itself what happened to a reference. Everything we act on comes from this answer, never from the
// browser and never from the body of a webhook.
export async function verifyTransaction(
  reference: string,
): Promise<{ transaction: PaystackTransaction | null; httpStatus: number; message?: string }> {
  const response = await paystackFetch(`/transaction/verify/${encodeURIComponent(reference)}`, { method: 'GET' })
  const payload = (await response.json().catch(() => null)) as {
    status?: boolean
    message?: string
    data?: PaystackTransaction
  } | null
  if (!payload?.status || !payload.data)
    return { transaction: null, httpStatus: response.status, message: payload?.message }
  return { transaction: payload.data, httpStatus: response.status }
}

export type SettleSource = 'return' | 'webhook' | 'reconcile'

// ---- automatic Telegram notices ---------------------------------------------------------------------------------
// A payment that succeeds, and every payment problem worth a human's attention, is announced to the admin bot. The
// notice is sent in the background and can never change the payment's outcome.
type AdminClient = ReturnType<typeof createClient>
const naira = (kobo: number) => `₦${Math.round(kobo / 100).toLocaleString('en-NG')}`

async function describePayment(admin: AdminClient, reference: string) {
  try {
    const { data: pay } = await admin
      .from('payments')
      .select('organization_id, plan_id, amount_kobo, billing_interval, discount_percent')
      .eq('reference', reference)
      .maybeSingle()
    if (!pay) return null
    const [{ data: org }, { data: plan }] = await Promise.all([
      admin.from('organizations').select('name').eq('id', pay.organization_id).maybeSingle(),
      admin.from('plans').select('name').eq('id', pay.plan_id).maybeSingle(),
    ])
    return {
      business: String(org?.name ?? 'A business'),
      plan: String(plan?.name ?? 'a plan'),
      amount: naira(Number(pay.amount_kobo) || 0),
      interval: String(pay.billing_interval ?? 'monthly'),
      discount: pay.discount_percent ? ` (${pay.discount_percent}% discount)` : '',
    }
  } catch {
    return null
  }
}

// Failure outcomes can repeat (Paystack retries a webhook, the customer reloads): announce each reference once.
async function firstTime(admin: AdminClient, reference: string, outcome: string) {
  try {
    const { count } = await admin
      .from('payment_events')
      .select('reference', { count: 'exact', head: true })
      .eq('reference', reference)
      .eq('outcome', outcome)
    return (count ?? 0) === 0
  } catch {
    return true
  }
}

async function announce(admin: AdminClient, reference: string, source: SettleSource, outcome: string, first: boolean) {
  const short = `${reference.slice(0, 11)}…`
  if (outcome === 'activated') {
    const d = await describePayment(admin, reference)
    const via = source === 'webhook' ? 'confirmed by Paystack' : 'confirmed when the customer came back'
    await notify(
      'payment',
      d
        ? `💳 Payment received\n${d.business} paid ${d.amount}${d.discount} for ${d.plan} (${d.interval}).\nPlan is now active, ${via}.\nRef ${short}`
        : `💳 Payment received and plan activated (${via}).\nRef ${short}`,
    )
    return
  }
  if (!first) return
  const d = await describePayment(admin, reference)
  const who = d ? `${d.business}, ${d.amount} for ${d.plan}` : 'a business'
  if (outcome === 'failed')
    await notify('payment', `⚠️ Payment failed\n${who}. Nothing was charged and the plan did not change.\nRef ${short}`)
  else if (outcome === 'mismatch')
    await notify('error', `🚨 Payment amount did not match, plan NOT activated\n${who}.\nCheck the Revenue page and Paystack. Ref ${short}`)
  else if (outcome === 'settle_error')
    await notify('error', `🚨 A payment could not be recorded\n${who}. The customer may have been charged without getting the plan.\nCheck payment diagnostics. Ref ${short}`)
}

// Verify with Paystack, then let the database settle it atomically (checks amount + currency, activates once).
// Every attempt leaves one safe row in payment_events so a missing activation can be explained afterwards.
export async function settleReference(reference: string, source: SettleSource) {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) throw new Error('Server configuration is incomplete')
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const log = async (row: {
    paystack_status?: string | null
    amount_kobo?: number | null
    requested_amount_kobo?: number | null
    fees_kobo?: number | null
    currency?: string | null
    outcome: string
    error?: string | null
  }) => {
    try {
      await admin.from('payment_events').insert({ reference, source, ...row })
    } catch {
      /* diagnostics must never break settlement */
    }
  }
  let verified: Awaited<ReturnType<typeof verifyTransaction>>
  try {
    verified = await verifyTransaction(reference)
  } catch (error) {
    // Paystack itself did not answer (network error or timeout). Say so once in a while, then let the caller retry.
    await background(notifyOnce('paystack-unreachable', 'error', '🚨 Paystack did not answer a payment check.\nCustomers who paid may wait a little for their plan. The webhook and the checkout window keep retrying by themselves.'))
    throw error
  }
  const { transaction, httpStatus, message } = verified
  if (!transaction) {
    // Paystack did not give us a transaction. A 401 here usually means PAYSTACK_SECRET_KEY is wrong or from the other mode (live vs test).
    await log({
      outcome: 'paystack_no_transaction',
      error: `HTTP ${httpStatus}: ${String(message ?? 'no message').slice(0, 200)}`,
    })
    await background(
      notifyOnce(
        'paystack-no-transaction',
        'error',
        `🚨 Paystack would not tell us about a payment (HTTP ${httpStatus}).\n${httpStatus === 401 ? 'The secret key is probably wrong, or it is from the other mode (test vs live). Check PAYSTACK_SECRET_KEY.' : 'Usually temporary; payments are checked again automatically.'}`,
      ),
    )
    return { outcome: 'pending' as const }
  }
  const { data, error } = await admin.rpc('settle_paystack_payment', {
    p_reference: reference,
    p_status: transaction.status,
    p_amount_kobo: transaction.amount,
    p_currency: transaction.currency,
    p_transaction_id: String(transaction.id),
    p_channel: transaction.channel ?? null,
    p_paid_at: transaction.paid_at ?? null,
    p_requested_amount_kobo: transaction.requested_amount ?? null,
    p_fees_kobo: transaction.fees ?? null,
  })
  if (error) {
    const first = await firstTime(admin, reference, 'settle_error')
    await log({
      paystack_status: transaction.status,
      amount_kobo: transaction.amount,
      requested_amount_kobo: transaction.requested_amount ?? null,
      fees_kobo: transaction.fees ?? null,
      currency: transaction.currency,
      outcome: 'settle_error',
      error: `${error.code ?? ''} ${error.message}`.trim().slice(0, 300),
    })
    await background(announce(admin, reference, source, 'settle_error', first))
    throw new Error('Could not record the payment')
  }
  const outcome = String(data) as
    'activated' | 'already_settled' | 'pending' | 'abandoned' | 'failed' | 'mismatch' | 'not_found'
  const first = outcome === 'activated' || (await firstTime(admin, reference, outcome))
  await log({
    paystack_status: transaction.status,
    amount_kobo: transaction.amount,
    requested_amount_kobo: transaction.requested_amount ?? null,
    fees_kobo: transaction.fees ?? null,
    currency: transaction.currency,
    outcome,
  })
  await background(announce(admin, reference, source, outcome, first))
  return { outcome }
}

export async function hmacSha512Hex(secret: string, message: string) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, [
    'sign',
  ])
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message))
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

export function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return diff === 0
}
