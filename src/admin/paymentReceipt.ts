/** Payment receipt detail for the Admin Revenue page (admin_get_payment_receipt). */

export type PaymentReceipt = {
  id: string
  source: 'payments' | 'subscription_payments'
  organization_id: string | null
  organization_name: string | null
  owner_email: string | null
  plan_name: string | null
  price_version_amount: number | null
  price_version_currency: string | null
  billing_interval: string
  amount_kobo: number | null
  amount: number
  currency: string
  status: string
  provider: string
  provider_reference: string | null
  provider_transaction_id: string | null
  channel: string | null
  paid_at: string | null
  created_at: string | null
  failure_reason: string | null
  initiated_by_email: string | null
  fee_kobo: number | null
  fee_note: string | null
  period_start: string | null
  period_end: string | null
  subscription_status: string | null
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const num = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(parsed) ? parsed : null
}

/** Fills anything the database left out, so a partial answer never crashes the receipt view. */
export function normalizePaymentReceipt(raw: unknown): PaymentReceipt | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  if (typeof source.id !== 'string' || source.id === '') return null
  return {
    id: source.id,
    source: source.source === 'subscription_payments' ? 'subscription_payments' : 'payments',
    organization_id: text(source.organization_id),
    organization_name: text(source.organization_name),
    owner_email: text(source.owner_email),
    plan_name: text(source.plan_name),
    price_version_amount: num(source.price_version_amount),
    price_version_currency: text(source.price_version_currency),
    billing_interval: text(source.billing_interval) ?? 'monthly',
    amount_kobo: num(source.amount_kobo),
    amount: num(source.amount) ?? 0,
    currency: text(source.currency) ?? 'NGN',
    status: text(source.status) ?? 'pending',
    provider: text(source.provider) ?? 'paystack',
    provider_reference: text(source.provider_reference),
    provider_transaction_id: text(source.provider_transaction_id),
    channel: text(source.channel),
    paid_at: text(source.paid_at),
    created_at: text(source.created_at),
    failure_reason: text(source.failure_reason),
    initiated_by_email: text(source.initiated_by_email),
    fee_kobo: num(source.fee_kobo),
    fee_note: text(source.fee_note),
    period_start: text(source.period_start),
    period_end: text(source.period_end),
    subscription_status: text(source.subscription_status),
  }
}

const STATUS_LABELS: Record<string, string> = {
  success: 'Successful',
  successful: 'Successful',
  pending: 'Pending',
  processing: 'Processing',
  failed: 'Failed',
  mismatch: 'Needs review',
  canceled: 'Canceled',
  refunded: 'Refunded',
  reversed: 'Reversed',
  partially_refunded: 'Partially refunded',
  abandoned: 'Abandoned',
}

export function receiptStatusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}

/** Failed and mismatch payments (and refunds/reversals) need a human to look at them. */
export function receiptNeedsReview(status: string): boolean {
  return ['failed', 'mismatch', 'refunded', 'reversed', 'partially_refunded'].includes(status)
}

export function formatReceiptAmount(amount: number, currency = 'NGN'): string {
  const symbol = currency === 'NGN' ? '₦' : `${currency} `
  return `${symbol}${Number(amount || 0).toLocaleString('en-NG')}`
}

export function formatReceiptDate(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-NG')
}

/** Label/value rows for the receipt panel and the PDF, in display order. */
export function receiptRows(receipt: PaymentReceipt): [string, string][] {
  const rows: [string, string][] = [
    ['Organization', receipt.organization_name ?? '—'],
    ['Owner email', receipt.owner_email ?? '—'],
    ['Plan', receipt.plan_name ?? '—'],
    [
      'Plan price',
      receipt.price_version_amount !== null
        ? `${formatReceiptAmount(receipt.price_version_amount, receipt.price_version_currency ?? receipt.currency)} / ${receipt.billing_interval}`
        : '—',
    ],
    ['Amount paid', formatReceiptAmount(receipt.amount, receipt.currency)],
    [
      'Paystack fee',
      receipt.fee_kobo !== null
        ? formatReceiptAmount(receipt.fee_kobo / 100, receipt.currency)
        : (receipt.fee_note ?? 'not recorded'),
    ],
    ['Status', receiptStatusLabel(receipt.status)],
    ['Provider', receipt.provider],
    ['Reference', receipt.provider_reference ?? '—'],
    ['Paystack transaction', receipt.provider_transaction_id ?? '—'],
    ['Channel', receipt.channel ?? '—'],
    ['Paid at', formatReceiptDate(receipt.paid_at)],
    ['Started', formatReceiptDate(receipt.created_at)],
    ['Started by', receipt.initiated_by_email ?? '—'],
    [
      'Subscription period',
      receipt.period_start
        ? `${formatReceiptDate(receipt.period_start)} — ${formatReceiptDate(receipt.period_end)}`
        : '—',
    ],
    ['Subscription status', receipt.subscription_status ?? '—'],
  ]
  return rows
}

/** Downloads the receipt as a PDF. jsPDF is large, so it is loaded only when asked for. */
export async function downloadPaymentReceiptPdf(receipt: PaymentReceipt): Promise<void> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'pt', format: 'a4' })
  const margin = 48
  let y = 64
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text('Zerøbyte — Payment receipt', margin, y)
  y += 28
  doc.setFontSize(11)
  doc.setFont('helvetica', 'normal')
  for (const [label, value] of receiptRows(receipt)) {
    if (y > 760) {
      doc.addPage()
      y = 64
    }
    doc.setFont('helvetica', 'bold')
    doc.text(label, margin, y)
    doc.setFont('helvetica', 'normal')
    doc.text(String(value), margin + 170, y)
    y += 20
  }
  if (receipt.failure_reason) {
    y += 8
    doc.setFont('helvetica', 'bold')
    doc.text('Failure reason', margin, y)
    y += 20
    doc.setFont('helvetica', 'normal')
    doc.text(doc.splitTextToSize(receipt.failure_reason, 500), margin, y)
  }
  const reference = (receipt.provider_reference ?? receipt.id).replace(/[^A-Za-z0-9_-]/g, '-')
  doc.save(`zerobyte-payment-receipt-${reference}.pdf`)
}
