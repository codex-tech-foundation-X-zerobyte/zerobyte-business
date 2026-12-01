// Paystack sends the customer here when the payment window finishes (callback address /payment-complete?reference=...).
// The job of this page is small: tell the Zerøbyte app that is still open in another window to check the payment, then
// close this window, so the customer is never dropped onto the landing page.
//
// It never decides whether a payment worked. The app asks the server (Paystack itself) and shows the answer.
//
// If no Zerøbyte window answers (the customer was sent here in the same tab, or closed the app), it falls back to the
// ordinary return address /?payment=return&reference=..., which verifies the payment as soon as the workspace opens.
;(function () {
  'use strict'
  var REFERENCE = /^zb_[a-f0-9]{32}$/
  var CHANNEL = 'zb-payment'
  var params = new URLSearchParams(window.location.search)
  var reference = params.get('reference') || params.get('trxref') || ''
  var valid = REFERENCE.test(reference)

  function backToApp() {
    window.location.replace(valid ? '/?payment=return&reference=' + encodeURIComponent(reference) : '/app/overview')
  }
  if (!valid) {
    backToApp()
    return
  }

  var channel = null
  try {
    if ('BroadcastChannel' in window) channel = new BroadcastChannel(CHANNEL)
  } catch (e) {
    channel = null
  }

  var decided = false
  var acked = false
  var timer = 0

  function showDone() {
    document.getElementById('title').textContent = 'Payment received'
    document.getElementById('text').textContent =
      'Zerøbyte is confirming it in your other window. You can close this one.'
    document.getElementById('done').hidden = false
    document.getElementById('close').addEventListener('click', function () {
      window.close()
    })
    document.getElementById('open').addEventListener('click', function (event) {
      event.preventDefault()
      backToApp()
    })
  }

  function tellApp() {
    try {
      if (channel) channel.postMessage({ type: 'return', reference: reference })
    } catch (e) {
      /* the storage signal below still reaches it */
    }
    try {
      window.localStorage.setItem('zb-payment-return', JSON.stringify({ reference: reference, at: Date.now() }))
    } catch (e) {
      /* storage unavailable */
    }
  }

  function decide() {
    if (decided) return
    decided = true
    window.clearTimeout(timer)
    if (!acked) {
      backToApp()
      return
    }
    tellApp()
    // A window opened by the app can close itself. Anything else (a tab the customer opened) cannot, so after a
    // moment the page says what to do instead of leaving a blank screen.
    try {
      window.close()
    } catch (e) {
      /* handled below */
    }
    window.setTimeout(showDone, 450)
  }

  function onAck() {
    acked = true
    decide()
  }

  if (channel) {
    channel.onmessage = function (event) {
      if (event && event.data && event.data.type === 'ack') onAck()
    }
  }
  window.addEventListener('storage', function (event) {
    if (event.key === 'zb-payment-ack') onAck()
  })

  // Is a Zerøbyte window open and listening? The workspace answers with an "ack" within a fraction of a second.
  try {
    if (channel) channel.postMessage({ type: 'ping' })
  } catch (e) {
    /* ignore */
  }
  try {
    window.localStorage.setItem('zb-payment-ping', String(Date.now()))
  } catch (e) {
    /* ignore */
  }
  timer = window.setTimeout(decide, 1200)
})()
