// Test-only fake Supabase gateway: Auth (user lookup, admin API, password login, generate_link) backed by the real
// auth.users table, plus a pass-through to the real PostgREST. Records every Auth admin call for assertions.
const http = require('http'), crypto = require('crypto')
const { Client } = require('/tmp/e2e/node_modules/pg')
const { sign } = require('/tmp/e2e/mk.cjs')
const SECRET = 'local-test-secret-local-test-secret-1234'
const PORT = Number(process.env.GW_PORT || 54321)
const db = new Client({ host: '/tmp/pg', port: 5433, user: 'postgres', database: 'zbe' })
const calls = []; const passwords = new Map(); const banned = new Set()
const read = (req) => new Promise((res) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => res(Buffer.concat(c))) })
const verify = (tok) => {
  const [h, p, s] = (tok || '').split('.'); if (!h || !p || !s) return null
  const good = crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')
  if (good.length !== s.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(s))) return null
  const pl = JSON.parse(Buffer.from(p, 'base64url').toString()); return pl.exp && pl.exp * 1000 < Date.now() ? null : pl
}
const userObj = (r) => ({ id: r.id, aud: 'authenticated', role: 'authenticated', email: r.email, phone: r.phone ?? '', email_confirmed_at: r.email_confirmed_at, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() })
const byId = async (id) => (await db.query('select * from auth.users where id::text=$1', [id])).rows[0]
const byEmail = async (e) => (await db.query('select * from auth.users where lower(email)=lower($1)', [e])).rows[0]
const send = (res, s, o, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)) }
db.connect().then(() => http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'); const path = url.pathname
    if (path === '/__calls') return send(res, 200, calls)
    if (path === '/__reset') { calls.length = 0; banned.clear(); return send(res, 200, { ok: true }) }
    if (path === '/__pw') { const b = JSON.parse((await read(req)).toString()); passwords.set(b.email.toLowerCase(), b.password); return send(res, 200, { ok: true }) }
    if (path === '/auth/v1/user') {
      const pl = verify((req.headers.authorization ?? '').replace('Bearer ', '')); if (!pl || !pl.sub) return send(res, 401, { code: 401, msg: 'invalid JWT', message: 'invalid JWT' })
      const u = await byId(pl.sub); return u ? send(res, 200, userObj(u)) : send(res, 404, { code: 404, msg: 'User not found' })
    }
    if (path === '/auth/v1/token') {
      const b = JSON.parse((await read(req)).toString()); const u = await byEmail(b.email ?? '')
      const okPw = u && passwords.get(u.email.toLowerCase()) === b.password
      if (!u || !okPw || banned.has(u.id)) return send(res, 400, { code: 400, error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' })
      return send(res, 200, { access_token: sign({ role: 'authenticated', sub: u.id }), token_type: 'bearer', expires_in: 3600, refresh_token: 'r', user: userObj(u) })
    }
    if (path.startsWith('/auth/v1/admin/')) {
      const pl = verify((req.headers.authorization ?? '').replace('Bearer ', '')); if (!pl || pl.role !== 'service_role') return send(res, 401, { code: 401, msg: 'not admin' })
      const body = ['GET', 'DELETE'].includes(req.method) ? {} : JSON.parse((await read(req)).toString() || '{}')
      if (path === '/auth/v1/admin/users' && req.method === 'POST') {
        calls.push({ type: 'createUser', email: body.email })
        if (await byEmail(body.email)) return send(res, 422, { code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' })
        const id = crypto.randomUUID(); await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())', [id, body.email])
        if (body.password) passwords.set(body.email.toLowerCase(), body.password)
        return send(res, 200, userObj(await byId(id)))
      }
      if (path === '/auth/v1/admin/users' && req.method === 'GET') {
        const rows = (await db.query('select * from auth.users order by created_at nulls last, id limit 200 offset $1', [(Number(url.searchParams.get('page') || 1) - 1) * 200])).rows
        return send(res, 200, { users: rows.map(userObj), aud: 'authenticated' }, { 'x-total-count': String(rows.length) })
      }
      const m = path.match(/^\/auth\/v1\/admin\/users\/([0-9a-f-]{36})$/)
      if (m) {
        const u = await byId(m[1]); if (!u) return send(res, 404, { code: 404, msg: 'User not found' })
        if (req.method === 'GET') return send(res, 200, userObj(u))
        if (req.method === 'PUT') { calls.push({ type: 'updateUser', id: m[1], ban: body.ban_duration ?? null, password: body.password ? 'set' : null }); if (body.ban_duration && body.ban_duration !== 'none') banned.add(m[1]); if (body.ban_duration === 'none') banned.delete(m[1]); return send(res, 200, userObj(u)) }
      }
      if (path === '/auth/v1/admin/generate_link') {
        calls.push({ type: 'generateLink', linkType: body.type, email: body.email })
        const u = await byEmail(body.email ?? ''); if (!u) return send(res, 404, { code: 404, error_code: 'user_not_found', msg: 'User not found' })
        return send(res, 200, { ...userObj(u), action_link: `https://example.test/verify?token=${crypto.randomBytes(8).toString('hex')}&type=${body.type}`, email_otp: '123456', hashed_token: crypto.randomBytes(16).toString('hex'), redirect_to: body.options?.redirectTo ?? '', verification_type: body.type })
      }
      return send(res, 404, { msg: 'unhandled admin route ' + path })
    }
    if (path.startsWith('/rest/v1/')) {
      const body = await read(req); const headers = {}
      for (const k of ['apikey', 'authorization', 'content-type', 'prefer', 'accept', 'accept-profile', 'content-profile', 'range']) if (req.headers[k]) headers[k] = req.headers[k]
      const r = await fetch('http://127.0.0.1:3000' + path.replace('/rest/v1', '') + url.search, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body })
      const out = Buffer.from(await r.arrayBuffer()); const h = {}; r.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'content-length'].includes(k)) h[k] = v })
      res.writeHead(r.status, h); return res.end(out)
    }
    send(res, 404, {})
  } catch (e) { send(res, 500, { msg: String(e) }) }
}).listen(PORT, '127.0.0.1', () => console.log('gateway up', PORT)))
