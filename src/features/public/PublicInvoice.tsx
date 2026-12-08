import { useEffect, useState } from 'react'
import { normalizeLogoUrl } from '../../lib/format'
import { methodLabel } from '../../lib/invoices'
import { supabase } from '../../lib/supabase'

// What a customer sees when they open the link on an invoice (/?invoice=...). No sign-in. The link itself is the key, so
// it is a long random value, drafts are never shown, and nothing is returned except what is printed on the invoice.
type PublicInvoiceData = {
  invoice_number: string
  status: string
  issued: string
  due_date: string | null
  subtotal: number
  discount_amount: number
  tax_amount: number
  total: number
  amount_paid: number
  notes: string | null
  customer_name: string | null
  business: {
    name: string
    tagline: string | null
    address: string | null
    phone: string | null
    email: string | null
    website: string | null
    logo_url: string | null
    currency: string
    payment_details: string | null
  }
  items: { description: string; quantity: number; unit_price: number; line_total: number }[]
  payments: { date: string; method: string; amount: number }[]
}

export function PublicInvoice({ token }: { token: string }) {
  const [invoice, setInvoice] = useState<PublicInvoiceData | null>(null)
  const [state, setState] = useState<'loading' | 'missing' | 'ready'>('loading')
  const [logoFailed, setLogoFailed] = useState(false)

  useEffect(() => {
    document.title = 'Invoice'
    if (!supabase) {
      setState('missing')
      return
    }
    void supabase.rpc('get_public_invoice', { p_token: token }).then(({ data, error }) => {
      if (error || !data) setState('missing')
      else {
        setInvoice(data as PublicInvoiceData)
        setState('ready')
        document.title = `Invoice ${(data as PublicInvoiceData).invoice_number}`
      }
    })
  }, [token])

  if (state === 'loading')
    return (
      <main className="public-invoice">
        <p>Loading invoice…</p>
      </main>
    )
  if (state === 'missing' || !invoice)
    return (
      <main className="public-invoice">
        <h1>Invoice not found</h1>
        <p>This link is not valid any more. Please ask the business to send it again.</p>
      </main>
    )

  const money = (value: number) => `₦${Number(value).toLocaleString('en-NG')}`
  const balance = Math.max(0, Number(invoice.total) - Number(invoice.amount_paid))
  const business = invoice.business
  const logo = normalizeLogoUrl(business.logo_url)
  const contact = [business.address, business.phone, business.email, business.website].filter(Boolean).join('  ·  ')
  return (
    <main className="public-invoice">
      <header className="public-invoice-head">
        {logo && !logoFailed && <img src={logo} alt={`${business.name} logo`} onError={() => setLogoFailed(true)} />}
        <div>
          <h1>{business.name}</h1>
          {business.tagline && <em>{business.tagline}</em>}
          {contact && <small>{contact}</small>}
        </div>
      </header>
      <section className="public-invoice-card">
        <div className="public-invoice-title">
          <div>
            <h2>Invoice {invoice.invoice_number}</h2>
            <small>
              Issued {new Date(invoice.issued).toLocaleDateString('en-NG')}
              {invoice.due_date ? ` · Due ${new Date(`${invoice.due_date}T00:00:00`).toLocaleDateString('en-NG')}` : ''}
            </small>
            {invoice.customer_name && <small>For {invoice.customer_name}</small>}
          </div>
          <strong className={`public-invoice-status ${invoice.status.toLowerCase()}`}>
            {invoice.status === 'CANCELED'
              ? 'Cancelled'
              : invoice.status.charAt(0) + invoice.status.slice(1).toLowerCase()}
          </strong>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Description</th>
                <th>Qty</th>
                <th>Price</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {invoice.items.length ? (
                invoice.items.map((item, index) => (
                  <tr key={index}>
                    <td>{item.description}</td>
                    <td>{Number(item.quantity)}</td>
                    <td>{money(item.unit_price)}</td>
                    <td>{money(item.line_total)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4}>Total {money(invoice.total)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="invoice-totals">
          <span>Subtotal</span>
          <strong>{money(invoice.subtotal)}</strong>
          {Number(invoice.discount_amount) > 0 && (
            <>
              <span>Discount</span>
              <strong>-{money(invoice.discount_amount)}</strong>
            </>
          )}
          {Number(invoice.tax_amount) > 0 && (
            <>
              <span>VAT / tax</span>
              <strong>{money(invoice.tax_amount)}</strong>
            </>
          )}
          <span>Total</span>
          <strong>{money(invoice.total)}</strong>
          {Number(invoice.amount_paid) > 0 && (
            <>
              <span>Paid so far</span>
              <strong>-{money(invoice.amount_paid)}</strong>
            </>
          )}
          <span className="invoice-grand">Balance due</span>
          <strong className="invoice-grand">{money(balance)}</strong>
        </div>
        {invoice.payments.length > 0 && (
          <ul className="invoice-payments">
            {invoice.payments.map((payment, index) => (
              <li key={index}>
                <span>
                  {new Date(payment.date).toLocaleDateString('en-NG')} · {methodLabel(payment.method)}
                </span>
                <strong>{money(payment.amount)}</strong>
              </li>
            ))}
          </ul>
        )}
        {balance > 0 && invoice.status !== 'CANCELED' && business.payment_details && (
          <div className="public-invoice-pay">
            <strong>How to pay</strong>
            <p>{business.payment_details}</p>
          </div>
        )}
        {invoice.notes && <p className="field-help">{invoice.notes}</p>}
        <div className="public-invoice-actions">
          <button type="button" className="primary" onClick={() => window.print()}>
            Print or save as PDF
          </button>
        </div>
      </section>
      <footer>
        <small>Powered by Zerøbyte</small>
      </footer>
    </main>
  )
}
