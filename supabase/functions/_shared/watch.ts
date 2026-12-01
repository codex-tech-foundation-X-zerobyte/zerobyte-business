import { createClient } from 'npm:@supabase/supabase-js@2.118.0'
import { type Check, checkStatusSource, probe, STATUS_SOURCES } from './statusPages.ts'

// Runs every health check once: our own database and sign-in, our website(s), and the public status pages of
// Supabase, GitHub, Cloudflare and Vercel. Used by the scheduled watcher (platform-watch) and the bot's Services button.

// The Vercel address kept as a fallback deployment (see cors.ts). Add more with the WATCH_URLS secret (comma separated).
const FALLBACK_SITES = ['https://zerobyte-business.vercel.app']

export function watchedSites(): string[] {
  const configured = [Deno.env.get('SITE_URL') ?? '', ...(Deno.env.get('WATCH_URLS') ?? '').split(','), ...FALLBACK_SITES]
    .map((value) => value.trim().replace(/\/+$/, ''))
    .filter((value) => /^https:\/\/[^\s/]+$/.test(value))
  return [...new Set(configured)]
}

export async function runAllChecks(): Promise<Check[]> {
  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? serviceKey ?? ''
  const checks: Promise<Check>[] = []

  if (url && serviceKey) {
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
    checks.push(
      (async (): Promise<Check> => {
        try {
          const { error } = await admin.from('plans').select('id').limit(1).abortSignal(AbortSignal.timeout(8000))
          return error
            ? { id: 'project-db', name: 'Your database', level: 'down', detail: 'The database answered with an error' }
            : { id: 'project-db', name: 'Your database', level: 'ok', detail: 'Responding' }
        } catch {
          return { id: 'project-db', name: 'Your database', level: 'down', detail: 'The database did not answer in time' }
        }
      })(),
    )
    checks.push(probe('project-auth', 'Your sign-in service', `${url}/auth/v1/health`, fetch, { headers: { apikey: anonKey } }))
  }
  for (const site of watchedSites()) {
    const host = new URL(site).host
    checks.push(probe(`site:${host}`, `Website ${host}`, site, fetch))
  }
  for (const source of STATUS_SOURCES) checks.push(checkStatusSource(source, fetch))
  return Promise.all(checks)
}
