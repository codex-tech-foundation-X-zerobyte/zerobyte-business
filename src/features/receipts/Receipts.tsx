import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { EmptyInline, PageIntro, TableSkeleton } from '../../components/ui'
import { amountInWords, normalizeLogoUrl, paymentMethodLabel } from '../../lib/format'
import {
  businessContactLine,
  describePayment,
  describeReceiptCustomer,
  normalizeReceiptRow,
} from '../../lib/receiptData'
import type { ReceiptPdfData } from '../../lib/receiptPdf'
import { groupByDay } from '../../lib/recordPeriods'
import { supabase } from '../../lib/supabase'
import { type BusinessReceiptProfile, type ReceiptRow } from '../../lib/types'
import { DayGroups } from '../records/periods'
import { useOrgTimezone } from '../reports/useOrgTimezone'

const RECEIPT_PAGE = 25
type Paper = 'a4' | '80' | '58'
const PAPER_KEY = 'zerobyte.receipt.paper'
const PAPERS: [Paper, string][] = [
  ['a4', 'A4 page'],
  ['80', '80 mm roll printer'],
  ['58', '58 mm roll printer'],
]
function readPaper(): Paper {
  try {
    const saved = window.localStorage.getItem(PAPER_KEY)
    return saved === '80' || saved === '58' ? saved : 'a4'
  } catch {
    return 'a4'
  }
}

export function Receipts({ orgId, canRefund = false }: { orgId: string; canRefund?: boolean }) {
  const timezone = useOrgTimezone(orgId)
  const [paper, setPaper] = useState<Paper>(readPaper)
  const [rows, setRows] = useState<ReceiptRow[]>([])
  const [business, setBusiness] = useState<BusinessReceiptProfile>({
    name: '',
    tagline: '',
    address: '',
    phone: '',
    email: '',
    website: '',
    logo_url: '',
    currency: 'NGN',
  })
  const [preview, setPreview] = useState<ReceiptRow | null>(null)
  const [logoFailed, setLogoFailed] = useState(false)
  const [error, setError] = useState('')
  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null)
  const [businessLoaded, setBusinessLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  useEffect(() => {
    if (!supabase) return
    Promise.all([
      supabase
        .from('sales')
        .select(
          'id,customer_id,receipt_number,status,total,tax_amount,discount_amount,payment_method,created_at,customer:customers(name,phone,email,address),sale_payments(method,amount),sale_items(id,quantity,unit_price,line_total,products(name,sku))',
        )
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        .range(0, RECEIPT_PAGE - 1),
      supabase
        .from('organizations')
        .select('name,tagline,address,phone,email,website,logo_url,currency')
        .eq('id', orgId)
        .single(),
    ]).then(([salesResult, orgResult]) => {
      if (salesResult.error) setError(salesResult.error.message)
      if (orgResult.error) setError(orgResult.error.message)
      setRows(((salesResult.data ?? []) as unknown as Record<string, unknown>[]).map(normalizeReceiptRow))
      setHasMore((salesResult.data ?? []).length === RECEIPT_PAGE)
      if (orgResult.data) {
        setBusinessLoaded(true)
        setLogoFailed(false)
        setBusiness({
          name: orgResult.data.name,
          tagline: orgResult.data.tagline ?? '',
          address: orgResult.data.address ?? '',
          phone: orgResult.data.phone ?? '',
          email: orgResult.data.email ?? '',
          website: orgResult.data.website ?? '',
          logo_url: normalizeLogoUrl(orgResult.data.logo_url),
          currency: orgResult.data.currency ?? 'NGN',
        })
      }
      setLoading(false)
    })
  }, [orgId])
  function toReceiptPdfData(row: ReceiptRow): ReceiptPdfData {
    return {
      receiptNumber: row.receipt_number ?? `RC-${row.id.slice(0, 8).toUpperCase()}`,
      createdAt: row.created_at,
      paymentMethod: describePayment(row, business.currency) ?? paymentMethodLabel(row.payment_method),
      subtotal: Number(row.total) + Number(row.discount_amount ?? 0),
      discountAmount: Number(row.discount_amount ?? 0),
      taxAmount: Number(row.tax_amount),
      taxLabel: 'VAT / tax',
      total: Number(row.total) + Number(row.tax_amount),
      amountInWords: amountInWords(Number(row.total) + Number(row.tax_amount)),
      customer: describeReceiptCustomer(row),
      items: row.sale_items.map((item) => ({
        name: item.products?.name ?? 'Item',
        sku: item.products?.sku,
        quantity: item.quantity,
        unitPrice: Number(item.unit_price),
        lineTotal: Number(item.line_total),
      })),
    }
  }
  async function generateReceiptPdfBlob(row: ReceiptRow) {
    if (!businessLoaded) throw new Error('Your business profile has not loaded yet. Try again in a moment.')
    // jsPDF is large, so it is downloaded only when someone actually prints a receipt.
    if (paper !== 'a4') {
      // Roll printers (58 mm and 80 mm): one narrow page in black and white, as long as the receipt.
      const [{ buildThermalReceiptPdf }, { receiptPdfFilename: nameFor }] = await Promise.all([
        import('../../lib/thermalReceipt'),
        import('../../lib/receiptPdf'),
      ])
      const roll = buildThermalReceiptPdf(toReceiptPdfData(row), business, paper === '58' ? 58 : 80)
      const number = row.receipt_number ?? `RC-${row.id.slice(0, 8).toUpperCase()}`
      return { blob: roll.output('blob') as Blob, filename: nameFor(`${number}-${paper}mm`) }
    }
    const { buildReceiptPdf, loadImageAsDataUrl, receiptPdfFilename } = await import('../../lib/receiptPdf')
    const logoDataUrl = business.logo_url ? await loadImageAsDataUrl(business.logo_url) : null
    const doc = buildReceiptPdf(toReceiptPdfData(row), {
      name: business.name,
      tagline: business.tagline,
      address: business.address,
      phone: business.phone,
      email: business.email,
      website: business.website,
      currency: business.currency,
      logoDataUrl,
    })
    const filename = receiptPdfFilename(row.receipt_number ?? `RC-${row.id.slice(0, 8).toUpperCase()}`)
    return { blob: doc.output('blob') as Blob, filename }
  }
  async function download(row: ReceiptRow) {
    setPdfBusyId(row.id)
    try {
      const { blob, filename } = await generateReceiptPdfBlob(row)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not generate the receipt PDF.')
    } finally {
      setPdfBusyId(null)
    }
  }
  // Puts the items back in stock and takes the sale out of sales totals and the customer's credit balance.
  async function refund(row: ReceiptRow) {
    if (!supabase) return
    const number = row.receipt_number ?? `RC-${row.id.slice(0, 8).toUpperCase()}`
    const reason = window.prompt(
      `Refund receipt ${number} (₦${(Number(row.total) + Number(row.tax_amount)).toLocaleString('en-NG')})?\nThe items go back into stock. This cannot be undone.\n\nReason (optional), then press OK:`,
      '',
    )
    if (reason === null) return
    setPdfBusyId(row.id)
    const { error: result } = await supabase.rpc('refund_sale', {
      target_org: orgId,
      target_sale: row.id,
      reason: reason.trim() || null,
    })
    if (result) setError(result.message)
    else {
      setError('')
      setRows((current) => current.map((entry) => (entry.id === row.id ? { ...entry, status: 'refunded' } : entry)))
      setPreview((current) => (current?.id === row.id ? { ...current, status: 'refunded' } : current))
    }
    setPdfBusyId(null)
  }
  async function share(row: ReceiptRow) {
    setPdfBusyId(row.id)
    try {
      const { blob, filename } = await generateReceiptPdfBlob(row)
      const title = `Receipt ${row.receipt_number ?? row.id.slice(0, 8).toUpperCase()}`
      const summary = `Receipt ${row.receipt_number ?? row.id.slice(0, 8).toUpperCase()} from ${business.name}. Total: ${business.currency} ${Number(row.total).toLocaleString('en-NG')}`
      const file = new File([blob], filename, { type: 'application/pdf' })
      // Web Share API Level 2 (file sharing) -- where supported (most
      // mobile browsers), this hands the real PDF straight to WhatsApp,
      // Mail, etc. from the share sheet, not just a text summary.
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ title, text: summary, files: [file] })
        return
      }
      if (navigator.share) {
        await navigator.share({ title, text: summary })
        return
      }
      await download(row)
      const phone = window.prompt(
        'Optional WhatsApp number, including country code. The branded PDF has been downloaded for you to attach manually:',
      )
      if (phone)
        window.open(
          `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(summary)}`,
          '_blank',
          'noopener,noreferrer',
        )
    } catch (reason) {
      // AbortError just means the person closed the native share sheet --
      // not a real failure worth surfacing.
      if (reason instanceof DOMException && reason.name === 'AbortError') return
      setError(reason instanceof Error ? reason.message : 'Could not share the receipt PDF.')
    } finally {
      setPdfBusyId(null)
    }
  }
  // The page shows the newest receipts first and fetches older ones on request, so a business with years of sales
  // never makes the app download (and the database read) its whole history on every visit.
  async function loadMore() {
    if (!supabase || loadingMore) return
    setLoadingMore(true)
    const { data, error: result } = await supabase
      .from('sales')
      .select(
        'id,customer_id,receipt_number,status,total,tax_amount,discount_amount,payment_method,created_at,customer:customers(name,phone,email,address),sale_payments(method,amount),sale_items(id,quantity,unit_price,line_total,products(name,sku))',
      )
      .eq('organization_id', orgId)
      .order('created_at', { ascending: false })
      .range(rows.length, rows.length + RECEIPT_PAGE - 1)
    if (result) setError(result.message)
    else {
      setRows((current) => [
        ...current,
        ...((data ?? []) as unknown as Record<string, unknown>[]).map(normalizeReceiptRow),
      ])
      setHasMore((data ?? []).length === RECEIPT_PAGE)
    }
    setLoadingMore(false)
  }
  return (
    <div className="page">
      <PageIntro label="Receipts" title="Every sale, ready to prove." description="Every sale, ready to prove." />
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      <section className="panel table-panel">
        <label className="receipt-paper">
          Print receipts for
          <select
            value={paper}
            onChange={(event) => {
              const next = event.target.value as Paper
              setPaper(next)
              try {
                window.localStorage.setItem(PAPER_KEY, next)
              } catch {
                // The choice then lasts until the page is closed.
              }
            }}
          >
            {PAPERS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          <small className="field-help">Applies to Download PDF and Share on this device.</small>
        </label>
        {loading ? (
          <TableSkeleton />
        ) : rows.length ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Customer</th>
                    <th>Time</th>
                    <th>Total</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  <DayGroups
                    groups={groupByDay(rows, (row) => row.created_at, timezone)}
                    colSpan={5}
                    dayTotals={new Map()}
                    summary={(_day, _known, dayRows) =>
                      `${dayRows.length} receipt${dayRows.length === 1 ? '' : 's'} · ₦${dayRows.reduce((sum, row) => sum + Number(row.total) + Number(row.tax_amount), 0).toLocaleString('en-NG')}`
                    }
                    renderRow={(row) => (
                      <tr key={row.id}>
                        <td className="mono">
                          {row.receipt_number ?? `RC-${row.id.slice(0, 8).toUpperCase()}`}
                          {row.status === 'refunded' && <span className="status refunded">Refunded</span>}
                        </td>
                        <td>{describeReceiptCustomer(row).name}</td>
                        <td>
                          {new Date(row.created_at).toLocaleTimeString('en-NG', {
                            timeZone: timezone,
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="amount">
                          ₦{(Number(row.total) + Number(row.tax_amount)).toLocaleString('en-NG')}
                        </td>
                        <td>
                          <button className="text-btn" onClick={() => setPreview(row)}>
                            Preview
                          </button>
                          <button
                            className="text-btn"
                            disabled={pdfBusyId === row.id}
                            onClick={() => void download(row)}
                          >
                            {pdfBusyId === row.id ? 'Preparing…' : 'Download PDF'}
                          </button>
                          <button className="text-btn" disabled={pdfBusyId === row.id} onClick={() => void share(row)}>
                            Share
                          </button>
                          {canRefund && row.status === 'completed' && (
                            <button
                              className="text-btn danger-text"
                              disabled={pdfBusyId === row.id}
                              onClick={() => void refund(row)}
                            >
                              Refund
                            </button>
                          )}
                        </td>
                      </tr>
                    )}
                  />
                </tbody>
              </table>
            </div>
            {hasMore && (
              <div className="load-more">
                <button type="button" className="secondary" disabled={loadingMore} onClick={() => void loadMore()}>
                  {loadingMore ? 'Loading…' : 'Load older receipts'}
                </button>
              </div>
            )}
          </>
        ) : (
          <EmptyInline title="No receipts yet" text="Complete a sale and its receipt will appear here." />
        )}
      </section>
      {preview && (
        <div className="receipt-preview-backdrop" onClick={() => setPreview(null)}>
          <article className="receipt-preview" onClick={(event) => event.stopPropagation()}>
            <button className="icon-btn receipt-close" onClick={() => setPreview(null)} aria-label="Close receipt">
              <X size={16} />
            </button>
            <header className="receipt-document-header">
              {business.logo_url && !logoFailed ? (
                <img
                  className="receipt-logo"
                  src={business.logo_url}
                  alt={`${business.name} logo`}
                  onError={() => setLogoFailed(true)}
                />
              ) : (
                <div className="receipt-brand-mark">{(business.name || 'ø').trim().charAt(0).toUpperCase()}</div>
              )}
              <div>
                <h2>{business.name}</h2>
                {business.tagline && <p className="receipt-tagline">{business.tagline}</p>}
                <small>{businessContactLine(business).join('  ·  ')}</small>
              </div>
            </header>
            <div className="receipt-title-row">
              <div>
                <h1>SALES RECEIPT</h1>
                <p>Thank you for your business!</p>
              </div>
              <div className="receipt-meta-grid">
                <div>
                  <small>Receipt No.</small>
                  <strong>{preview.receipt_number ?? `RC-${preview.id.slice(0, 8).toUpperCase()}`}</strong>
                </div>
                <div>
                  <small>Date & time</small>
                  <strong>{new Date(preview.created_at).toLocaleString('en-NG')}</strong>
                </div>
              </div>
            </div>
            <div className="receipt-customer">
              <small>CUSTOMER</small>
              <strong>{describeReceiptCustomer(preview).name}</strong>
              {describeReceiptCustomer(preview).lines.map((line) => (
                <span key={line}>{line}</span>
              ))}
            </div>
            <div className="receipt-table-wrap">
              <table className="receipt-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Item</th>
                    <th>Qty</th>
                    <th>Unit price</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sale_items.map((item, index) => (
                    <tr key={item.id}>
                      <td>{index + 1}</td>
                      <td>
                        <strong>{item.products?.name ?? 'Item'}</strong>
                        {item.products?.sku && <small>{item.products.sku}</small>}
                        <span className="receipt-calc">
                          {item.quantity} × {business.currency} {Number(item.unit_price).toLocaleString('en-NG')}
                        </span>
                      </td>
                      <td>{item.quantity}</td>
                      <td>
                        {business.currency} {Number(item.unit_price).toLocaleString('en-NG')}
                      </td>
                      <td>
                        {business.currency} {Number(item.line_total).toLocaleString('en-NG')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="receipt-summary">
              <div>
                <span>Subtotal</span>
                <strong>
                  {business.currency}{' '}
                  {(Number(preview.total) + Number(preview.discount_amount ?? 0)).toLocaleString('en-NG')}
                </strong>
              </div>
              <div>
                <span>Discount</span>
                <strong>
                  {Number(preview.discount_amount ?? 0) > 0 ? '− ' : ''}
                  {business.currency} {Number(preview.discount_amount ?? 0).toLocaleString('en-NG')}
                </strong>
              </div>
              <div>
                <span>VAT / tax</span>
                <strong>
                  {business.currency} {Number(preview.tax_amount).toLocaleString('en-NG')}
                </strong>
              </div>
              <div className="receipt-grand-total">
                <span>Total</span>
                <strong>
                  {business.currency} {(Number(preview.total) + Number(preview.tax_amount)).toLocaleString('en-NG')}
                </strong>
              </div>
            </div>
            <div className="receipt-detail-grid">
              <div className="receipt-payment">
                <span>Payment method</span>
                <strong>
                  {describePayment(preview, business.currency) ?? paymentMethodLabel(preview.payment_method)}
                </strong>
              </div>
              <div className="receipt-words">
                <small>AMOUNT IN WORDS</small>
                <p>{amountInWords(Number(preview.total) + Number(preview.tax_amount))}</p>
              </div>
            </div>
            <footer className="receipt-document-footer">
              <strong>✓ &nbsp; Thank you for your business.</strong>
              <span>Powered by Zerøbyte</span>
            </footer>
            <div className="action-row receipt-actions">
              <button
                className="primary receipt-print"
                disabled={pdfBusyId === preview.id || !businessLoaded}
                onClick={() => void download(preview)}
              >
                {pdfBusyId === preview.id ? 'Preparing…' : 'Download PDF'}
              </button>
              <button
                className="secondary"
                disabled={pdfBusyId === preview.id || !businessLoaded}
                onClick={() => void share(preview)}
              >
                Share / WhatsApp
              </button>
            </div>
          </article>
        </div>
      )}
    </div>
  )
}
