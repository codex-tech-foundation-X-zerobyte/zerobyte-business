# Edge Function attack suite (59 checks)

Runs 10 privileged Edge Functions (`deactivate-worker`, `resolve-worker-login`, `provision-promoter-access`,
`provision-worker`, `reset-worker-password`, `manage-platform-user`, `generate-user-recovery-link`,
`list-platform-users`, `get-platform-records`, `list-platform-audit`) over real HTTP under Deno against a real
PostgreSQL + PostgREST, with a small fake Supabase Auth (`gateway.cjs`) backed by the real `auth.users` table.
It seeds two businesses, a worker, a deliberately "poisoned" profile, admins and promoters, then attacks.

Needs: `deno` 2.x, `postgrest` 12.x, PostgreSQL 16, Node 20+ with the `pg` package.
`runattack.sh` and `attack.cjs` use the layout I used (Postgres socket `/tmp/pg` port 5433, files under `/tmp/e2e`,
a database template with all migrations named `zb_new`). Adjust those paths to your machine, then
`runattack.sh fixed`. Running it against an older copy of the code shows what the fixes changed (`VULN` lines).
`authfix.sql` makes the stub `auth.uid()` read the JSON claims like real Supabase; real PostgREST 12 does NOT set the
legacy per-claim settings. Test-only: nothing here must ever be deployed.
