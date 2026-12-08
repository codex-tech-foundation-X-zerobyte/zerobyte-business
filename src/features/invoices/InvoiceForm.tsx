import { Plus, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { FormDisclosure } from '../../components/ui'
import {
  type InvoiceCustomer,
  type InvoiceItemRow,
  type InvoiceLine,
  type InvoiceRow,
  dueInDays,
  emptyLine,
  invoiceTotals,
  lineTotal,
  validateLines,
} from '../../lib/invoices'
import { supabase } from '../../lib/supabase'

const naira = (value: number) => `₦${value.toLocaleString('en-NG')}`

type Props = {
  orgId: string
  branchId: string | null
  customers: InvoiceCustomer[]
  products: { name: string; price: number }[]
  taxRate: number
  /** An existing draft to change; null to write a new invoice. */
  editing: { invoice: InvoiceRow; items: InvoiceItemRow[] } | null
  openSignal: number
  onSaved: (id: string) => void
  onCancelEdit: () => void
}

export function InvoiceForm({
  orgId,
  branchId,
  customers,
  products,
  taxRate,
  editing,
  openSignal,
  onSaved,
  onCancelEdit,
}: Props) {
  const [customerId, setCustomerId] = useState('')
  const [lines, setLines] = useState<InvoiceLine[]>([emptyLine()])
  const [dueDate, setDueDate] = useState('')
  const [discount, setDiscount] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // Loading a draft into the form (or clearing it for a new invoice).
  useEffect(() => {
    if (editing) {
      setCustomerId(editing.invoice.customer_id ?? '')
      setLines(
        editing.items.length
          ? editing.items.map((item) => ({
              description: item.description,
              quantity: String(Number(item.quantity)),
              unit_price: String(Number(item.unit_price)),
            }))
          : [emptyLine()],
      )
      setDueDate(editing.invoice.due_date ?? '')
      setDiscount(Number(editing.invoice.discount_amount) > 0 ? String(Number(editing.invoice.discount_amount)) : '')
      setNotes(editing.invoice.notes ?? '')
    } else {
      setCustomerId('')
      setLines([emptyLine()])
      setDueDate('')
      setDiscount('')
      setNotes('')
    }
    setError('')
  }, [editing])

  const totals = useMemo(() => invoiceTotals(lines, discount, taxRate), [lines, discount, taxRate])
  const priceByName = useMemo(
    () => new Map(products.map((product) => [product.name.toLowerCase(), product.price])),
    [products],
  )

  function setLine(index: number, patch: Partial<InvoiceLine>) {
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)))
  }
  // Typing the exact name of a product fills in its price (only when no price has been typed yet).
  function describe(index: number, text: string) {
    const known = priceByName.get(text.trim().toLowerCase())
    setLines((current) =>
      current.map((line, i) =>
        i === index
          ? {
              ...line,
              description: text,
              unit_price: line.unit_price === '' && known != null ? String(known) : line.unit_price,
            }
          : line,
      ),
    )
  }

  async function save(sendNow: boolean) {
    if (!supabase || busy) return
    const problem = validateLines(lines)
    if (problem) {
      setError(problem)
      return
    }
    if (totals.discountAmount < (Number(discount) || 0)) {
      setError('The discount cannot be more than the subtotal.')
      return
    }
    setBusy(true)
    setError('')
    const payloadLines = lines
      .filter((line) => line.description.trim() || line.unit_price.trim())
      .map((line) => ({
        description: line.description.trim(),
        quantity: Number(line.quantity),
        unit_price: Number(line.unit_price),
      }))
    const common = {
      target_org: orgId,
      target_customer: customerId || null,
      items: payloadLines,
      target_due_date: dueDate || null,
      invoice_notes: notes.trim() || null,
      discount_amount: totals.discountAmount,
    }
    if (editing) {
      const { error: result } = await supabase.rpc('update_draft_invoice', {
        ...common,
        target_invoice: editing.invoice.id,
      })
      if (result) setError(result.message)
      else {
        if (sendNow) {
          const { error: sendError } = await supabase
            .from('invoices')
            .update({ status: 'SENT' })
            .eq('id', editing.invoice.id)
            .eq('organization_id', orgId)
          if (sendError) {
            setError(sendError.message)
            setBusy(false)
            return
          }
        }
        onSaved(editing.invoice.id)
      }
    } else {
      const { data, error: result } = await supabase.rpc('create_invoice', {
        ...common,
        target_branch: branchId,
        send_now: sendNow,
      })
      if (result) setError(result.message)
      else onSaved(String(data))
    }
    setBusy(false)
  }

  return (
    <FormDisclosure
      featured
      mode="toggle"
      label="New invoice"
      heading={editing ? `Edit ${editing.invoice.invoice_number}` : 'New invoice'}
      openSignal={openSignal}
      forceOpen={Boolean(editing)}
      onClose={onCancelEdit}
    >
      <form
        className="panel invoice-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save(false)
        }}
      >
        <div className="settings-grid">
          <label className="settings-field">
            Customer <span className="optional">optional</span>
            <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">No customer selected</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name}
                </option>
              ))}
            </select>
          </label>
          <label className="settings-field">
            Due date <span className="optional">optional</span>
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            <span className="invoice-quick">
              {[7, 14, 30].map((days) => (
                <button key={days} type="button" className="text-btn" onClick={() => setDueDate(dueInDays(days))}>
                  {days} days
                </button>
              ))}
            </span>
          </label>
        </div>

        <fieldset className="invoice-lines">
          <legend>What are you billing for?</legend>
          <datalist id="invoice-product-names">
            {products.slice(0, 500).map((product) => (
              <option key={product.name} value={product.name} />
            ))}
          </datalist>
          {lines.map((line, index) => (
            <div className="invoice-line" key={index}>
              <label>
                Description
                <input
                  list="invoice-product-names"
                  maxLength={200}
                  value={line.description}
                  onChange={(e) => describe(index, e.target.value)}
                  placeholder="Item or service"
                />
              </label>
              <label>
                Qty
                <input
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={line.quantity}
                  onChange={(e) => setLine(index, { quantity: e.target.value })}
                />
              </label>
              <label>
                Price (₦)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={line.unit_price}
                  onChange={(e) => setLine(index, { unit_price: e.target.value })}
                  placeholder="0"
                />
              </label>
              <strong className="invoice-line-total">{naira(lineTotal(line))}</strong>
              <button
                type="button"
                className="sale-remove"
                aria-label={`Remove line ${index + 1}`}
                disabled={lines.length === 1}
                onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button type="button" className="secondary" onClick={() => setLines((current) => [...current, emptyLine()])}>
            <Plus size={16} /> Add line
          </button>
        </fieldset>

        <div className="settings-grid">
          <label className="settings-field">
            Discount (₦) <span className="optional">optional</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={discount}
              onChange={(e) => setDiscount(e.target.value)}
              placeholder="0"
            />
          </label>
          <label className="settings-field">
            Note to the customer <span className="optional">optional</span>
            <textarea
              rows={2}
              maxLength={1000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Delivery on Friday"
            />
          </label>
        </div>

        <div className="invoice-totals" aria-live="polite">
          <span>Subtotal</span>
          <strong>{naira(totals.subtotal)}</strong>
          {totals.discountAmount > 0 && (
            <>
              <span>Discount</span>
              <strong>-{naira(totals.discountAmount)}</strong>
            </>
          )}
          {taxRate > 0 && (
            <>
              <span>VAT / tax ({taxRate}%)</span>
              <strong>{naira(totals.tax)}</strong>
            </>
          )}
          <span className="invoice-grand">Total</span>
          <strong className="invoice-grand">{naira(totals.total)}</strong>
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="invoice-form-actions">
          <button type="submit" className="secondary" disabled={busy}>
            {editing ? 'Save changes' : 'Save as draft'}
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void save(true)}>
            {editing ? 'Save and mark as sent' : 'Save and mark as sent'}
          </button>
        </div>
      </form>
    </FormDisclosure>
  )
}
