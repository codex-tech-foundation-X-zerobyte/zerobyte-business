import { toWhatsAppNumber } from './whatsapp'

// The arithmetic and wording for invoices lives here, in plain functions, so the form, the PDF, the WhatsApp text and
// the tests all agree. The database recomputes every total itself (see create_invoice); this only previews it.

export type InvoiceLine = { description: string; quantity: string; unit_price: string }
export const emptyLine = (): InvoiceLine => ({ description: '', quantity: '1', unit_price: '' })

export type InvoiceStatus = 'DRAFT' | 'SENT' | 'PAID' | 'OVERDUE' | 'CANCELED'
export const STATUS_LABEL: Record<InvoiceStatus, string> = {
  DRAFT: 'Draft',
  SENT: 'Sent',
  PAID: 'Paid',
  OVERDUE: 'Overdue',
  CANCELED: 'Cancelled',
}
export const PAY_METHODS: [string, string][] = [
  ['cash', 'Cash'],
  ['transfer', 'Bank transfer'],
  ['card', 'Card'],
  ['mobile_money', 'Mobile money'],
  ['other', 'Other'],
]
export const methodLabel = (value: string) => PAY_METHODS.find(([key]) => key === value)?.[1] ?? value

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100
const num = (value: string | number | null | undefined) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export const lineTotal = (line: InvoiceLine) => round2(num(line.quantity) * num(line.unit_price))

export function invoiceTotals(lines: InvoiceLine[], discount: string | number, taxRate: number) {
  const subtotal = round2(lines.reduce((sum, line) => sum + lineTotal(line), 0))
  const discountAmount = Math.min(Math.max(round2(num(discount)), 0), subtotal)
  const tax = round2(((subtotal - discountAmount) * Math.min(Math.max(taxRate, 0), 100)) / 100)
  return { subtotal, discountAmount, tax, total: round2(subtotal - discountAmount + tax) }
}

/** What the form must fix before saving. Returns an empty string when it is fine. */
export function validateLines(lines: InvoiceLine[]): string {
  const used = lines.filter((line) => line.description.trim() || line.unit_price.trim())
  if (!used.length) return 'Add at least one line to the invoice.'
  for (const line of used) {
    if (!line.description.trim()) return 'Every line needs a description.'
    if (!(num(line.quantity) > 0)) return `Enter a quantity above zero for "${line.description.trim()}".`
    if (line.unit_price.trim() === '' || num(line.unit_price) < 0)
      return `Enter a price for "${line.description.trim()}".`
  }
  return ''
}

export const balanceOf = (invoice: { total: number | string; amount_paid: number | string }) =>
  Math.max(0, round2(num(invoice.total) - num(invoice.amount_paid)))

export function daysLate(dueDate: string | null, now = new Date()) {
  if (!dueDate) return 0
  const due = new Date(`${dueDate}T00:00:00`)
  return Math.max(0, Math.floor((now.getTime() - due.getTime()) / 86400000))
}

export function dueInDays(days: number, from = new Date()) {
  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const naira = (value: number) => {
  const amount = num(value)
  // Print both kobo decimals when there are kobo (₦1,500.50, not ₦1,500.5); whole naira stay clean.
  const hasKobo = Math.round(Math.abs(amount) * 100) % 100 !== 0
  return `₦${amount.toLocaleString('en-NG', { minimumFractionDigits: hasKobo ? 2 : 0, maximumFractionDigits: 2 })}`
}

/** The message sent to a customer on WhatsApp: a first invoice, or a reminder when `reminder` is true. */
export function invoiceMessage(
  invoice: { invoice_number: string; total: number; amount_paid: number; due_date: string | null },
  business: { name: string; payment_details?: string },
  customerName: string | null,
  reminder: boolean,
  link?: string,
) {
  const balance = balanceOf(invoice)
  const greeting = customerName ? `Hello ${customerName.trim().split(/\s+/)[0]},` : 'Hello,'
  const due = invoice.due_date ? new Date(`${invoice.due_date}T00:00:00`).toLocaleDateString('en-NG') : null
  const late = daysLate(invoice.due_date)
  const lines = [greeting]
  if (reminder)
    lines.push(
      late > 0
        ? `This is a friendly reminder that invoice ${invoice.invoice_number} from ${business.name} is ${late} day${late === 1 ? '' : 's'} overdue.`
        : `This is a friendly reminder about invoice ${invoice.invoice_number} from ${business.name}.`,
    )
  else lines.push(`Here is invoice ${invoice.invoice_number} from ${business.name}.`)
  lines.push(
    `Amount ${reminder || num(invoice.amount_paid) > 0 ? 'still due' : 'due'}: ${naira(balance)}${due ? ` (due ${due})` : ''}.`,
  )
  if (link) lines.push('', `View your invoice: ${link}`)
  if (business.payment_details?.trim()) lines.push('', 'How to pay:', business.payment_details.trim())
  lines.push('', 'Thank you.')
  return lines.join('\n')
}

export const invoicePdfFilename = (invoiceNumber: string) => `invoice-${invoiceNumber.replace(/[^a-z0-9-]/gi, '-')}.pdf`

export const whatsappTarget = (phone: string | null | undefined) => toWhatsAppNumber(phone)

// ---- shapes shared by the invoice screens ----
export type InvoiceCustomer = {
  id: string
  name: string
  phone: string | null
  email: string | null
  address: string | null
}
export type InvoiceRow = {
  id: string
  invoice_number: string
  status: InvoiceStatus
  subtotal: number
  discount_amount: number
  tax_amount: number
  total: number
  amount_paid: number
  due_date: string | null
  notes: string | null
  created_at: string
  customer_id: string | null
  share_token: string
  customer: { name: string; phone: string | null; email: string | null; address: string | null } | null
}
export const INVOICE_COLUMNS =
  'id,share_token,invoice_number,status,subtotal,discount_amount,tax_amount,total,amount_paid,due_date,notes,created_at,customer_id,customer:customers(name,phone,email,address)'
export type InvoiceItemRow = {
  id: string
  description: string
  quantity: number
  unit_price: number
  line_total: number
}
export type InvoicePaymentRow = { id: string; amount: number; method: string; note: string | null; created_at: string }
export type InvoiceBusiness = {
  name: string
  tagline: string
  address: string
  phone: string
  email: string
  website: string
  logo_url: string
  currency: string
  tax_rate: number
  payment_details: string
}

export const invoiceLink = (token: string, origin = window.location.origin) => `${origin}/?invoice=${token}`
