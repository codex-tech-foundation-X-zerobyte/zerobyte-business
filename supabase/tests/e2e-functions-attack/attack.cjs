const { Client } = require('/tmp/e2e/node_modules/pg'); const { sign } = require('/tmp/e2e/mk.cjs')
const VARIANT = process.argv[2] || 'fixed'
const GW = 'http://127.0.0.1:54321'
const PORTS = { 'deactivate-worker': 8811, 'resolve-worker-login': 8812, 'provision-promoter-access': 8813, 'provision-worker': 8814, 'reset-worker-password': 8815, 'manage-platform-user': 8816, 'generate-user-recovery-link': 8817, 'list-platform-users': 8818, 'get-platform-records': 8819, 'list-platform-audit': 8820 }
const U = { A: 'a0000000-0000-4000-8000-00000000000a', B: 'b0000000-0000-4000-8000-00000000000b', W: 'd0000000-0000-4000-8000-00000000000d', SA: 'e0000000-0000-4000-8000-0000000000e1', SUP: 'e0000000-0000-4000-8000-0000000000e2', PU: 'f0000000-0000-4000-8000-0000000000f1', STR: 'c0000000-0000-4000-8000-00000000000c' }
const tok = (id) => sign({ role: 'authenticated', sub: id, aud: 'authenticated', aal: 'aal2' })
let pass = 0, fail = 0; const failures = []
const check = (name, ok, detail = '', expectDiffOnOriginal = false) => {
  const tag = ok ? 'PASS' : (expectDiffOnOriginal && VARIANT === 'orig' ? 'VULN' : 'FAIL')
  if (ok) pass++; else if (tag === 'FAIL') { fail++; failures.push(name) }
  console.log(`${tag}  ${name}${ok ? '' : '  <-- ' + String(detail).slice(0, 160)}`)
}
const call = async (fn, token, body, headers = {}, method = 'POST') => {
  const r = await fetch(`http://127.0.0.1:${PORTS[fn]}/`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) })
  const text = await r.text(); let json; try { json = JSON.parse(text) } catch { json = text }
  return { status: r.status, json, text }
}
const calls = async () => (await (await fetch(GW + '/__calls')).json())
const reset = () => fetch(GW + '/__reset')
const main = async () => {
  const db = new Client({ host: '/tmp/pg', port: 5433, user: 'postgres', database: 'zbe' }); await db.connect()
  const q = (s, p) => db.query(s, p)
  // ---------- fixtures ----------
  const mk = (id, email) => q('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now()) on conflict do nothing', [id, email])
  await mk(U.A, 'ownerA@biz.test'); await mk(U.B, 'ownerB@biz.test'); await mk(U.W, 'workera@biz.test'); await mk(U.SA, 'superadmin@biz.test')
  await mk(U.SUP, 'support@biz.test'); await mk(U.PU, 'real-account@biz.test'); await mk(U.STR, 'stranger@biz.test')
  for (const [uid, name, dev] of [[U.A, 'Alpha Traders', 'devA-0000000001'], [U.B, 'Bravo Stores', 'devB-0000000002']]) {
    await q(`select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','authenticated',false)`, [uid])
    await q(`select public.create_workspace($1,'',$2)`, [name, dev])
  }
  await q(`select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claim.role','',false)`)
  await q(`update subscriptions set plan_id=(select id from plans where code='pro'), status='active', provider='paystack', trial_end=null, current_period_start=now(), current_period_end=now()+interval '30 days'`)
  const orgA = (await q(`select id,slug from organizations where name='Alpha Traders'`)).rows[0]
  await q(`select set_config('request.jwt.claim.role','service_role',false)`)
  await q(`insert into organization_members(organization_id,user_id,role) values ($1,$2,'member')`, [orgA.id, U.W])
  const wProfile = (await q(`insert into employee_profiles(organization_id,user_id,employee_id,full_name,email,employment_status) values ($1,$2,'EMP1','Worker One','workera@biz.test','active') returning id`, [orgA.id, U.W])).rows[0].id
  // a "poisoned" profile inside Alpha that points at Bravo's OWNER account (as if a bug or bad import ever allowed it)
  const poisoned = (await q(`insert into employee_profiles(organization_id,user_id,employee_id,full_name,email,employment_status) values ($1,$2,'EMPX','Poisoned','poison@biz.test','active') returning id`, [orgA.id, U.B])).rows[0].id
  await q(`select set_config('request.jwt.claim.role','',false)`)
  await q(`insert into platform_admin_access(user_id,role,status) values ($1,'SUPER_ADMIN','active'),($2,'SUPPORT_ADMIN','active')`, [U.SA, U.SUP])
  const pr1 = (await q(`insert into promoters(user_id,full_name,email,referral_code,status) values ($1,'Promo One','promo-form-email@biz.test','REFP1','active') returning id`, [U.PU])).rows[0].id
  const pr2 = (await q(`insert into promoters(user_id,full_name,email,referral_code,status) values ($1,'Promo Admin','admin-as-promoter@biz.test','REFP2','active') returning id`, [U.SA])).rows[0].id
  await fetch(GW + '/__pw', { method: 'POST', body: JSON.stringify({ email: 'workera@biz.test', password: 'Correct-Horse-9' }) })
  const T = Object.fromEntries(Object.entries(U).map(([k, v]) => [k, tok(v)]))

  console.log(`=== VARIANT: ${VARIANT.toUpperCase()} code`)
  console.log('--- 1. every privileged function refuses anonymous, forged and unauthorised callers')
  const privileged = [['deactivate-worker', 'POST', { organizationId: orgA.id, employeeId: wProfile }], ['provision-promoter-access', 'POST', { promoterId: pr1 }], ['provision-worker', 'POST', { organizationId: orgA.id }], ['reset-worker-password', 'POST', { employeeProfileId: wProfile }], ['manage-platform-user', 'POST', { userId: U.W }], ['generate-user-recovery-link', 'POST', { userId: U.W }], ['list-platform-users', 'GET', {}], ['get-platform-records', 'GET', {}], ['list-platform-audit', 'GET', {}]]
  for (const [fn, method, body] of privileged) {
    const none = await call(fn, null, body, {}, method); const junk = await call(fn, 'not.a.jwt', body, {}, method)
    const forged = await call(fn, T.A.slice(0, -4) + 'AAAA', body, {}, method)
    check(`${fn}: no token / garbage / forged signature -> 401`, [none.status, junk.status, forged.status].every((s) => s === 401), `${none.status}/${junk.status}/${forged.status}`)
  }
  for (const [fn, method, body] of privileged.filter(([f]) => ['manage-platform-user', 'generate-user-recovery-link', 'list-platform-users', 'get-platform-records', 'list-platform-audit', 'provision-promoter-access'].includes(f))) {
    for (const who of ['A', 'W', 'STR']) { const r = await call(fn, T[who], body, {}, method); check(`${fn}: ${who === 'A' ? 'a business owner' : who === 'W' ? 'a worker' : 'a stranger'} is refused (403)`, r.status === 403, `${r.status} ${r.text.slice(0, 80)}`) }
  }

  console.log('--- 2. deactivate-worker (F-3): can an owner suspend an account that is not their worker?')
  await reset()
  let r = await call('deactivate-worker', T.B, { organizationId: orgA.id, employeeId: wProfile })
  check("Bravo's owner cannot deactivate Alpha's worker", r.status === 403, `${r.status}`)
  r = await call('deactivate-worker', T.W, { organizationId: orgA.id, employeeId: wProfile })
  check('a worker cannot deactivate anyone', r.status === 403, `${r.status}`)
  r = await call('deactivate-worker', T.A, { organizationId: orgA.id, employeeId: poisoned })
  const banCalls1 = (await calls()).filter((c) => c.type === 'updateUser' && c.id === U.B)
  check("Alpha's owner is refused when a profile points at ANOTHER business's owner account", r.status === 409 && banCalls1.length === 0, `status ${r.status}, ban calls on Bravo's owner: ${banCalls1.length}`, true)
  if (VARIANT === 'orig') console.log(`      (original code: status ${r.status}; Bravo's owner account banned = ${banCalls1.length > 0})`)
  await reset()
  r = await call('deactivate-worker', T.A, { organizationId: orgA.id, employeeId: wProfile })
  const banCalls2 = (await calls()).filter((c) => c.type === 'updateUser' && c.id === U.W && c.ban && c.ban !== 'none')
  check('the owner can still deactivate their OWN worker (ban issued, 200)', r.status === 200 && banCalls2.length === 1, `${r.status} ${r.text.slice(0, 80)} bans=${banCalls2.length}`)
  r = await call('resolve-worker-login', null, { identifier: `${orgA.slug}:EMP1`, password: 'Correct-Horse-9' }, { 'cf-connecting-ip': '198.51.100.1' })
  check('a deactivated worker can no longer sign in', r.status === 401, `${r.status}`)
  r = await call('deactivate-worker', T.A, { organizationId: orgA.id, employeeId: wProfile, action: 'unban' })
  check('the owner can restore their worker (200)', r.status === 200, `${r.status} ${r.text.slice(0, 80)}`)

  console.log('--- 3. resolve-worker-login (F-5): brute force, enumeration, write amplification')
  r = await call('resolve-worker-login', null, { identifier: `${orgA.slug}:EMP1`, password: 'Correct-Horse-9' }, { 'cf-connecting-ip': '198.51.100.2' })
  check('correct credentials sign in (200)', r.status === 200, `${r.status} ${r.text.slice(0, 100)}`)
  const wrong = await call('resolve-worker-login', null, { identifier: `${orgA.slug}:EMP1`, password: 'nope-nope' }, { 'cf-connecting-ip': '198.51.100.3' })
  const unknown = await call('resolve-worker-login', null, { identifier: `${orgA.slug}:NOSUCH`, password: 'nope-nope' }, { 'cf-connecting-ip': '198.51.100.4' })
  const noSlug = await call('resolve-worker-login', null, { identifier: `no-such-business:EMP1`, password: 'x' }, { 'cf-connecting-ip': '198.51.100.5' })
  check('wrong password / unknown worker / unknown business look identical (no account enumeration)', wrong.status === 401 && unknown.status === 401 && noSlug.status === 401 && wrong.text === unknown.text && unknown.text === noSlug.text, `${wrong.status}/${unknown.status}/${noSlug.status}`)
  let lockedAt = null
  for (let i = 1; i <= 12; i++) { const x = await call('resolve-worker-login', null, { identifier: `${orgA.slug}:EMP1`, password: 'guess' + i }, { 'cf-connecting-ip': `203.0.113.${100 + i}` }); if (x.status === 429 && !lockedAt) lockedAt = i }
  check('guessing one worker password from many addresses locks at attempt 9 or earlier', lockedAt !== null && lockedAt <= 9, `locked at ${lockedAt}`)
  r = await call('resolve-worker-login', null, { identifier: `${orgA.slug}:EMP1`, password: 'Correct-Horse-9' }, { 'cf-connecting-ip': '198.51.100.9' })
  check('...and even the CORRECT password is refused while locked (documented lock-out trade-off)', r.status === 429, `${r.status}`)
  await q(`delete from auth_throttle`)
  const before = Number((await q('select count(*) from auth_throttle')).rows[0].count)
  let blocked = 0
  for (let i = 0; i < 120; i++) { const x = await call('resolve-worker-login', null, { identifier: `${orgA.slug}:RAND${i}-${Math.random().toString(36).slice(2)}`, password: 'x' }, { 'cf-connecting-ip': '192.0.2.77' }); if (x.status === 429) blocked++ }
  const grown = Number((await q('select count(*) from auth_throttle')).rows[0].count) - before
  check(`one address sending 120 requests is blocked after ~40 (blocked ${blocked}/120)`, blocked >= 70, `blocked ${blocked}`)
  check(`...and the throttle table grew by at most ~85 rows, not 240 (grew ${grown})`, grown <= 90, `grew by ${grown} rows`, true)
  if (VARIANT === 'orig') console.log(`      (original code: throttle table grew by ${grown} rows for 120 requests from ONE blocked address)`)

  console.log('--- 4. provision-promoter-access (F-4): the setup link must go to the bound account')
  await reset()
  r = await call('provision-promoter-access', T.SA, { promoterId: pr1 })
  const links1 = (await calls()).filter((c) => c.type === 'generateLink')
  check("link is made for the BOUND account's real email, not the form email", r.status === 200 && links1.length === 1 && links1[0].email === 'real-account@biz.test', `status ${r.status} link for ${links1[0]?.email}`, true)
  if (VARIANT === 'orig') console.log(`      (original code issued the recovery link for: ${links1[0]?.email})`)
  await reset()
  r = await call('provision-promoter-access', T.SA, { promoterId: pr2 })
  check('a promoter bound to a platform ADMIN account gets no link (403)', r.status === 403 && (await calls()).filter((c) => c.type === 'generateLink').length === 0, `${r.status}`)

  console.log('--- 5. worker password reset and provisioning stay inside the owner\'s own business')
  await reset()
  r = await call('reset-worker-password', T.B, { employeeProfileId: wProfile }); check("Bravo's owner cannot reset Alpha's worker", [403, 404].includes(r.status), `${r.status}`)
  r = await call('reset-worker-password', T.W, { employeeProfileId: wProfile }); check('a worker cannot reset passwords', [403, 404].includes(r.status), `${r.status}`)
  r = await call('reset-worker-password', T.A, { employeeProfileId: poisoned }); check("Alpha's owner cannot reset the password of another business's owner via a poisoned profile", r.status >= 400 && (await calls()).filter((c) => c.type === 'updateUser' && c.id === U.B).length === 0, `${r.status} ${r.text.slice(0, 80)}`)
  r = await call('provision-worker', T.B, { organizationId: orgA.id, employeeId: 'EVIL', fullName: 'Evil', email: 'evil@biz.test', password: 'Passw0rd!Passw0rd!' }); check("Bravo's owner cannot create a worker inside Alpha", r.status === 403, `${r.status} ${r.text.slice(0, 80)}`)
  r = await call('provision-worker', T.W, { organizationId: orgA.id, employeeId: 'EVIL2', fullName: 'Evil', email: 'evil2@biz.test', password: 'Passw0rd!Passw0rd!' }); check('a worker cannot create workers', r.status === 403, `${r.status}`)
  const evil = (await q(`select count(*) from auth.users where email like 'evil%@biz.test'`)).rows[0].count
  check('no rogue accounts were created', Number(evil) === 0, `${evil} accounts`)

  console.log('--- 6. admin functions: allowed path works, dangerous targets refused')
  await reset()
  r = await call('list-platform-users', T.SA, {}, {}, 'GET'); check('super admin can list users (200)', r.status === 200, `${r.status} ${r.text.slice(0, 80)}`)
  check('the user list never contains passwords or tokens', !/password|encrypted|refresh_token|hashed/i.test(r.text), 'sensitive-looking field present')
  r = await call('get-platform-records', T.SA, {}, {}, 'GET'); check('records endpoint with no resource is a clean 4xx, not a crash', r.status >= 400 && r.status < 500, `${r.status}`)
  for (const bad of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) { const x = await fetch(`http://127.0.0.1:${PORTS['get-platform-records']}/?resource=${bad}`, { headers: { authorization: `Bearer ${T.SA}` } }); check(`records resource="${bad}" -> 4xx (no prototype lookup, no 500)`, x.status >= 400 && x.status < 500, `${x.status}`) }
  r = await call('manage-platform-user', T.SUP, { userId: U.SA, action: 'ban' }); check('a support admin cannot ban the super admin', r.status >= 400 && !(await calls()).some((c) => c.type === 'updateUser' && c.id === U.SA), `${r.status} ${r.text.slice(0, 80)}`)
  r = await call('generate-user-recovery-link', T.SUP, { userId: U.SA }); check('a support admin cannot make a recovery link for the super admin', r.status >= 400 && !(await calls()).some((c) => c.type === 'generateLink' && c.email === 'superadmin@biz.test'), `${r.status} ${r.text.slice(0, 80)}`)
  r = await call('generate-user-recovery-link', T.A, { userId: U.B }); check("a business owner cannot make a recovery link for another owner", r.status === 403, `${r.status}`)
  r = await call('manage-platform-user', T.SA, { userId: U.PU, action: 'ban' }); check('super admin can ban an ordinary account (200)', r.status === 200 && (await calls()).some((c) => c.type === 'updateUser' && c.id === U.PU), `${r.status} ${r.text.slice(0, 80)}`)
  r = await call('list-platform-audit', T.SA, {}, {}, 'GET'); check('audit endpoint responds without leaking internals (no stack / raw SQL)', r.status < 600 && !/at .*\(.*:\d+:\d+\)|SELECT |relation "/.test(r.text), `${r.status} ${r.text.slice(0, 100)}`)
  console.log(`\nSUMMARY (${VARIANT}): ${pass} passed, ${fail} failed${failures.length ? '\nFAILED: ' + failures.join(' | ') : ''}`)
  await db.end()
}
main().catch((e) => { console.error('HARNESS ERROR', e); process.exit(2) })
