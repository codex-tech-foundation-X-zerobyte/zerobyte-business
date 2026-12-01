-- Self-checking. Run on a freshly migrated database. Prints ALL 29-NOV HARDENING CHECKS PASSED or stops at the first failure.
-- Covers: anonymous telemetry flood caps, closed anonymous function surface, the jwt role reader (JSON-only claims),
-- and the business-state oracles (subscription_state / branch_org_id).
insert into auth.users (id, email, email_confirmed_at) values
  ('a1000000-0000-4000-8000-0000000000a1', 'owner.one@private-biz.test', now()),
  ('b1000000-0000-4000-8000-0000000000b1', 'owner.two@private-biz.test', now()),
  ('c1000000-0000-4000-8000-0000000000c1', 'stranger@private-biz.test', now());
select set_config('request.jwt.claim.role', 'authenticated', false), set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-0000000000a1', false);
select public.create_workspace('Hardening One', '', 'dev-hardening-0001') as org_one \gset
select set_config('request.jwt.claim.sub', 'b1000000-0000-4000-8000-0000000000b1', false);
select public.create_workspace('Hardening Two', '', 'dev-hardening-0002') as org_two \gset
select set_config('request.jwt.claim.role', '', false), set_config('request.jwt.claim.sub', '', false);
update subscriptions set plan_id = (select id from plans where code = 'pro'), status = 'active', provider = 'paystack',
  trial_end = null, current_period_start = now(), current_period_end = now() + interval '30 days';
insert into branches (organization_id, name, code, status) values (:'org_two', 'Two Main', 'TM', 'active');
truncate site_visits, client_error_events;

-- 1. A signed-out script cannot flood telemetry ------------------------------------------------------------------
select set_config('request.jwt.claim.role', 'anon', false);
set role anon;
select public.track_visit(substr(md5(random()::text || g::text) || md5(g::text), 1, 32), '/', null, null, 'desktop') from generate_series(1, 2000) g;
select public.record_client_error('js', 'boom ' || g, '/x', '1.0', 'desktop', md5(g::text), null) from generate_series(1, 500) g;
reset role;
do $$ begin
  assert (select count(*) from site_visits) <= 60, 'anonymous visits stay under 60 a minute: ' || (select count(*) from site_visits);
  assert (select count(*) from client_error_events) <= 6, 'anonymous error reports stay under 6 a minute: ' || (select count(*) from client_error_events);
end $$;

-- 2. The anonymous surface is closed -----------------------------------------------------------------------------
do $$ declare f text; begin
  foreach f in array array['admin_get_plans()', 'admin_list_promoters()', 'get_my_admin_sections()', 'record_platform_monitoring_measurements(jsonb)',
                           'cleanup_platform_monitoring_measurements(integer)', 'get_promoter_summary()', 'get_platform_monitoring(text,timestamptz,timestamptz)',
                           'create_workspace(text)', 'subscription_state(uuid)', 'effective_plan_id(uuid)', 'link_promoter_account()']
  loop
    assert not has_function_privilege('anon', 'public.' || f, 'execute'), 'anon must not execute ' || f;
  end loop;
  assert has_function_privilege('anon', 'public.get_plan_catalog()', 'execute'), 'the public plan catalogue must stay open';
  assert has_function_privilege('anon', 'public.track_visit(text,text,text,text,text)', 'execute'), 'visit tracking must stay open';
  assert has_function_privilege('authenticated', 'public.create_workspace(text,text,text)', 'execute'), 'signed-in users still create workspaces';
  assert not has_function_privilege('authenticated', 'public.subscription_state_internal(uuid)', 'execute'), 'the ungated state function is not an API';
end $$;

-- 3. The role guard also works when only the JSON claims are set (newer PostgREST) --------------------------------
select set_config('request.jwt.claim.role', '', false);
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"a1000000-0000-4000-8000-0000000000a1"}', false);
insert into employee_profiles (organization_id, user_id, employee_id, full_name, email, employment_status)
  values (:'org_one', null, 'HARD1', 'Hardening Worker', 'hard1@private-biz.test', 'active');
do $$ declare blocked boolean := false; begin
  begin
    update employee_profiles set employment_status = 'archived' where employee_id = 'HARD1';
  exception when others then blocked := true; end;
  assert blocked, 'a status change under JSON-only authenticated claims must be refused';
end $$;
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
update employee_profiles set employment_status = 'archived' where employee_id = 'HARD1';
select set_config('request.jwt.claims', '', false);
do $$ begin
  assert public.jwt_role() is null, 'no request context means no role (trusted direct session)';
  assert (select employment_status from employee_profiles where employee_id = 'HARD1') = 'archived', 'the service role can still change status';
end $$;

-- 4. Business state is not an oracle ------------------------------------------------------------------------------
select set_config('request.jwt.claim.role', 'authenticated', false), set_config('request.jwt.claim.sub', 'c1000000-0000-4000-8000-0000000000c1', false);
select set_config('hard.org_two', :'org_two', false);
set role authenticated;
do $$ declare br uuid; begin
  select id into br from public.branches where organization_id = current_setting('hard.org_two')::uuid; -- RLS hides it from a stranger
  assert br is null, 'a stranger cannot even see the branch';
  assert public.subscription_state(current_setting('hard.org_two')::uuid) = 'locked', 'a stranger learns nothing about another business plan';
  assert public.branch_org_id(coalesce(br, gen_random_uuid())) is null, 'branch_org_id is silent for a stranger';
end $$;
reset role;
select set_config('request.jwt.claim.sub', 'b1000000-0000-4000-8000-0000000000b1', false);
set role authenticated;
do $$ begin
  assert public.subscription_state(current_setting('hard.org_two')::uuid) = 'active', 'the owner still sees the real state';
  assert public.branch_org_id((select id from public.branches where organization_id = current_setting('hard.org_two')::uuid limit 1)) = current_setting('hard.org_two')::uuid, 'the owner still resolves their own branch';
end $$;
reset role;
\echo ALL 29-NOV HARDENING CHECKS PASSED
