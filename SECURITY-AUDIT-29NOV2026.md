# Security audit, attack and fix report, 29 Nov 2026

Project: `zerobyte-business` v15 (React/Vite front end, Supabase Postgres + 21 Edge Functions, Paystack payments).
Follows the 9 Nov 2026 audit. Its "held up" claims were treated as things to break, not trust.

## Security rating

| | Before | After |
|---|---|---|
| **Overall** | **7.5 / 10** | **8.5 / 10** |
| Tenant isolation / row-level security | 9.5 | 9.5 |
| Payments (Paystack) | 9 | 9 |
| Privilege escalation (workers, owners, admin roles) | 9 | 9 |
| Availability / abuse resistance (anonymous callers) | 5 | 8 |
| Defence in depth (function grants, guards) | 6.5 | 8.5 |
| Front end | 9 | 9 |
| Dependencies / CI / secrets | 9.5 | 9.5 |

The rating is for the code in this zip. It is **not** a statement about your live Supabase project, whose dashboard
settings and secrets I could not see (see "What I could not verify").

## How the attack was done
1. All 100+ migrations were loaded into a real PostgreSQL 16 database with the Supabase roles stubbed
   (`anon`, `authenticated`, `service_role`, `auth.uid()`), using Supabase's own default privileges.
2. **Fuzzer:** every function in `public` was called with dummy arguments as `anon` and as a signed-in stranger.
3. **Cross-tenant attack:** as Owner A, read / update / delete / insert against Business B in every one of the
   37 tenant tables (148 probes), then every RPC aimed at Business B's real ids as owner, worker and stranger.
4. **Escalation suite (about 45 attacks):** worker making themselves owner, owner activating a paid plan or forging a
   payment, editing plan prices or limits, forging audit rows, support admin granting themselves SUPER_ADMIN,
   broadcasting to all users, reading revenue, and so on.
5. **Flood attack:** 1,000 anonymous telemetry calls with invented visitor ids, measuring rows stored and bytes per row.
6. All 21 Edge Functions were read line by line; front end searched for injection sinks, token handling, the service
   worker and redirects; dependencies audited; CI workflows and secrets scanned.
7. Every fix was re-attacked, the project's SQL regression suites were re-run, and a new test was proved to **fail on
   the old schema** and pass on the new one.

## Findings and what was done

| # | Severity | Finding | Proof | Status |
|---|---|---|---|---|
| F-1 | **Medium-High** | **Anonymous disk-fill.** `track_visit` and `record_client_error` need no login and were capped only globally at 600 and 200 rows a minute. Visits were kept 180 days. That is about 290 MB/day plus 190 MB/day, enough to fill a small database and force the whole product read-only. The global cap also let an attacker crowd out real error reports. | **Proven live:** 1,000 anonymous calls stored 600 + 200 rows (341 and 655 bytes per row). After the fix: 60 + 6. | **Fixed** |
| F-2 | Low-Medium | Guards written `current_setting('request.jwt.claim.role', true) <> 'service_role'` evaluate to NULL, so they do not fire, when only the newer `request.jwt.claims` JSON is set. Found in the employee-identity trigger, the worker-status trigger and `link_provisioned_worker`. | **Confirmed against real PostgREST 12.2.3:** it leaves `request.jwt.claim.role` unset and only sets the `request.jwt.claims` JSON, so these guards never fired for API callers. Not exploitable today because direct client writes to those tables are revoked, so it was a back-up control that did not work. | **Fixed** (`jwt_role()` reads both sources) |
| F-3 | Low-Medium | `deactivate-worker` banned or restored `employee.user_id` without checking that the account belongs to the caller's business (`reset-worker-password` already checked). | **Proven live** by running the real function: with a profile that pointed at another business's owner, the original returned 200 and banned that owner's account. Today only a database-level bug or import could create such a profile, but the function trusted it. | **Fixed** (409, nobody banned) |
| F-4 | Low | `provision-promoter-access` made the recovery link for the email typed on the application form, while its administrator check was on the bound account. The two can differ. | Code | **Fixed** (link is made for the bound account's real email, admin check on that account) |
| F-5 | Low-Medium | `resolve-worker-login` wrote 2 database rows for every unauthenticated request even once the caller was already blocked, and its blocked path never cleaned up. | Code | **Fixed** (blocked callers cause no writes; cleanup on the blocked path). Trade-off below. |
| F-6 | Low | `subscription_state`, `branch_org_id` and `branch_belongs_to_org` answered for **any** business id to **any** caller (including `anon` for the last two): a competitor could learn another business's plan state if they knew its UUID. | **Proven live** | **Fixed** (answered only to members, platform admins and trusted server code) |
| F-7 | Low | 26 functions in `public` were callable by `anon` (Postgres grants EXECUTE to PUBLIC by default), including admin ones such as `record_platform_monitoring_measurements`, `cleanup_platform_monitoring_measurements`, `get_platform_monitoring` and `get_my_admin_profile`. Each refused internally, but a missed check in a future function would have been public. | **Proven live** (fuzzer) | **Fixed** (anon-callable functions fell from 26 to 12, all either intentionally public or harmless policy helpers; new functions default to closed) |
| F-8 | Info | `list-platform-audit` had no timeout on its GitHub call; several admin functions returned raw database error text; `get-platform-records` looked up a request value in an object without an own-key check. | **Proven live**: `?resource=constructor` / `toString` / `hasOwnProperty` returned 500 on the original (admin-only) | **Fixed** |
| F-9 | Low | The service worker cached navigation pages including URLs with a one-time `token_hash` (password-recovery links) in browser storage. | Code | **Fixed** (pages whose address carries a token are never cached) |
| F-10 | Info | No cross-origin window / resource isolation headers. | Code | **Added** `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` (`public/_headers` and `vercel.json`, kept in sync) |
| F-11 | Low | Five functions (`provision-promoter-access`, `reset-worker-password`, `manage-platform-user`, `generate-user-recovery-link`, `list-platform-audit`) and `platform-health-ping` answered a request with **no Authorization header** with HTTP **500** "Server configuration is incomplete" instead of 401. Access was still denied, but every anonymous probe looked like a server outage and could trip error alerts. | **Proven live** (500 on the original) | **Fixed** (401) |

### A regression I caused and caught
My first F-6 change gated `subscription_state()` for everyone. Test `97_promoter_payouts.sql` failed: the promoter
commission rule calls it while running as a promoter (not a member of the customer's business), so every referred
customer looked "not active" and commissions would have been held. Fix: trusted internal callers
(`promoter_commission_block_reason`, `enforce_active_subscription`, `get_subscription_access`) now use an ungated
`subscription_state_internal()` that is not callable from the API. Test 97 passes again.

## What held up under attack
- **Tenant isolation:** 148 probes across 37 tables found no read, write, delete or insert across businesses.
- **Every RPC** aimed at another business's real ids returned nothing and changed nothing (apart from F-6).
- **About 45 escalation attempts all failed**, including every one listed above.
- **Paystack:** the price is read on the server, the webhook signature is checked in constant time, the amount and
  currency are re-verified with Paystack, replays are harmless, the checkout address is restricted to `paystack.com`.
- **Row-level security** is on every public table; the two employee views filter by caller; no policy is `true`
  except the public plan catalogue.
- **Front end:** no `innerHTML`, `dangerouslySetInnerHTML`, `eval` or `javascript:` anywhere; the payment redirect is
  host-checked; the service worker never touches Supabase API traffic; no secrets in the repository.
- **Dependencies:** `npm audit` reports 0 vulnerabilities (production and dev). GitHub Actions are pinned by commit hash
  with read-only permissions.

## Live testing of the Edge Functions (added later the same day)
After the first report I installed Deno 2.9.8 and PostgREST 12.2.3 in the sandbox and ran the **real function code over
HTTP** against a real PostgreSQL database with every migration applied. Only Supabase Auth is faked (a small gateway
backed by the real `auth.users` table: JWT checks, create/ban user, password login, recovery links). Nothing real was
touched and no money moved.

1. **Payments:** your own 60-check end-to-end test (`supabase/tests/e2e-payments`) was run on the fixed schema:
   **60 of 60 pass**. (A first run showed 2 failures in the discount section; they were leftover state from an
   aborted earlier run on the same database. A clean database passes 60 of 60, as does the untouched original.)
2. **Attack suite on 10 privileged functions, 59 checks** (`supabase/tests/e2e-functions-attack/`): anonymous, forged
   and expired tokens; business owner, worker and stranger against admin functions; cross-business deactivation,
   password reset and provisioning; a profile that points at another business's owner; brute-force and address
   flooding of worker login; account-enumeration comparison; promoter links; admin targets; hostile `resource` values.
   **Fixed code: 59 of 59 pass. Original code: the same suite finds the problems below.**

| Attack | Original code | Fixed code |
|---|---|---|
| Owner suspends another business's owner account via a profile pointing at it | **Succeeded** (HTTP 200, account banned) | Refused (409), nobody banned |
| 120 requests from one blocked address | throttle table grew **240 rows** | grew **82 rows** |
| Promoter setup link | made for the **form email** | made for the **bound account's email** |
| `get-platform-records?resource=constructor` (and `toString`, `hasOwnProperty`) | **HTTP 500** | clean 4xx |
| Request with no token on 5 functions | **HTTP 500** | 401 |

Everything else behaved identically on both versions, which is a good result for your untouched code: no token,
forged signature, owner, worker and stranger were all refused everywhere; one business could not touch another's
workers; wrong-password, unknown-worker and unknown-business answers were byte-identical (no account enumeration); a
deactivated worker could not sign in; the user list never contained passwords or tokens; a support admin could not ban
or make recovery links for the super admin; and a promoter bound to an admin account got no link.

**A limitation of my own test setup, found and corrected:** my first stub of `auth.uid()` only read the legacy JWT
settings, which real PostgREST no longer sets, so some "refused" results passed for the wrong reason. I rewrote it to
read the JSON claims exactly like real Supabase and re-ran everything; the numbers above are from the corrected run.

## Verification
- New migration `supabase/migrations/20261129090000_security_hardening_29nov.sql` applies cleanly on top of all earlier ones.
- New test `supabase/tests/107_security_hardening_29nov.sql` is self-checking. It **fails on the old schema** (anonymous
  visits stored: 600; anon can execute admin functions) and passes on the new one.
- All existing SQL suites pass on the new schema, except `98_admin_roles.sql`, which **fails identically on the untouched
  original** (it hard-codes "22 admin sections"; the app now has more). Test 80 was updated for the new per-visitor cap
  (60 to 30).
- `npm run lint` clean, 121 of 121 unit tests pass, `npm run build` succeeds, all 21 Edge Functions pass a TypeScript
  syntax check.

## What YOU must do to make the fixes live
1. `npm run supabase:push` (applies the new migration).
2. `npm run supabase:functions:deploy` (redeploys the changed functions: `deactivate-worker`,
   `provision-promoter-access`, `resolve-worker-login`, `list-platform-audit`, `list-platform-users`,
   `get-platform-records`).
3. Redeploy the front end (service worker and headers).
4. Run `supabase/tests/107_security_hardening_29nov.sql` on a **staging** database, never production.

## What I could not verify (be honest with yourself about these)
- **Edge Functions were run, but not against real Supabase.** They ran for real under Deno 2.9.8 against real PostgREST
  12.2.3 and PostgreSQL 16, but Supabase Auth, Turnstile and Paystack were stand-ins. Real GoTrue behaviour (rate limits,
  CAPTCHA, email delivery, token refresh) is untested. After deploying, repeat the payment test in Paystack **test mode**
  once and try one real worker sign-in on staging.
- **F-2** was confirmed on PostgREST 12.2.3; Supabase may run a different version, and the fix is correct on any version.
- **Supabase dashboard settings** (Auth CAPTCHA, confirm-email, minimum password length, leaked-password protection,
  MFA) are outside the code. `resolve-worker-login` only has a CAPTCHA if Auth CAPTCHA is switched on there.
- **Deployed response headers** were not inspected on a real host. CSP `connect-src` still allows `https://*.supabase.co`;
  tighten it to your exact project host once you know it.
- **No real load / DoS test** was run. F-1 is fixed by bounding what an anonymous caller can store; the project can
  still be slowed by raw request volume (use Cloudflare rate limiting in front).

## Accepted risks and trade-offs (not bugs, but know them)
- **Worker lock-out.** `resolve-worker-login` locks a worker's login for 15 minutes after 8 attempts, so someone who
  knows a worker's ID can annoy them. This is the usual price of brute-force protection. Turnstile or Cloudflare rules
  reduce it.
- **Three spellings, three counters.** `slug:EMP1`, `EMP1` and the worker's email are counted separately (8 each per
  15 minutes), though the per-address limit of 40 still applies.
- **Promoter "link existing account"** is a deliberate admin action that issues a recovery link for any non-admin
  account. It is protected by process (confirm identity on WhatsApp first), the Promoters section gate and the audit
  log. Keep that section limited to trusted staff.
- **Telemetry caps** mean that during a genuine mass outage some error reports are dropped. That is intended.
- **pgcrypto and uuid-ossp** are installed in the `public` schema (not the dedicated `extensions` schema). They are
  harmless pure functions; moving them is a larger change I did not make.
- Test `98_admin_roles.sql` is stale (pre-existing) and should be updated to the current section count.

## Files changed
New: `supabase/migrations/20261129090000_security_hardening_29nov.sql`, `supabase/tests/107_security_hardening_29nov.sql`,
this report.
New: `supabase/tests/e2e-functions-attack/` (fake Auth gateway, 59-check attack suite, launcher, README).
Edited: `supabase/functions/{deactivate-worker,provision-promoter-access,resolve-worker-login,list-platform-audit,list-platform-users,get-platform-records,generate-user-recovery-link,manage-platform-user,reset-worker-password,platform-health-ping}/index.ts`,
`public/sw.js`, `public/_headers`, `vercel.json`, `supabase/tests/80_analytics_and_pagination.sql`,
`supabase/tests/README.md`, `CHANGES.md`.
