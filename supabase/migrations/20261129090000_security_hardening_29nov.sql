-- Security hardening, 29 Nov 2026 (see SECURITY-AUDIT-29NOV2026.md).
--
--  F-1  Anonymous telemetry flood: track_visit / record_client_error were callable with no login and only capped
--       globally at 600 / 200 rows a minute (about 480 MB a day), so one script could fill the database disk.
--  F-2  Guards written as  current_setting('request.jwt.claim.role', true) <> 'service_role'  evaluate to NULL (and
--       so do not fire) when only the newer request.jwt.claims JSON is set. They now read both sources.
--  F-6  subscription_state / branch_org_id / branch_belongs_to_org answered for ANY business id to ANY caller.
--  F-7  Every function in public was executable by anon (Postgres grants EXECUTE to PUBLIC by default). Functions that
--       a signed-out visitor does not need are now closed, and new functions default to closed.

-- ---------------------------------------------------------------------------------------------------------------
-- F-2: one reliable way to read the caller's role. NULL means "no request context" (a direct database session such as
-- the SQL editor or a migration), which keeps the old behaviour for those trusted sessions.
create or replace function public.jwt_role()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '')
  )
$$;
revoke all on function public.jwt_role() from public, anon;
grant execute on function public.jwt_role() to authenticated, service_role;

-- Re-create the three guards with the reliable reader (their bodies are otherwise untouched).
do $$
declare
  r record;
  def text;
  patched int := 0;
begin
  for r in
    select p.oid
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('prevent_employee_identity_reassignment', 'prevent_client_worker_status_change', 'link_provisioned_worker')
      and pg_get_functiondef(p.oid) like '%current_setting(''request.jwt.claim.role'', true)%'
  loop
    def := replace(pg_get_functiondef(r.oid), 'current_setting(''request.jwt.claim.role'', true)', 'public.jwt_role()');
    execute def;
    patched := patched + 1;
  end loop;
  raise notice 'jwt_role guard patched in % function(s)', patched;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- F-1: telemetry that cannot be used to fill the disk.
create or replace function public.record_client_error(
  p_kind text,
  p_message text,
  p_route text default null,
  p_version text default null,
  p_device text default null,
  p_fingerprint text default null,
  p_organization_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  fp text := left(coalesce(nullif(trim(p_fingerprint), ''), md5(coalesce(p_message, ''))), 64);
  uid uuid := auth.uid();
begin
  if p_kind is null or p_kind not in ('js', 'promise', 'render', 'sync', 'network') then return; end if;
  if p_message is null or length(trim(p_message)) = 0 then return; end if;
  -- Flood guards. Excess reports are dropped silently. Signed-out callers get a much smaller share than signed-in
  -- ones, so an anonymous script can neither fill the table nor crowd out real reports from customers.
  if uid is null then
    if (select count(*) from public.client_error_events where user_id is null and created_at >= now() - interval '1 minute') >= 6 then return; end if;
    if (select count(*) from public.client_error_events where user_id is null and created_at >= now() - interval '1 day') >= 500 then return; end if;
  end if;
  if (select count(*) from public.client_error_events where created_at >= now() - interval '1 minute') >= 30 then return; end if;
  if (select count(*) from public.client_error_events where created_at >= now() - interval '1 day') >= 3000 then return; end if;
  if (select count(*) from public.client_error_events where fingerprint = fp and created_at >= now() - interval '1 minute') >= 5 then return; end if;
  insert into public.client_error_events (kind, message, route, app_version, device, fingerprint, user_id, organization_id)
  values (p_kind, left(p_message, 300), left(p_route, 120), left(p_version, 24),
          case when p_device in ('mobile', 'desktop') then p_device end, fp, uid,
          case when p_organization_id is not null and exists (
            select 1 from public.organization_members m where m.organization_id = p_organization_id and m.user_id = uid
          ) then p_organization_id end);
  if random() < 0.02 then
    delete from public.client_error_events where created_at < now() - interval '30 days';
  end if;
end;
$$;

create or replace function public.track_visit(
  p_visitor text,
  p_path text,
  p_referrer text default null,
  p_ref text default null,
  p_device text default 'other'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  today date := (now() at time zone 'Africa/Lagos')::date;
  clean_path text;
  hash text;
  host text;
begin
  if p_visitor is null or p_visitor !~ '^[A-Za-z0-9_-]{16,64}$' then return; end if;
  -- only known public routes are recorded; anything else is dropped rather than stored
  clean_path := case
    when p_path in ('/', '/auth', '/promoters', '/guide', '/privacy', '/terms') then p_path
    when p_path like '/promoter-setup%' then '/promoter-setup'
    else null end;
  if clean_path is null then return; end if;
  hash := md5(p_visitor || ':' || today::text);
  -- one visitor, a swarm of invented ids, and the whole internet are each capped (about 3 MB a day at the very most)
  if (select count(*) from public.site_visits where day = today and visitor_hash = hash) >= 30 then return; end if;
  if (select count(*) from public.site_visits where created_at > now() - interval '1 minute') >= 60 then return; end if;
  if (select count(*) from public.site_visits where day = today) >= 10000 then return; end if;
  host := lower(substring(coalesce(p_referrer, '') from '^https?://([^/:?#]+)'));
  insert into public.site_visits (day, visitor_hash, path, referrer_host, ref_code, device)
  values (today, hash, clean_path, left(host, 80), case when p_ref ~ '^[A-Za-z0-9_-]{3,24}$' then p_ref end,
          case when p_device in ('mobile', 'tablet', 'desktop') then p_device else 'other' end);
  -- raw rows older than 90 days are not needed for the dashboards; trim a little on a small share of calls
  if random() < 0.01 then
    delete from public.site_visits where day < today - 90;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- F-6: a business's plan state and branch ownership are only answered to people who belong to it (or run the platform,
-- or are trusted server code). Everyone else gets "locked" / null / false, exactly as for an unknown business.
create or replace function public.can_probe_org(target_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.jwt_role() is null
      or public.jwt_role() = 'service_role'
      or exists (select 1 from public.organization_members m where m.organization_id = target_org and m.user_id = auth.uid())
      or public.is_platform_admin()
$$;
revoke all on function public.can_probe_org(uuid) from public, anon;
grant execute on function public.can_probe_org(uuid) to authenticated, service_role;

-- Trusted server-side code (promoter commission rules, the subscription write guard, the access summary) must see the
-- real state whoever is calling, so it uses this ungated copy. It is not callable from the API at all.
create or replace function public.subscription_state_internal(target_org uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case
      when s.status = 'trialing' and s.current_period_end is not null and s.current_period_end > now() then 'trial'
      when s.status = 'active' and s.current_period_end is not null and s.current_period_end > now() then 'active'
      when s.status = 'active' and s.current_period_end is null and p.code <> 'free' then 'active'
      else 'locked'
    end
    from public.subscriptions s
    left join public.plans p on p.id = s.plan_id
    where s.organization_id = target_org
    limit 1
  ), 'locked');
$$;
revoke all on function public.subscription_state_internal(uuid) from public, anon, authenticated;
grant execute on function public.subscription_state_internal(uuid) to service_role;

do $$
declare r record; n int := 0;
begin
  for r in
    select p.oid from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('promoter_commission_block_reason', 'enforce_active_subscription', 'get_subscription_access')
      and pg_get_functiondef(p.oid) ~ 'subscription_state\('
  loop
    execute regexp_replace(pg_get_functiondef(r.oid), '(public\.)?subscription_state\(', 'public.subscription_state_internal(', 'g');
    n := n + 1;
  end loop;
  raise notice 'internal subscription_state used by % function(s)', n;
end $$;

create or replace function public.subscription_state(target_org uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case
      when s.status = 'trialing' and s.current_period_end is not null and s.current_period_end > now() then 'trial'
      when s.status = 'active' and s.current_period_end is not null and s.current_period_end > now() then 'active'
      when s.status = 'active' and s.current_period_end is null and p.code <> 'free' then 'active'
      else 'locked'
    end
    from public.subscriptions s
    left join public.plans p on p.id = s.plan_id
    where s.organization_id = target_org
      and public.can_probe_org(target_org)
    limit 1
  ), 'locked');
$$;

create or replace function public.branch_org_id(target_branch uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select b.organization_id
  from public.branches b
  where b.id = target_branch
    and public.can_probe_org(b.organization_id);
$$;

create or replace function public.branch_belongs_to_org(target_branch uuid, target_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.branches b
    where b.id = target_branch
      and b.organization_id = target_org
      and public.can_probe_org(target_org)
  );
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- F-7: close everything a signed-out visitor does not need.
-- Kept open for anon: the public plan catalogue, the public promoter terms, and the two write-only telemetry
-- endpoints above. Anything that a table policy, view, default or constraint depends on is left alone, because
-- Postgres checks EXECUTE as the querying role.
do $$
declare
  r record;
  closed int := 0;
  keep text[] := array['get_plan_catalog', 'get_public_promoter_terms', 'track_visit', 'record_client_error'];
begin
  for r in
    select p.oid::regprocedure as sig,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
           has_function_privilege('service_role', p.oid, 'execute') as svc_x
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prokind = 'f'
      and p.prorettype <> 'trigger'::regtype
      and has_function_privilege('anon', p.oid, 'execute')
      and p.proname <> all (keep)
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
      and not exists (select 1 from pg_depend d where d.refobjid = p.oid and d.deptype = 'n')
  loop
    execute format('revoke execute on function %s from public, anon', r.sig);
    if r.auth_x then execute format('grant execute on function %s to authenticated', r.sig); end if;
    if r.svc_x then execute format('grant execute on function %s to service_role', r.sig); end if;
    closed := closed + 1;
  end loop;
  raise notice 'closed % function(s) to anonymous callers', closed;
end $$;

-- New functions start closed to anonymous callers; a migration that needs one public must grant it on purpose.
alter default privileges in schema public revoke execute on functions from public, anon;

notify pgrst, 'reload schema';
