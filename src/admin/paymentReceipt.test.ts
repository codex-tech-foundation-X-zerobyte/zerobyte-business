import { describe, expect, it } from 'vitest'
import {
  formatReceiptAmount,
  normalizePaymentReceipt,
  receiptNeedsReview,
  receiptRows,
  receiptStatusLabel,
} from './paymentReceipt'

const fullRow = {
  id: '11111111-0000-4000-8000-000000000001',
  source: 'payments',
  organization_id: '22222222-0000-4000-8000-000000000002',
  organization_name: 'Test Biz',
  owner_email: 'owner@private-biz.test',
  plan_name: 'Pro',
  price_version_amount: 15000,
  price_version_currency: 'NGN',
  billing_interval: 'monthly',
  amount_kobo: 1500000,
  amount: 15000,
  currency: 'NGN',
  status: 'success',
  provider: 'paystack',
  provider_reference: 'ZB-TEST-109',
  provider_transaction_id: '123456789',
  channel: 'card',
  paid_at: '2026-12-01T10:00:00.000Z',
  created_at: '2026-12-01T09:55:00.000Z',
  failure_reason: null,
  initiated_by_email: 'owner@private-biz.test',
  fee_kobo: null,
  fee_note: 'not recorded',
  period_start: '2026-12-01T10:00:00.000Z',
  period_end: '2027-01-01T10:00:00.000Z',
  subscription_status: 'active',
}

describe('normalizePaymentReceipt', () => {
  it('returns null for a missing or malformed answer', () => {
    expect(normalizePaymentReceipt(null)).toBeNull()
    expect(normalizePaymentReceipt(undefined)).toBeNull()
    expect(normalizePaymentReceipt('nope')).toBeNull()
    expect(normalizePaymentReceipt({})).toBeNull()
    expect(normalizePaymentReceipt({ id: '' })).toBeNull()
  })

  it('keeps every field of a full payment receipt', () => {
    const receipt = normalizePaymentReceipt(fullRow)
    expect(receipt?.id).toBe(fullRow.id)
    expect(receipt?.organization_name).toBe('Test Biz')
    expect(receipt?.owner_email).toBe('owner@private-biz.test')
    expect(receipt?.plan_name).toBe('Pro')
    expect(receipt?.price_version_amount).toBe(15000)
    expect(receipt?.amount_kobo).toBe(1500000)
    expect(receipt?.amount).toBe(15000)
    expect(receipt?.provider_transaction_id).toBe('123456789')
    expect(receipt?.channel).toBe('card')
    // The Paystack fee is not stored anywhere: it must come back null, never invented.
    expect(receipt?.fee_kobo).toBeNull()
    expect(receipt?.fee_note).toBe('not recorded')
  })

  it('fills defaults for a partial answer instead of crashing', () => {
    const receipt = normalizePaymentReceipt({ id: 'abc', amount: '7500' })
    expect(receipt?.source).toBe('payments')
    expect(receipt?.amount).toBe(7500)
    expect(receipt?.currency).toBe('NGN')
    expect(receipt?.status).toBe('pending')
    expect(receipt?.billing_interval).toBe('monthly')
    expect(receipt?.organization_name).toBeNull()
    expect(receipt?.failure_reason).toBeNull()
  })

  it('keeps a subscription_payments source', () => {
    const receipt = normalizePaymentReceipt({ ...fullRow, source: 'subscription_payments', amount_kobo: null })
    expect(receipt?.source).toBe('subscription_payments')
    expect(receipt?.amount_kobo).toBeNull()
  })
})

describe('receipt status labels', () => {
  it('maps stored statuses to plain words', () => {
    expect(receiptStatusLabel('success')).toBe('Successful')
    expect(receiptStatusLabel('successful')).toBe('Successful')
    expect(receiptStatusLabel('pending')).toBe('Pending')
    expect(receiptStatusLabel('failed')).toBe('Failed')
    expect(receiptStatusLabel('mismatch')).toBe('Needs review')
    expect(receiptStatusLabel('refunded')).toBe('Refunded')
    expect(receiptStatusLabel('weird')).toBe('weird')
  })

  it('flags failed, mismatch and refunded payments for review', () => {
    expect(receiptNeedsReview('failed')).toBe(true)
    expect(receiptNeedsReview('mismatch')).toBe(true)
    expect(receiptNeedsReview('refunded')).toBe(true)
    expect(receiptNeedsReview('success')).toBe(false)
    expect(receiptNeedsReview('pending')).toBe(false)
  })
})

describe('receiptRows', () => {
  it('lists every field the receipt view shows, with the fee marked not recorded', () => {
    const receipt = normalizePaymentReceipt(fullRow)
    expect(receipt).not.toBeNull()
    const rows = receiptRows(receipt!)
    const byLabel = new Map(rows)
    expect(byLabel.get('Organization')).toBe('Test Biz')
    expect(byLabel.get('Amount paid')).toBe('₦15,000')
    expect(byLabel.get('Plan price')).toBe('₦15,000 / monthly')
    expect(byLabel.get('Paystack fee')).toBe('not recorded')
    expect(byLabel.get('Status')).toBe('Successful')
    expect(byLabel.get('Reference')).toBe('ZB-TEST-109')
    expect(formatReceiptAmount(15000)).toBe('₦15,000')
  })
})
