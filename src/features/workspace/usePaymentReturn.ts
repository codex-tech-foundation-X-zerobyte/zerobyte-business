import { trackEvent } from '../../lib/googleAnalytics'
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import {
  CHECKOUT_STARTED_EVENT,
  PAYMENT_ACK_KEY,
  PAYMENT_CHANNEL,
  PAYMENT_PING_KEY,
  PAYMENT_REFERENCE,
  PAYMENT_RETURN_KEY,
  clearWaiting,
  readWaiting,
  readWaitingReference,
} from '../billing/checkoutWindow'

// When Paystack sends the customer back (/?payment=return&reference=...), this asks OUR SERVER to confirm the
// payment and then shows what the server said. The browser never decides that a payment succeeded.
//
// The same check also runs without a page reload: the Paystack window tells this window (see public/payment-complete.js)
// the moment it finishes, and while a payment window is open the workspace also asks the server every few seconds. As
// soon as the server says the plan is active the app refreshes itself, so nobody has to press anything.
//
// It lives at workspace level on purpose. It used to live inside the Settings page, but the workspace resets to the
// Overview page once the business has loaded, so Settings never mounted and nothing was ever verified.

const STORAGE_KEY = 'zb-pending-payment'
const REFERENCE = /^zb_[a-f0-9]{32}$/
const RETRY_MS = 5000
const MAX_AUTO_RETRIES = 6
const WAIT_POLL_MS = 5000
const WAIT_POLL_SLOW_MS = 15000
const WAIT_FAST_PHASE_MS = 3 * 60 * 1000
const RELOAD_AFTER_PAYMENT_MS = 1600

type PaymentNotice = { tone: 'info' | 'success' | 'warning' | 'error'; text: string; canRetry?: boolean }

function referenceFromUrl() {
  const params = new URLSearchParams(window.location.search)
  const reference = params.get('reference') ?? params.get('trxref')
  return params.get('payment') === 'return' && reference && REFERENCE.test(reference) ? reference : null
}

export function usePaymentReturn(orgId: string | null | undefined, openBilling: () => void) {
  const [notice, setNotice] = useState<PaymentNotice | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  // Read once, before anything can rewrite the address. Kept in sessionStorage so a reload retries instead of losing it.
  const [reference] = useState(() => {
    const fromUrl = referenceFromUrl()
    try {
      if (fromUrl) window.sessionStorage.setItem(STORAGE_KEY, fromUrl)
      else return window.sessionStorage.getItem(STORAGE_KEY)
    } catch {
      /* storage unavailable */
    }
    return fromUrl
  })
  const started = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const openBillingRef = useRef(openBilling)
  openBillingRef.current = openBilling

  const inflight = useRef<string | null>(null)

  const verifyOnce = useCallback(async (ref: string, attempt: number, quiet: boolean) => {
    if (!supabase) return
    if (!quiet)
      setNotice({
        tone: 'info',
        text: attempt === 0 ? 'Confirming your payment with Paystack…' : 'Still confirming your payment…',
      })
    const { data, error } = await supabase.functions.invoke('paystack-verify', { body: { reference: ref } })
    const outcome = (data as { outcome?: string } | null)?.outcome
    if (outcome === 'activated' || outcome === 'already_settled') {
      if (outcome === 'activated') trackEvent('purchase', { transaction_id: ref, currency: 'NGN' })
      const waitedInThisWindow = readWaitingReference() !== null
      try {
        window.sessionStorage.removeItem(STORAGE_KEY)
      } catch {
        /* ignore */
      }
      clearWaiting()
      setRefreshKey((value) => value + 1)
      setNotice({ tone: 'success', text: 'Payment confirmed. Your plan is now active.' })
      // The customer paid in another window while this one stayed open: reload once so every screen (plan badge,
      // limits, the lock screen) shows the new plan straight away instead of whatever it loaded before paying.
      if (waitedInThisWindow) window.setTimeout(() => window.location.reload(), RELOAD_AFTER_PAYMENT_MS)
      return
    }
    if (quiet && outcome !== 'failed' && outcome !== 'mismatch') return
    if (outcome === 'pending') {
      if (attempt < MAX_AUTO_RETRIES) {
        timer.current = window.setTimeout(() => void verifyOnce(ref, attempt + 1, false), RETRY_MS)
        return
      }
      setNotice({
        tone: 'warning',
        text: 'Paystack is still processing this payment. Your plan will update by itself once it is confirmed.',
        canRetry: true,
      })
      return
    }
    if (outcome === 'abandoned') {
      try {
        window.sessionStorage.removeItem(STORAGE_KEY)
      } catch {
        /* ignore */
      }
      setNotice({
        tone: 'warning',
        text: 'The payment was not completed, so nothing was charged and your plan has not changed.',
      })
      return
    }
    if (outcome === 'failed') {
      try {
        window.sessionStorage.removeItem(STORAGE_KEY)
      } catch {
        /* ignore */
      }
      clearWaiting()
      setNotice({ tone: 'error', text: 'The payment did not go through, so your plan has not changed.' })
      return
    }
    if (outcome === 'mismatch') {
      clearWaiting()
      try {
        window.sessionStorage.removeItem(STORAGE_KEY)
      } catch {
        /* ignore */
      }
      setNotice({
        tone: 'error',
        text: `The amount Paystack received did not match the plan price, so nothing was activated. Please contact support and quote reference ${ref.slice(0, 11)}.`,
      })
      return
    }
    // No usable outcome: a server or network problem, or an unknown reference.
    let status = 0
    try {
      status = (error as { context?: Response } | null)?.context?.status ?? 0
    } catch {
      /* ignore */
    }
    if (status === 404 || status === 400) {
      try {
        window.sessionStorage.removeItem(STORAGE_KEY)
      } catch {
        /* ignore */
      }
      setNotice({
        tone: 'error',
        text: 'We could not find that payment on your account. If you were charged, contact support with your Paystack receipt.',
      })
      return
    }
    setNotice({
      tone: 'warning',
      text: 'We could not confirm the payment just now. If you were charged, your plan will update automatically within a few minutes.',
      canRetry: true,
    })
  }, [])

  // `quiet` is the background check made while a Paystack window is open: "not paid yet" is the normal answer then, so
  // it says nothing and tries again later. Every real outcome (paid, failed, wrong amount) is still shown.
  const verify = useCallback(
    async (ref: string, attempt = 0, quiet = false) => {
      if (!supabase) return
      if (attempt === 0 && inflight.current === ref) return // the same payment is already being checked
      inflight.current = ref
      try {
        await verifyOnce(ref, attempt, quiet)
      } finally {
        if (inflight.current === ref) inflight.current = null
      }
    },
    [verifyOnce],
  )

  useEffect(() => {
    if (!orgId || !reference || started.current) return
    started.current = true
    if (referenceFromUrl()) window.history.replaceState(null, '', window.location.pathname)
    openBillingRef.current()
    void verify(reference)
  }, [orgId, reference, verify])
  // The Paystack window finished (or is asking whether this window is listening): see public/payment-complete.js.
  useEffect(() => {
    let channel: BroadcastChannel | null = null
    try {
      if ('BroadcastChannel' in window) channel = new BroadcastChannel(PAYMENT_CHANNEL)
    } catch {
      channel = null
    }
    const answerPing = () => {
      try {
        channel?.postMessage({ type: 'ack' })
        window.localStorage.setItem(PAYMENT_ACK_KEY, String(Date.now()))
      } catch {
        /* the other window falls back to the ordinary return address */
      }
    }
    const paymentDone = (reference: unknown) => {
      if (typeof reference !== 'string' || !PAYMENT_REFERENCE.test(reference)) return
      openBillingRef.current()
      void verify(reference)
    }
    if (channel)
      channel.onmessage = (event: MessageEvent) => {
        const message = event.data as { type?: string; reference?: unknown } | null
        if (message?.type === 'ping') answerPing()
        else if (message?.type === 'return') paymentDone(message.reference)
      }
    const onStorage = (event: StorageEvent) => {
      if (event.key === PAYMENT_PING_KEY) answerPing()
      else if (event.key === PAYMENT_RETURN_KEY && event.newValue) {
        try {
          paymentDone((JSON.parse(event.newValue) as { reference?: unknown }).reference)
        } catch {
          /* ignore a malformed value */
        }
      }
    }
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('storage', onStorage)
      channel?.close()
    }
  }, [verify])

  // While a Paystack window is open, ask the server every few seconds (and the moment this window is looked at again).
  // This is what makes the plan appear by itself even if the callback page could not reach this window, for example
  // when the payment was finished in an in-app browser. It slows down after a few minutes and stops after 20.
  useEffect(() => {
    let lastCheck = 0
    const check = (minGap: number) => {
      const waiting = readWaiting()
      if (!waiting || inflight.current) return
      const gap = Date.now() - waiting.at > WAIT_FAST_PHASE_MS ? WAIT_POLL_SLOW_MS : minGap
      if (Date.now() - lastCheck < gap) return
      lastCheck = Date.now()
      void verify(waiting.reference, 0, true)
    }
    const interval = window.setInterval(() => check(WAIT_POLL_MS - 500), WAIT_POLL_MS)
    const onWake = () => {
      if (document.visibilityState === 'visible') check(2000)
    }
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener(CHECKOUT_STARTED_EVENT, onWake)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener(CHECKOUT_STARTED_EVENT, onWake)
    }
  }, [verify])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const retry = useCallback(() => {
    if (reference) void verify(reference)
  }, [reference, verify])
  const dismiss = useCallback(() => setNotice(null), [])
  return { notice, refreshKey, retry, dismiss }
}
