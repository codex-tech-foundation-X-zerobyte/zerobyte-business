import { describe, expect, it } from 'vitest'
import type { Deps } from './commands'
import { ACTIONS, canUse, handleUpdate, MENU_LABEL, menuButtons, PROMPT_FIND } from './menu'

const deps: Deps = {
  snapshot: async () => ({ generated_at: '2026-11-30T10:00:00Z', payments: { success_24h: 3, revenue_24h_kobo: 500000, webhooks: {} }, capacity: {} }),
  alerts: async () => [],
  stats: async () => ({ registered_accounts: 10, top_businesses_today: [] }),
  findBusiness: async (q) => (q === 'ghost' ? [] : [{ business: 'Mama Put Stores', plan: 'Basic', subscription_status: 'active', created_at: '2026-11-10T09:00:00Z', products: 4, sales_30d: 9, members: 2 }]),
  ping: async () => ({ dbMs: 20, authOk: true, authMs: 90 }),
  services: async () => [
    { id: 'github', name: 'GitHub', level: 'ok', detail: 'All Systems Operational' },
    { id: 'vercel', name: 'Vercel', level: 'down', detail: 'Major outage' },
  ],
  supportQueue: async () => ({ open: 3, waiting_total: 2, waiting_24h: 1, waiting: [{ business: 'Bisi Provisions', hours: 30, minutes: 1800, priority: 'high' }] }),
  payouts: async () => ({ review_count: 2, review_kobo: 1500000, approved_count: 1, approved_kobo: 500000 }),
}
const tap = (data: string) => ({ callback_query: { id: 'cb1', data, message: { chat: { id: 1, type: 'private' } } } })
const say = (text: string, type = 'private', reply?: string) => ({ message: { text, chat: { id: 1, type }, ...(reply ? { reply_to_message: { text: reply } } : {}) } })

describe('role menus', () => {
  const labels = (role: Parameters<typeof menuButtons>[0], bot: Parameters<typeof menuButtons>[1]) => menuButtons(role, bot).flat().map((b) => b.data)
  it('gives the super admin everything on the ops bot', () => {
    expect(labels('super', 'ops')).toEqual(ACTIONS.filter((a) => a.bots.includes('ops')).map((a) => `a:${a.id}`))
  })
  it('shows finance only money screens, and support only the support screens', () => {
    expect(labels('finance', 'ops')).toEqual(['a:payments', 'a:payouts', 'a:trials'])
    expect(labels('support', 'support')).toEqual(['a:services', 'a:support', 'a:customers', 'a:find'])
  })
  it('refuses a screen the role does not have', () => {
    expect(canUse('finance', 'ops', 'errors')).toBe(false)
    expect(canUse('support', 'ops', 'payments')).toBe(false)
    expect(canUse('support', 'support', 'payments')).toBe(false)
  })
})

describe('handleUpdate', () => {
  const ctx = (role: Parameters<typeof canUse>[0] = 'super', bot: Parameters<typeof canUse>[1] = 'ops') => ({ deps, role, bot })
  it('shows buttons on /start, with the permanent Menu button', async () => {
    const out = await handleUpdate(say('/start'), ctx())
    expect(out?.replies[0].buttons?.length).toBeGreaterThan(3)
    expect(out?.replies[1].keyboard).toEqual([[MENU_LABEL]])
  })
  it('answers a tapped button with the report and navigation buttons', async () => {
    const out = await handleUpdate(tap('a:services'), ctx())
    expect(out?.replies[0].text).toContain('Vercel')
    expect(out?.replies[0].text).toContain('🔴')
    expect(out?.replies[0].buttons?.[0].map((b) => b.data)).toEqual(['a:menu', 'a:services'])
  })
  it('refuses a tap the role may not use, and says why in a short note', async () => {
    const out = await handleUpdate(tap('a:errors'), ctx('finance'))
    expect(out?.replies).toEqual([])
    expect(out?.toast).toContain('not available')
  })
  it('handles old or forged button data without crashing', async () => {
    expect((await handleUpdate(tap('zzz'), ctx()))?.toast).toContain('/menu')
    expect((await handleUpdate(tap('a:drop_table'), ctx()))?.toast).toContain('/menu')
    expect((await handleUpdate(tap('a:dropall'), ctx()))?.toast).toContain('not available')
  })
  it('asks for a business name, then looks it up from the reply', async () => {
    const ask = await handleUpdate(tap('a:find'), ctx())
    expect(ask?.replies[0]).toMatchObject({ text: PROMPT_FIND, forceReply: 'Business name' })
    const found = await handleUpdate(say('mama', 'private', PROMPT_FIND), ctx())
    expect(found?.replies[0].text).toContain('Mama Put Stores')
    const none = await handleUpdate(say('ghost', 'private', PROMPT_FIND), ctx())
    expect(none?.replies[0].text).toContain('No business found')
  })
  it('keeps slash commands working and enforces roles on them too', async () => {
    expect((await handleUpdate(say('/payments'), ctx()))?.replies[0].text).toContain('Payments')
    expect((await handleUpdate(say('/payments'), ctx('support')))?.replies[0].text).toContain('not available')
    expect((await handleUpdate(say('/business'), ctx()))?.replies[0].forceReply).toBeTruthy()
  })
  it('shows the support queue and the payout queue', async () => {
    expect((await handleUpdate(tap('a:support'), ctx('support', 'support')))?.replies[0].text).toContain('Bisi Provisions')
    expect((await handleUpdate(tap('a:payouts'), ctx()))?.replies[0].text).toContain('₦15,000')
  })
  it('offers the menu to any private message, but stays silent in groups', async () => {
    expect((await handleUpdate(say('hello'), ctx()))?.replies[0].buttons).toBeTruthy()
    expect(await handleUpdate(say('hello', 'supergroup'), ctx())).toBeNull()
  })
  it('never shows technical detail when a report fails', async () => {
    const broken = { ...ctx(), deps: { ...deps, services: async () => { throw new Error('boom: secret table') } } }
    const out = await handleUpdate(tap('a:services'), broken)
    expect(out?.replies[0].text).toBe('Could not get that right now. Please try again in a moment.')
  })
})
