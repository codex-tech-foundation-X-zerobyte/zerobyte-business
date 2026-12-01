// Reads the public status pages of the services Zerøbyte depends on, and decides when something is worth a message.
// Pure functions: no Deno, no network (the caller passes in `fetch`), so everything here is covered by tests.

export type Level = 'ok' | 'degraded' | 'down' | 'unknown'
export type Check = { id: string; name: string; level: Level; detail: string; link?: string }
export type WatchState = { level: Level; since: number; bad: number; announced: 'none' | 'degraded' | 'down' }

export type StatusSource = { id: string; name: string; url: string; page: string }

// Atlassian Statuspage pages all answer at /api/v2/status.json. If one of these addresses changes, edit it here.
export const STATUS_SOURCES: StatusSource[] = [
  { id: 'supabase', name: 'Supabase', url: 'https://status.supabase.com/api/v2/status.json', page: 'https://status.supabase.com' },
  { id: 'github', name: 'GitHub', url: 'https://www.githubstatus.com/api/v2/status.json', page: 'https://www.githubstatus.com' },
  { id: 'cloudflare', name: 'Cloudflare', url: 'https://www.cloudflarestatus.com/api/v2/status.json', page: 'https://www.cloudflarestatus.com' },
  { id: 'vercel', name: 'Vercel', url: 'https://www.vercel-status.com/api/v2/status.json', page: 'https://www.vercel-status.com' },
]

/** A service has to look bad for this long (or fail this many checks in a row) before anyone is messaged. */
export const DEGRADED_MIN_MS = 15 * 60 * 1000
export const DOWN_MIN_CHECKS = 2

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

/** Understands the two common status-page formats (Atlassian Statuspage and Instatus). Anything else is "unknown". */
export function parseStatusPage(json: unknown): { level: Level; detail: string } {
  const root = obj(json)
  const status = obj(root.status)
  if (typeof status.indicator === 'string') {
    const description = typeof status.description === 'string' ? status.description : status.indicator
    switch (status.indicator) {
      case 'none':
        return { level: 'ok', detail: description }
      case 'minor':
      case 'maintenance':
        return { level: 'degraded', detail: description }
      case 'major':
      case 'critical':
        return { level: 'down', detail: description }
    }
    return { level: 'unknown', detail: description }
  }
  const page = obj(root.page)
  if (typeof page.status === 'string') {
    switch (page.status.toUpperCase()) {
      case 'UP':
        return { level: 'ok', detail: 'All systems operational' }
      case 'HASISSUES':
        return { level: 'degraded', detail: 'Some systems have issues' }
      case 'UNDERMAINTENANCE':
        return { level: 'degraded', detail: 'Under maintenance' }
    }
  }
  return { level: 'unknown', detail: 'Status page not understood' }
}

type FetchLike = (input: string, init?: { signal?: AbortSignal; headers?: Record<string, string>; method?: string }) => Promise<{
  ok: boolean
  status: number
  json: () => Promise<unknown>
}>

export async function checkStatusSource(source: StatusSource, fetchFn: FetchLike, timeoutMs = 8000): Promise<Check> {
  try {
    const res = await fetchFn(source.url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } })
    if (!res.ok) return { id: source.id, name: source.name, level: 'unknown', detail: `Status page answered ${res.status}`, link: source.page }
    const parsed = parseStatusPage(await res.json())
    return { id: source.id, name: source.name, ...parsed, link: source.page }
  } catch {
    return { id: source.id, name: source.name, level: 'unknown', detail: 'Could not read the status page', link: source.page }
  }
}

/** Our own site, database or sign-in: a plain "does it answer?" probe. Only a real failure counts as down. */
export async function probe(
  id: string,
  name: string,
  url: string,
  fetchFn: FetchLike,
  options: { headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<Check> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 10000), headers: options.headers })
    if (res.status >= 400) return { id, name, level: 'down', detail: `Answered with an error (HTTP ${res.status})` }
    return { id, name, level: 'ok', detail: 'Responding' }
  } catch {
    return { id, name, level: 'down', detail: 'Did not answer in time' }
  }
}

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60000))
const lasted = (ms: number) => (ms >= 90 * 60000 ? `${(ms / 3600000).toFixed(1)} hours` : `${minutes(ms)} min`)

/**
 * Compares one fresh check with what we remembered and says whether to message anyone. Nobody is messaged on the first
 * bad reading (one slow answer is not an outage) and a service is never announced twice for the same trouble.
 */
export function decide(previous: WatchState | undefined, check: Check, now: number): { next: WatchState; message?: string } {
  const prev: WatchState = previous ?? { level: 'ok', since: now, bad: 0, announced: 'none' }
  if (check.level === 'unknown') return { next: prev } // could not tell: change nothing
  const where = check.link ? `\n${check.link}` : ''

  if (check.level === 'ok') {
    const next: WatchState = { level: 'ok', since: now, bad: 0, announced: 'none' }
    if (prev.announced === 'none') return { next }
    return { next, message: `✅ ${check.name} is back to normal (trouble lasted ${lasted(now - prev.since)}).${where}` }
  }

  const badSince = prev.level === 'ok' || prev.bad === 0 ? now : prev.since
  const bad = prev.bad + 1
  const next: WatchState = { level: check.level, since: badSince, bad, announced: prev.announced }

  if (check.level === 'down' && bad >= DOWN_MIN_CHECKS && prev.announced !== 'down') {
    next.announced = 'down'
    return { next, message: `🔴 ${check.name} is DOWN: ${check.detail}${where}` }
  }
  if (check.level === 'degraded' && prev.announced === 'none' && now - badSince >= DEGRADED_MIN_MS) {
    next.announced = 'degraded'
    return { next, message: `🟠 ${check.name} has been having problems for ${lasted(now - badSince)}: ${check.detail}${where}` }
  }
  return { next }
}
