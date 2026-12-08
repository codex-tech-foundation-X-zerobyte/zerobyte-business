import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { pdfSafe } from './receiptPdf'

// A real PDF invoice (same look as the receipt PDF), drawn with jsPDF so it can be downloaded or handed to WhatsApp as
// an actual file. jsPDF is large, so callers import this module only when someone presses Download or Share.

type Rgb = [number, number, number]
const COLOR = {
  title: [16, 80, 46] as Rgb,
  accent: [20, 164, 87] as Rgb,
  due: [185, 28, 28] as Rgb,
  paleFill: [244, 250, 247] as Rgb,
  border: [220, 236, 228] as Rgb,
  text: [30, 45, 38] as Rgb,
  muted: [96, 128, 112] as Rgb,
  faint: [132, 155, 144] as Rgb,
}

export type InvoicePdfData = {
  invoiceNumber: string
  status: string
  issuedAt: string
  dueDate: string | null
  customer: { name: string; lines: string[] } | null
  items: { description: string; quantity: number; unitPrice: number; lineTotal: number }[]
  subtotal: number
  discountAmount: number
  taxAmount: number
  taxLabel: string
  total: number
  amountPaid: number
  balance: number
  notes: string
  payments: { date: string; method: string; amount: number }[]
}
export type InvoicePdfBusiness = {
  name: string
  tagline?: string
  address: string
  phone: string
  email: string
  website: string
  currency: string
  paymentDetails: string
  logoDataUrl?: string | null
}

export function buildInvoicePdf(invoice: InvoicePdfData, business: InvoicePdfBusiness): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 40
  const contentWidth = pageWidth - margin * 2
  let y = 46
  const money = (value: number) => pdfSafe(`${business.currency} ${Number(value).toLocaleString('en-NG')}`)
  const color = (rgb: Rgb) => doc.setTextColor(rgb[0], rgb[1], rgb[2])
  const stroke = (rgb: Rgb, width = 0.8) => {
    doc.setDrawColor(rgb[0], rgb[1], rgb[2])
    doc.setLineWidth(width)
  }
  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 60) {
      doc.addPage()
      y = 56
    }
  }

  // Business header
  let textX = margin
  if (business.logoDataUrl) {
    try {
      const { width, height } = doc.getImageProperties(business.logoDataUrl)
      const scale = Math.min(46 / width, 46 / height)
      doc.addImage(business.logoDataUrl, 'PNG', margin, y - 8, width * scale, height * scale)
      textX = margin + 58
    } catch {
      /* a bad logo must never block the invoice */
    }
  }
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(17)
  color(COLOR.title)
  doc.text(pdfSafe(business.name), textX, y + 8, { maxWidth: pageWidth - margin - textX })
  let headerBottom = y + 22
  const tagline = pdfSafe(business.tagline).trim()
  if (tagline) {
    doc.setFont('helvetica', 'italic')
    doc.setFontSize(9.5)
    color(COLOR.accent)
    doc.text(tagline, textX, headerBottom, { maxWidth: pageWidth - margin - textX })
    headerBottom += 13
  }
  const contact = [business.address, business.phone, business.email, business.website]
    .map((part) => pdfSafe(part).trim())
    .filter(Boolean)
    .join('  |  ')
  if (contact) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    color(COLOR.muted)
    const lines = doc.splitTextToSize(contact, pageWidth - margin - textX) as string[]
    doc.text(lines, textX, headerBottom)
    headerBottom += lines.length * 11
  }
  y = Math.max(headerBottom, y + 46) + 12
  stroke(COLOR.border, 1)
  doc.line(margin, y, pageWidth - margin, y)
  y += 28

  // Title + number / dates
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(23)
  color(COLOR.title)
  doc.text('INVOICE', margin, y + 6)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)
  color(invoice.status === 'PAID' ? COLOR.accent : invoice.status === 'OVERDUE' ? COLOR.due : COLOR.muted)
  doc.text(pdfSafe(invoice.status === 'CANCELED' ? 'CANCELLED' : invoice.status), margin, y + 22)
  const boxW = 215
  const boxX = pageWidth - margin - boxW
  stroke(COLOR.border, 1)
  doc.roundedRect(boxX, y - 14, boxW, 62, 5, 5, 'S')
  doc.setFontSize(7.5)
  color(COLOR.faint)
  doc.text('INVOICE NO.', boxX + 12, y - 1)
  doc.text('ISSUED', boxX + 12, y + 20)
  doc.text('DUE', boxX + 118, y + 20)
  doc.setFontSize(9.5)
  color(COLOR.text)
  doc.text(pdfSafe(invoice.invoiceNumber), boxX + 12, y + 10)
  doc.text(pdfSafe(new Date(invoice.issuedAt).toLocaleDateString('en-NG')), boxX + 12, y + 32)
  doc.text(
    pdfSafe(invoice.dueDate ? new Date(`${invoice.dueDate}T00:00:00`).toLocaleDateString('en-NG') : 'On receipt'),
    boxX + 118,
    y + 32,
  )
  y += 70

  // Bill to
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  color(COLOR.accent)
  doc.text('BILL TO', margin, y)
  y += 14
  doc.setFontSize(11)
  color(COLOR.text)
  doc.text(pdfSafe(invoice.customer?.name ?? 'Customer'), margin, y)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  color(COLOR.muted)
  for (const line of invoice.customer?.lines ?? []) {
    y += 13
    doc.text(pdfSafe(line), margin, y, { maxWidth: contentWidth })
  }
  y += 18

  // Lines
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    head: [['#', 'Description', 'Qty', 'Unit price', 'Total']],
    body: invoice.items.map((item, index) => [
      String(index + 1),
      pdfSafe(item.description),
      String(item.quantity),
      money(item.unitPrice),
      money(item.lineTotal),
    ]),
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 9,
      cellPadding: 7,
      textColor: COLOR.text,
      lineColor: COLOR.border,
      lineWidth: 0.6,
    },
    headStyles: { fillColor: COLOR.accent, textColor: 255, fontStyle: 'bold', fontSize: 8.5 },
    columnStyles: {
      0: { cellWidth: 26 },
      2: { halign: 'center', cellWidth: 44 },
      3: { halign: 'right' },
      4: { halign: 'right' },
    },
    didParseCell: (data) => {
      if (data.section === 'head' && [2, 3, 4].includes(data.column.index))
        data.cell.styles.halign = data.column.index === 2 ? 'center' : 'right'
    },
  })
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 24

  // Totals
  ensureSpace(170)
  const summaryX = pageWidth - margin - 210
  const row = (label: string, value: string, options: { bold?: boolean; big?: boolean; tint?: Rgb } = {}) => {
    doc.setFont('helvetica', options.bold ? 'bold' : 'normal')
    doc.setFontSize(options.big ? 12 : 10)
    color(options.tint ?? COLOR.text)
    doc.text(pdfSafe(label), summaryX, y)
    doc.text(value, pageWidth - margin, y, { align: 'right' })
    y += options.big ? 20 : 16
  }
  row('Subtotal', money(invoice.subtotal))
  if (invoice.discountAmount > 0) row('Discount', `- ${money(invoice.discountAmount)}`)
  if (invoice.taxAmount > 0) row(invoice.taxLabel, money(invoice.taxAmount))
  stroke(COLOR.accent, 1)
  doc.line(summaryX, y - 6, pageWidth - margin, y - 6)
  y += 6
  row('Total', money(invoice.total), { bold: true })
  if (invoice.amountPaid > 0) row('Paid so far', `- ${money(invoice.amountPaid)}`, { tint: COLOR.accent })
  row(invoice.balance > 0 ? 'Balance due' : 'Balance', money(invoice.balance), {
    bold: true,
    big: true,
    tint: invoice.balance > 0 ? COLOR.title : COLOR.accent,
  })
  y += 6

  // Payments received
  if (invoice.payments.length) {
    ensureSpace(30 + invoice.payments.length * 14)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    color(COLOR.accent)
    doc.text('PAYMENTS RECEIVED', margin, y)
    y += 13
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    color(COLOR.muted)
    for (const payment of invoice.payments) {
      doc.text(pdfSafe(`${new Date(payment.date).toLocaleDateString('en-NG')}  ${payment.method}`), margin, y)
      doc.text(money(payment.amount), margin + 220, y, { align: 'right' })
      y += 14
    }
    y += 8
  }

  // How to pay + notes
  const block = (title: string, text: string) => {
    const lines = doc.splitTextToSize(pdfSafe(text), contentWidth - 24) as string[]
    const height = 30 + lines.length * 12
    ensureSpace(height + 14)
    doc.setFillColor(COLOR.paleFill[0], COLOR.paleFill[1], COLOR.paleFill[2])
    doc.roundedRect(margin, y, contentWidth, height, 5, 5, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    color(COLOR.accent)
    doc.text(title, margin + 12, y + 16)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9.5)
    color(COLOR.text)
    doc.text(lines, margin + 12, y + 31)
    y += height + 14
  }
  if (invoice.balance > 0 && business.paymentDetails.trim()) block('HOW TO PAY', business.paymentDetails.trim())
  if (invoice.notes.trim()) block('NOTES', invoice.notes.trim())

  // Footer
  ensureSpace(40)
  stroke(COLOR.border, 1)
  doc.line(margin, y + 6, pageWidth - margin, y + 6)
  y += 24
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10)
  color(COLOR.title)
  doc.text('Thank you for your business.', margin, y)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  color(COLOR.faint)
  doc.text(pdfSafe('Powered by Zerøbyte'), pageWidth - margin, y, { align: 'right' })
  return doc
}
