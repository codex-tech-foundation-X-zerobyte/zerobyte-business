// Opens Paystack in its own window (or tab on a phone) so the business app stays open behind it, and keeps the small
// amount of shared state the app needs to notice the moment the payment is done.
//
// Nothing here decides whether a payment succeeded. The window only carries the customer to Paystack; the answer
// always comes from the server (paystack-verify), exactly as before.

export const PAYMENT_CHANNEL = 'zb-payment'
/** Set while a Paystack window is open; the workspace watches it and asks the server until the payment settles. */
export const CHECKOUT_WAITING_KEY = 'zb-checkout-waiting'
/** localStorage keys used as a fallback signal between windows on browsers without BroadcastChannel. */
export const PAYMENT_RETURN_KEY = 'zb-payment-return'
export const PAYMENT_PING_KEY = 'zb-payment-ping'
export const PAYMENT_ACK_KEY = 'zb-payment-ack'
export const CHECKOUT_STARTED_EVENT = 'zb-checkout-started'
/** How long after clicking Pay the app keeps checking by itself. */
export const CHECKOUT_WAIT_MAX_MS = 20 * 60 * 1000

export const PAYMENT_REFERENCE = /^zb_[a-f0-9]{32}$/

/**
 * Must be called straight from the click, before any await: browsers only allow a new window that is opened
 * directly by a tap or click. The window shows a short message until the real Paystack address is known.
 */
export function openCheckoutWindow(): Window | null {
  try {
    const win = window.open('', 'zb-checkout', 'popup=yes,width=520,height=780')
    if (!win) return null
    try {
      win.document.title = 'Opening payment…'
      win.document.body.style.cssText = 'font-family:system-ui,sans-serif;padding:32px;color:#1b1f1d'
      win.document.body.textContent = 'Opening the secure payment page…'
    } catch {
      /* the placeholder is only a courtesy */
    }
    return win
  } catch {
    return null
  }
}

export function closeCheckoutWindow(win: Window | null) {
  try {
    win?.close()
  } catch {
    /* already gone */
  }
}

function markWaiting(reference: string | undefined) {
  if (!reference || !PAYMENT_REFERENCE.test(reference)) return
  try {
    window.sessionStorage.setItem(CHECKOUT_WAITING_KEY, JSON.stringify({ reference, at: Date.now() }))
    window.dispatchEvent(new Event(CHECKOUT_STARTED_EVENT))
  } catch {
    /* storage unavailable: the callback page still tells the app */
  }
}

export function readWaiting(): { reference: string; at: number } | null {
  try {
    const raw = window.sessionStorage.getItem(CHECKOUT_WAITING_KEY)
    if (!raw) return null
    const waiting = JSON.parse(raw) as { reference?: string; at?: number }
    if (
      !waiting.reference ||
      !PAYMENT_REFERENCE.test(waiting.reference) ||
      typeof waiting.at !== 'number' ||
      Date.now() - waiting.at > CHECKOUT_WAIT_MAX_MS
    ) {
      window.sessionStorage.removeItem(CHECKOUT_WAITING_KEY)
      return null
    }
    return { reference: waiting.reference, at: waiting.at }
  } catch {
    return null
  }
}

export const readWaitingReference = () => readWaiting()?.reference ?? null

export function clearWaiting() {
  try {
    window.sessionStorage.removeItem(CHECKOUT_WAITING_KEY)
  } catch {
    /* ignore */
  }
}

/**
 * Sends the open window to Paystack. If the browser refused to open a window (a pop-up blocker), this tab goes to
 * Paystack itself, which is how checkout always worked before; the return page then brings the customer back.
 */
export function goToCheckout(win: Window | null, url: string, reference?: string): 'window' | 'redirect' {
  if (win && !win.closed) {
    try {
      win.location.href = url
      markWaiting(reference)
      win.focus()
      return 'window'
    } catch {
      closeCheckoutWindow(win)
    }
  }
  window.location.assign(url)
  return 'redirect'
}
