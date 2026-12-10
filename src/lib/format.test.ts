import { describe, expect, it } from 'vitest'
import { amountInWords, paymentMethodLabel } from './format'

describe('amountInWords', () => {
  it('spells kobo out and never drops the second decimal', () => {
    expect(amountInWords(1500.5)).toBe('One Thousand Five Hundred Naira and Fifty Kobo Only')
    expect(amountInWords(100)).toBe('One Hundred Naira Only')
    expect(amountInWords(0)).toBe('Zero Naira Only')
  })
})

describe('paymentMethodLabel', () => {
  it('turns stored enum values into readable labels', () => {
    expect(paymentMethodLabel('bank_transfer')).toBe('Bank transfer')
    expect(paymentMethodLabel('cash')).toBe('Cash')
    expect(paymentMethodLabel('pos')).toBe('Pos')
  })
  it('never renders blank or "null" for missing values', () => {
    expect(paymentMethodLabel(null)).toBe('—')
    expect(paymentMethodLabel(undefined)).toBe('—')
    expect(paymentMethodLabel('')).toBe('—')
  })
})
