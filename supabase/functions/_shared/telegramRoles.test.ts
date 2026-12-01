import { describe, expect, it } from 'vitest'
import { parseRecipients, recipientsFor, roleOfChat } from './telegramRoles'

describe('parseRecipients', () => {
  it('gives chats without a role the bot default, and reads named roles', () => {
    expect(parseRecipients('111, 222:finance, -100333:Support', 'super')).toEqual([
      { chatId: '111', role: 'super' },
      { chatId: '222', role: 'finance' },
      { chatId: '-100333', role: 'support' },
    ])
  })
  it('gives NO access for a role it does not know (a typo must never grant power)', () => {
    expect(parseRecipients('111:finanse, 222:admin', 'super')).toEqual([])
  })
  it('ignores junk and empty values', () => {
    expect(parseRecipients(undefined, 'super')).toEqual([])
    expect(parseRecipients('abc, , 12x', 'super')).toEqual([])
  })
})

describe('roleOfChat', () => {
  it('finds the role of a chat and denies strangers', () => {
    expect(roleOfChat(222, '111, 222:finance', 'super')).toBe('finance')
    expect(roleOfChat(999, '111, 222:finance', 'super')).toBeNull()
    expect(roleOfChat(undefined, '111', 'super')).toBeNull()
  })
})

describe('recipientsFor', () => {
  const chats = '1, 2:finance, 3:support, 4:moderation'
  it('sends payment notices to super and finance only', () => {
    expect(recipientsFor(chats, 'super', 'payment').map((r) => r.chatId)).toEqual(['1', '2'])
  })
  it('sends errors to super and platform only', () => {
    expect(recipientsFor(chats, 'super', 'error').map((r) => r.chatId)).toEqual(['1'])
  })
  it('sends downtime to support too, so they know why customers write in', () => {
    expect(recipientsFor(chats, 'super', 'downtime').map((r) => r.chatId)).toEqual(['1', '3'])
  })
})
