import { describe, expect, it } from 'vitest'
import { type Check, checkStatusSource, decide, DEGRADED_MIN_MS, parseStatusPage, probe, STATUS_SOURCES, type WatchState } from './statusPages'

describe('parseStatusPage', () => {
  it('reads Atlassian Statuspage answers', () => {
    expect(parseStatusPage({ status: { indicator: 'none', description: 'All Systems Operational' } }).level).toBe('ok')
    expect(parseStatusPage({ status: { indicator: 'minor', description: 'Minor Service Outage' } }).level).toBe('degraded')
    expect(parseStatusPage({ status: { indicator: 'major', description: 'Partial System Outage' } }).level).toBe('down')
    expect(parseStatusPage({ status: { indicator: 'critical', description: 'Major Outage' } }).level).toBe('down')
  })
  it('reads Instatus answers', () => {
    expect(parseStatusPage({ page: { status: 'UP' } }).level).toBe('ok')
    expect(parseStatusPage({ page: { status: 'HASISSUES' } }).level).toBe('degraded')
  })
  it('says unknown instead of guessing', () => {
    expect(parseStatusPage({ hello: 'world' }).level).toBe('unknown')
    expect(parseStatusPage(null).level).toBe('unknown')
    expect(parseStatusPage({ status: { indicator: 'weird' } }).level).toBe('unknown')
  })
})

describe('checkStatusSource and probe', () => {
  const source = STATUS_SOURCES[1]
  it('treats an unreadable status page as unknown, never as an outage', async () => {
    const broken = await checkStatusSource(source, async () => {
      throw new Error('network')
    })
    expect(broken.level).toBe('unknown')
    const notOk = await checkStatusSource(source, async () => ({ ok: false, status: 503, json: async () => ({}) }))
    expect(notOk.level).toBe('unknown')
  })
  it('reads a healthy status page', async () => {
    const check = await checkStatusSource(source, async () => ({ ok: true, status: 200, json: async () => ({ status: { indicator: 'none', description: 'ok' } }) }))
    expect(check).toMatchObject({ id: 'github', level: 'ok' })
  })
  it('marks our own site down on a server error or a timeout, up otherwise', async () => {
    expect((await probe('s', 'Site', 'https://x.test', async () => ({ ok: false, status: 502, json: async () => ({}) }))).level).toBe('down')
    expect((await probe('s', 'Site', 'https://x.test', async () => { throw new Error('timeout') })).level).toBe('down')
    expect((await probe('s', 'Site', 'https://x.test', async () => ({ ok: true, status: 200, json: async () => ({}) }))).level).toBe('ok')
  })
})

const T0 = 1_700_000_000_000
const check = (level: Check['level']): Check => ({ id: 'github', name: 'GitHub', level, detail: 'Something', link: 'https://www.githubstatus.com' })

describe('decide', () => {
  it('stays quiet while everything is fine', () => {
    expect(decide(undefined, check('ok'), T0).message).toBeUndefined()
  })
  it('does not message on the first bad reading, only on the second in a row', () => {
    const first = decide(undefined, check('down'), T0)
    expect(first.message).toBeUndefined()
    const second = decide(first.next, check('down'), T0 + 120_000)
    expect(second.message).toContain('GitHub is DOWN')
    expect(second.next.announced).toBe('down')
  })
  it('never announces the same outage twice', () => {
    let state: WatchState | undefined
    const messages: string[] = []
    for (let i = 0; i < 6; i++) {
      const result = decide(state, check('down'), T0 + i * 120_000)
      state = result.next
      if (result.message) messages.push(result.message)
    }
    expect(messages).toHaveLength(1)
  })
  it('says when the service is back, and how long it lasted', () => {
    const a = decide(undefined, check('down'), T0)
    const b = decide(a.next, check('down'), T0 + 120_000)
    const back = decide(b.next, check('ok'), T0 + 14 * 60_000)
    expect(back.message).toContain('back to normal')
    expect(back.message).toContain('min')
    expect(back.next.announced).toBe('none')
  })
  it('does not announce a recovery that was never announced as trouble', () => {
    const a = decide(undefined, check('down'), T0)
    expect(decide(a.next, check('ok'), T0 + 60_000).message).toBeUndefined()
  })
  it('only mentions a slowdown once it has lasted a while', () => {
    const a = decide(undefined, check('degraded'), T0)
    expect(decide(a.next, check('degraded'), T0 + 5 * 60_000).message).toBeUndefined()
    const late = decide(a.next, check('degraded'), T0 + DEGRADED_MIN_MS + 1000)
    expect(late.message).toContain('having problems')
  })
  it('ignores "could not tell" readings completely', () => {
    const a = decide(undefined, check('down'), T0)
    const b = decide(a.next, check('unknown'), T0 + 60_000)
    expect(b.next).toEqual(a.next)
    expect(b.message).toBeUndefined()
  })
})
