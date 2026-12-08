import { X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { normalizeLogoUrl } from '../../lib/format'
import {
  type InvoiceBusiness,
  type InvoiceItemRow,
  type InvoicePaymentRow,
  type InvoiceRow,
  PAY_METHODS,
  STATUS_LABEL,
  balanceOf,
  daysLate,
  invoiceLink,
  invoiceMessage,
  invoicePdfFilename,
  methodLabel,
} from '../../lib/invoices'
import { supabase } from '../../lib/supabase'
import { whatsappUrl } from '../../lib/whatsapp'

const naira = (value: number | string) => `₦${Number(value).toLocaleString('en-NG')}`
const day = (value: string) => new Date(value).toLocaleDateString('en-NG')

type Props = {
  orgId: string
  invoice: InvoiceRow
  business: InvoiceBusiness
  onChanged: () => void
  onEdit: (items: InvoiceItemRow[]) => void
  onClose: () => void
}

export function InvoiceDetail({ orgId, invoice, business, onChanged, onEdit, onClose }: Props) {
  const [items, setItems] = useState<InvoiceItemRow[]>([])
  const [payments, setPayments] = useState<InvoicePaymentRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [payOpen, setPayOpen] = useState(false)
  const balance = balanceOf(invoice)
  const [amount, setAmount] = useState(String(balance))
  const [method, setMethod] = useState('transfer')
  const [note, setNote] = useState('')

  const load = useCallback(async () => {
    if (!supabase) return
    const [itemResult, paymentResult] = await Promise.all([
      supabase
        .from('invoice_items')
        .select('id,description,quantity,unit_price,line_total')
        .eq('invoice_id', invoice.id)
        .order('position'),
      supabase
        .from('invoice_payments')
        .select('id,amount,method,note,created_at')
        .eq('invoice_id', invoice.id)
        .order('created_at'),
    ])
    if (itemResult.error || paymentResult.error) setError((itemResult.error ?? paymentResult.error)?.message ?? '')
    setItems((itemResult.data ?? []) as InvoiceItemRow[])
    setPayments((paymentResult.data ?? []) as InvoicePaymentRow[])
    setLoading(false)
  }, [invoice.id])
  useEffect(() => {
    setLoading(true)
    setPayOpen(false)
    setNotice('')
    setError('')
    void load()
  }, [load, invoice.status, invoice.amount_paid])
  useEffect(() => setAmount(String(balanceOf(invoice))), [invoice])

  async function changeStatus(status: 'SENT' | 'CANCELED') {
    if (!supabase) return
    if (status === 'CANCELED' && !window.confirm(`Cancel invoice ${invoice.invoice_number}? This cannot be undone.`))
      return
    setBusy(true)
    setError('')
    const { error: result } = await supabase
      .from('invoices')
      .update({ status })
      .eq('id', invoice.id)
      .eq('organization_id', orgId)
    if (result) setError(result.message)
    else onChanged()
    setBusy(false)
  }

  async function recordPayment(event: React.FormEvent) {
    event.preventDefault()
    if (!supabase || busy) return
    const value = Number(amount)
    if (!(value > 0)) {
      setError('Enter the amount received.')
      return
    }
    setBusy(true)
    setError('')
    const { error: result } = await supabase.rpc('record_invoice_payment', {
      target_org: orgId,
      target_invoice: invoice.id,
      payment_amount: value,
      payment_method: method,
      payment_note: note.trim() || null,
    })
    if (result) setError(result.message)
    else {
      setNote('')
      setPayOpen(false)
      setNotice(
        value >= balance ? 'Paid in full. Thank you!' : `Payment recorded. ${naira(balance - value)} still owed.`,
      )
      onChanged()
    }
    setBusy(false)
  }

  async function buildPdf() {
    // jsPDF is large, so it is only downloaded when someone actually opens a PDF.
    const [{ buildInvoicePdf }, { loadImageAsDataUrl }] = await Promise.all([
      import('../../lib/invoicePdf'),
      import('../../lib/receiptPdf'),
    ])
    const logo = business.logo_url ? await loadImageAsDataUrl(normalizeLogoUrl(business.logo_url)) : null
    const customer = invoice.customer
    const doc = buildInvoicePdf(
      {
        invoiceNumber: invoice.invoice_number,
        status: invoice.status,
        issuedAt: invoice.created_at,
        dueDate: invoice.due_date,
        customer: customer
          ? {
              name: customer.name,
              lines: [customer.phone, customer.address, customer.email].filter((v): v is string => Boolean(v?.trim())),
            }
          : null,
        items: items.map((item) => ({
          description: item.description,
          quantity: Number(item.quantity),
          unitPrice: Number(item.unit_price),
          lineTotal: Number(item.line_total),
        })),
        subtotal: Number(invoice.subtotal),
        discountAmount: Number(invoice.discount_amount),
        taxAmount: Number(invoice.tax_amount),
        taxLabel: 'VAT / tax',
        total: Number(invoice.total),
        amountPaid: Number(invoice.amount_paid),
        balance,
        notes: invoice.notes ?? '',
        payments: payments.map((payment) => ({
          date: payment.created_at,
          method: methodLabel(payment.method),
          amount: Number(payment.amount),
        })),
      },
      {
        name: business.name,
        tagline: business.tagline,
        address: business.address,
        phone: business.phone,
        email: business.email,
        website: business.website,
        currency: business.currency,
        paymentDetails: business.payment_details,
        logoDataUrl: logo,
      },
    )
    return { blob: doc.output('blob') as Blob, filename: invoicePdfFilename(invoice.invoice_number) }
  }

  async function download() {
    setBusy(true)
    setError('')
    try {
      const { blob, filename } = await buildPdf()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create the invoice PDF.')
    }
    setBusy(false)
  }

  // On a phone this hands the real PDF to WhatsApp (or any app) from the share sheet; elsewhere it downloads the PDF.
  async function sharePdf() {
    setBusy(true)
    setError('')
    try {
      const { blob, filename } = await buildPdf()
      const file = new File([blob], filename, { type: 'application/pdf' })
      const text = invoiceMessage(
        invoice,
        business,
        invoice.customer?.name ?? null,
        false,
        invoice.status === 'DRAFT' ? undefined : invoiceLink(invoice.share_token),
      )
      if (navigator.canShare?.({ files: [file] }))
        await navigator.share({ title: `Invoice ${invoice.invoice_number}`, text, files: [file] })
      else {
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = filename
        anchor.click()
        URL.revokeObjectURL(url)
        setNotice('The PDF was downloaded. Attach it in WhatsApp, or use "Message on WhatsApp" to send the text.')
      }
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError'))
        setError(reason instanceof Error ? reason.message : 'Could not share the invoice.')
    }
    setBusy(false)
  }

  function whatsapp(reminder: boolean) {
    const text = invoiceMessage(
      invoice,
      business,
      invoice.customer?.name ?? null,
      reminder,
      invoice.status === 'DRAFT' ? undefined : invoiceLink(invoice.share_token),
    )
    window.open(whatsappUrl(text, invoice.customer?.phone), '_blank', 'noopener,noreferrer')
  }

  const open = invoice.status === 'SENT' || invoice.status === 'OVERDUE'
  const late = invoice.status === 'OVERDUE' ? daysLate(invoice.due_date) : 0
  return (
    <section className="panel invoice-detail" aria-label={`Invoice ${invoice.invoice_number}`}>
      <header className="invoice-detail-head">
        <div>
          <h2>{invoice.invoice_number}</h2>
          <span
            className={`status ${invoice.status === 'PAID' ? 'completed' : invoice.status === 'OVERDUE' ? 'danger-text' : 'pending'}`}
          >
            {STATUS_LABEL[invoice.status]}
          </span>
          {late > 0 && (
            <small className="field-help">
              {late} day{late === 1 ? '' : 's'} overdue
            </small>
          )}
        </div>
        <button type="button" className="sale-remove" aria-label="Close invoice" onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>

      <p className="field-help">
        {invoice.customer ? `For ${invoice.customer.name}` : 'No customer selected'} · Issued {day(invoice.created_at)}
        {invoice.due_date ? ` · Due ${new Date(`${invoice.due_date}T00:00:00`).toLocaleDateString('en-NG')}` : ''}
      </p>

      {loading ? (
        <p className="field-help">Loading…</p>
      ) : (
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
              {items.length ? (
                items.map((item) => (
                  <tr key={item.id}>
                    <td>{item.description}</td>
                    <td>{Number(item.quantity)}</td>
                    <td className="amount">{naira(item.unit_price)}</td>
                    <td className="amount">{naira(item.line_total)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4}>
                    This invoice was made before line items existed, so only its total ({naira(invoice.total)}) is
                    known.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="invoice-totals">
        <span>Subtotal</span>
        <strong>{naira(invoice.subtotal)}</strong>
        {Number(invoice.discount_amount) > 0 && (
          <>
            <span>Discount</span>
            <strong>-{naira(invoice.discount_amount)}</strong>
          </>
        )}
        {Number(invoice.tax_amount) > 0 && (
          <>
            <span>VAT / tax</span>
            <strong>{naira(invoice.tax_amount)}</strong>
          </>
        )}
        <span>Total</span>
        <strong>{naira(invoice.total)}</strong>
        {Number(invoice.amount_paid) > 0 && (
          <>
            <span>Paid so far</span>
            <strong>-{naira(invoice.amount_paid)}</strong>
          </>
        )}
        <span className="invoice-grand">Balance due</span>
        <strong className="invoice-grand">{naira(balance)}</strong>
      </div>

      {payments.length > 0 && (
        <div>
          <h3>Payments received</h3>
          <ul className="invoice-payments">
            {payments.map((payment) => (
              <li key={payment.id}>
                <span>
                  {day(payment.created_at)} · {methodLabel(payment.method)}
                  {payment.note ? ` · ${payment.note}` : ''}
                </span>
                <strong>{naira(payment.amount)}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}
      {invoice.notes && <p className="field-help">Note: {invoice.notes}</p>}
      {open && !business.payment_details && (
        <p className="field-help">
          Tip: add your bank details under Settings, Business, Payment details, and they will print on every invoice.
        </p>
      )}

      {payOpen && (
        <form className="invoice-pay" onSubmit={recordPayment}>
          <label>
            Amount received (₦)
            <input
              type="number"
              min="0.01"
              max={balance}
              step="0.01"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            Paid by
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              {PAY_METHODS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Note <span className="optional">optional</span>
            <input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Deposit" />
          </label>
          <div className="invoice-form-actions">
            <button type="submit" className="primary" disabled={busy}>
              Record payment
            </button>
            <button type="button" className="secondary" onClick={() => setPayOpen(false)}>
              Not now
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="form-success" role="status">
          {notice}
        </div>
      )}

      <div className="invoice-actions">
        {invoice.status === 'DRAFT' && (
          <>
            <button type="button" className="secondary" disabled={busy || loading} onClick={() => onEdit(items)}>
              Edit
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => void changeStatus('SENT')}>
              Mark as sent
            </button>
          </>
        )}
        {open && !payOpen && (
          <button type="button" className="primary" disabled={busy} onClick={() => setPayOpen(true)}>
            Record payment
          </button>
        )}
        <button type="button" className="secondary" disabled={busy || loading} onClick={() => void download()}>
          Download PDF
        </button>
        <button type="button" className="secondary" disabled={busy || loading} onClick={() => void sharePdf()}>
          Share PDF
        </button>
        {invoice.status !== 'CANCELED' && invoice.status !== 'PAID' && (
          <button type="button" className="secondary" onClick={() => whatsapp(false)}>
            Message on WhatsApp
          </button>
        )}
        {invoice.status !== 'DRAFT' && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const link = invoiceLink(invoice.share_token)
              void navigator.clipboard?.writeText(link).then(
                () => setNotice('Link copied. Anyone with it can view this invoice.'),
                () => setNotice(link),
              )
            }}
          >
            Copy customer link
          </button>
        )}
        {open && (
          <button type="button" className="secondary" onClick={() => whatsapp(true)}>
            Remind customer
          </button>
        )}
        {invoice.status !== 'PAID' && invoice.status !== 'CANCELED' && Number(invoice.amount_paid) === 0 && (
          <button
            type="button"
            className="text-btn danger-text"
            disabled={busy}
            onClick={() => void changeStatus('CANCELED')}
          >
            Cancel invoice
          </button>
        )}
      </div>
    </section>
  )
}
