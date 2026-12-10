import { describe, expect, it } from 'vitest'
import { balanceOf, daysLate, dueInDays, emptyLine, invoiceMessage, invoiceTotals, validateLines } from './invoices'

const line = (description: string, quantity: string, unit_price: string) => ({ description, quantity, unit_price })

describe('invoiceTotals', () => {
  it('adds lines, takes the discount off, then adds tax on what is left', () => {
    const t = invoiceTotals([line('A', '2', '1000'), line('B', '1', '500.50')], '250', 7.5)
    expect(t.subtotal).toBe(2500.5)
    expect(t.discountAmount).toBe(250)
    expect(t.tax).toBe(168.79) // 7.5% of 2250.50, rounded to kobo
    expect(t.total).toBe(2419.29)
  })
  it('never lets the discount exceed the subtotal or go negative', () => {
    expect(invoiceTotals([line('A', '1', '100')], '500', 0).total).toBe(0)
    expect(invoiceTotals([line('A', '1', '100')], '-5', 0).total).toBe(100)
  })
  it('treats blanks and junk as zero', () => {
    expect(invoiceTotals([emptyLine(), line('A', 'x', '10')], '', 0).total).toBe(0)
  })
})

describe('validateLines', () => {
  it('asks for at least one line', () => expect(validateLines([emptyLine()])).toMatch(/at least one/))
  it('asks for a description, quantity and price', () => {
    expect(validateLines([line('', '1', '100')])).toMatch(/description/)
    expect(validateLines([line('Rice', '0', '100')])).toMatch(/quantity/)
    expect(validateLines([line('Rice', '1', '')])).toMatch(/price/)
  })
  it('accepts a good invoice and ignores an untouched spare line', () => {
    expect(validateLines([line('Rice', '2', '100'), emptyLine()])).toBe('')
  })
})

describe('balances and dates', () => {
  it('computes what is still owed', () => {
    expect(balanceOf({ total: 1000, amount_paid: 400 })).toBe(600)
    expect(balanceOf({ total: '1000', amount_paid: '1000' })).toBe(0)
  })
  it('counts days late, never below zero', () => {
    expect(daysLate('2026-11-01', new Date('2026-11-11T12:00:00'))).toBe(10)
    expect(daysLate('2026-12-01', new Date('2026-11-11T12:00:00'))).toBe(0)
    expect(daysLate(null)).toBe(0)
  })
  it('gives a due date N days ahead', () => expect(dueInDays(14, new Date(2026, 11, 20))).toBe('2027-01-03'))
})

describe('invoiceMessage', () => {
  const invoice = { invoice_number: 'INV-0007', total: 10000, amount_paid: 2500, due_date: '2026-11-01' }
  const business = { name: 'Mama Put Stores', payment_details: 'GTBank 0123456789 Mama Put' }
  it('writes a reminder with the balance and how to pay', () => {
    const text = invoiceMessage(invoice, business, 'Bisi Adeyemi', true)
    expect(text).toContain('Hello Bisi,')
    expect(text).toContain('reminder')
    expect(text).toContain('₦7,500')
    expect(text).toContain('GTBank 0123456789')
  })
  it('writes a first invoice message without a reminder tone', () => {
    const text = invoiceMessage({ ...invoice, amount_paid: 0, due_date: null }, { name: 'Shop' }, null, false)
    expect(text).toContain('Here is invoice INV-0007 from Shop')
    expect(text).not.toContain('How to pay')
  })
  it('prints both kobo decimals in the WhatsApp amount', () => {
    const text = invoiceMessage(
      { invoice_number: 'INV-0008', total: 1500.5, amount_paid: 0, due_date: null },
      { name: 'Shop' },
      null,
      false,
    )
    expect(text).toContain('₦1,500.50')
    expect(text).not.toContain('₦1,500.5 ')
  })
})
