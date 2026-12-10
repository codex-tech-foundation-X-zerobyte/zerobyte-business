\pset pager off
\set ON_ERROR_STOP on
-- Self-checking. Run on a freshly migrated database. Prints ALL ADMIN PAYMENT RECEIPT CHECKS PASSED or stops at the first failure.
-- Covers: admin_get_payment_receipt() returns the full detail of a successful payment (all fields, amounts match
-- the row), a failed/mismatch payment returns its failure_reason, a subscription_payments row is found by the
-- fallback, an unknown id returns null, and everyone except a finance/super admin is refused — including an org
-- owner asking for another organization's payment. The Paystack fee is never stored, so it must come back null
-- with fee_note 'not recorded', never invented.
create or replace function pg_temp.admin109(p_email text, p_role text) returns uuid language plpgsql as $$
declare id uuid;
begin
  insert into auth.users(id,email,email_confirmed_at) values (gen_random_uuid(), p_email, now()) returning auth.users.id into id;
  insert into public.platform_admin_access(user_id,role,status) values (id, p_role::public.platform_admin_role, 'active');
  return id;
end $$;
create or replace function pg_temp.as_user109(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', p::text, true); end $$;

insert into auth.users (id, email, email_confirmed_at) values
  ('e1090000-0000-4000-8000-0000000000a1', 'owner.one@private-biz.test', now()),
  ('e1090000-0000-4000-8000-0000000000a2', 'owner.two@private-biz.test', now()),
  ('e1090000-0000-4000-8000-0000000000a3', 'stranger@private-biz.test', now());
select set_config('request.jwt.claim.role', 'authenticated', false), set_config('request.jwt.claim.sub', 'e1090000-0000-4000-8000-0000000000a1', false);
select public.create_workspace('Receipt One', '', 'dev-receipt-0109') as org_one \gset
select set_config('request.jwt.claim.sub', 'e1090000-0000-4000-8000-0000000000a2', false);
select public.create_workspace('Receipt Two', '', 'dev-receipt-0209') as org_two \gset
select set_config('request.jwt.claim.role', '', false), set_config('request.jwt.claim.sub', '', false);
select set_config('x109.org_one', :'org_one', false);
select set_config('x109.org_two', :'org_two', false);

-- A subscription with a known period, so the receipt's period fields can be checked.
-- (create_workspace already seeds a subscription row for the org; update it.)
update public.subscriptions set
  plan_id = (select id from public.plans where code = 'pro'),
  price_version_id = (select id from public.plan_price_versions where plan_id = (select id from public.plans where code = 'pro') and billing_interval = 'monthly' and version = 1),
  status = 'active', current_period_start = '2026-12-01 10:00:00+00', current_period_end = '2027-01-01 10:00:00+00'
  where organization_id = :'org_one';

-- One payment of each kind, plus a manual (non-Paystack) row for the fallback.
insert into public.payments (id, reference, organization_id, plan_id, price_version_id, billing_interval, amount_kobo, currency, status, initiated_by, provider, provider_transaction_id, channel, paid_at, created_at) values
  ('e1090000-0000-4000-8000-000000000101', 'ZB-TEST-109-OK', :'org_one', (select id from public.plans where code = 'pro'),
   (select id from public.plan_price_versions where plan_id = (select id from public.plans where code = 'pro') and billing_interval = 'monthly' and version = 1),
   'monthly', 800000, 'NGN', 'success', 'e1090000-0000-4000-8000-0000000000a1', 'paystack', '109001', 'card', now() - interval '1 day', now() - interval '1 day'),
  ('e1090000-0000-4000-8000-000000000102', 'ZB-TEST-109-FAIL', :'org_one', (select id from public.plans where code = 'pro'),
   (select id from public.plan_price_versions where plan_id = (select id from public.plans where code = 'pro') and billing_interval = 'monthly' and version = 1),
   'monthly', 800000, 'NGN', 'failed', 'e1090000-0000-4000-8000-0000000000a1', 'paystack', null, 'card', null, now() - interval '1 day'),
  ('e1090000-0000-4000-8000-000000000103', 'ZB-TEST-109-MIS', :'org_one', (select id from public.plans where code = 'pro'),
   (select id from public.plan_price_versions where plan_id = (select id from public.plans where code = 'pro') and billing_interval = 'monthly' and version = 1),
   'monthly', 800000, 'NGN', 'mismatch', 'e1090000-0000-4000-8000-0000000000a1', 'paystack', '109003', 'transfer', null, now() - interval '1 day');
update public.payments set failure_reason = 'card declined by bank' where id = 'e1090000-0000-4000-8000-000000000102';
update public.payments set failure_reason = 'expected NGN 800000 kobo, Paystack reported NGN 810000' where id = 'e1090000-0000-4000-8000-000000000103';
insert into public.payments (id, reference, organization_id, plan_id, price_version_id, billing_interval, amount_kobo, currency, status, initiated_by, provider, created_at) values
  ('e1090000-0000-4000-8000-000000000104', 'ZB-TEST-109-OTHER', :'org_two', (select id from public.plans where code = 'pro'),
   (select id from public.plan_price_versions where plan_id = (select id from public.plans where code = 'pro') and billing_interval = 'monthly' and version = 1),
   'monthly', 800000, 'NGN', 'success', 'e1090000-0000-4000-8000-0000000000a2', 'paystack', now() - interval '1 day');
insert into public.subscription_payments (id, organization_id, plan_id, provider, provider_reference, amount, currency, status, paid_at, created_at) values
  ('e1090000-0000-4000-8000-000000000201', :'org_one', (select id from public.plans where code = 'pro'),
   'manual', 'MANUAL-109', 8000, 'NGN', 'successful', now() - interval '2 days', now() - interval '2 days');

do $$ declare
  fin uuid := pg_temp.admin109('finance109@t.test','FINANCE_ADMIN');
  boss uuid := pg_temp.admin109('boss109@t.test','SUPER_ADMIN');
  platf uuid := pg_temp.admin109('platform109@t.test','PLATFORM_ADMIN');
  sup uuid := pg_temp.admin109('support109@t.test','SUPPORT_ADMIN');
  owner_one uuid := 'e1090000-0000-4000-8000-0000000000a1';
  stranger uuid := 'e1090000-0000-4000-8000-0000000000a3';
  r jsonb;
begin
  -- 1. A finance admin gets the full detail of a successful payment --------------------------------------------
  perform pg_temp.as_user109(fin); set local role authenticated;
  r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000101');
  reset role;
  assert r is not null, 'finance admin must get the successful payment';
  assert r ->> 'source' = 'payments', 'source must be payments, got ' || (r ->> 'source');
  assert r ->> 'organization_name' = 'Receipt One', 'organization name must be Receipt One, got ' || (r ->> 'organization_name');
  assert r ->> 'owner_email' = 'owner.one@private-biz.test', 'owner email must be the org owner, got ' || (r ->> 'owner_email');
  assert r ->> 'plan_name' = 'Pro', 'plan name must be Pro, got ' || (r ->> 'plan_name');
  assert (r ->> 'price_version_amount')::numeric = 8000, 'price version amount must be 8000, got ' || (r ->> 'price_version_amount');
  assert r ->> 'billing_interval' = 'monthly', 'billing interval must be monthly';
  assert (r ->> 'amount_kobo')::bigint = 800000, 'amount_kobo must be 800000, got ' || (r ->> 'amount_kobo');
  assert (r ->> 'amount')::numeric = 8000, 'amount must be 8000, got ' || (r ->> 'amount');
  assert r ->> 'currency' = 'NGN', 'currency must be NGN';
  assert r ->> 'status' = 'success', 'status must be success, got ' || (r ->> 'status');
  assert r ->> 'provider' = 'paystack', 'provider must be paystack';
  assert r ->> 'provider_reference' = 'ZB-TEST-109-OK', 'reference must match';
  assert r ->> 'provider_transaction_id' = '109001', 'transaction id must be 109001';
  assert r ->> 'channel' = 'card', 'channel must be card';
  assert r ->> 'paid_at' is not null, 'paid_at must be present for a successful payment';
  assert r ->> 'initiated_by_email' = 'owner.one@private-biz.test', 'initiated_by must be the owner';
  assert r ->> 'fee_kobo' is null, 'fee_kobo must be null: no fee is stored anywhere';
  assert r ->> 'fee_note' = 'not recorded', 'fee_note must say not recorded';
  assert (r ->> 'period_start')::timestamptz = '2026-12-01 10:00:00+00'::timestamptz, 'period start must be the subscription period, got ' || (r ->> 'period_start');
  assert (r ->> 'period_end')::timestamptz = '2027-01-01 10:00:00+00'::timestamptz, 'period end must be the subscription period';
  assert r ->> 'subscription_status' = 'active', 'subscription status must be active';

  -- 2. Failed and mismatch payments return their failure_reason -------------------------------------------------
  perform pg_temp.as_user109(boss); set local role authenticated;
  r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000102');
  assert r ->> 'status' = 'failed', 'failed payment must keep status failed';
  assert r ->> 'failure_reason' = 'card declined by bank', 'failed payment must return its failure_reason';
  r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000103');
  assert r ->> 'status' = 'mismatch', 'mismatch payment must keep status mismatch';
  assert r ->> 'failure_reason' like 'expected NGN 800000%', 'mismatch payment must return its failure_reason';
  reset role;

  -- 3. The subscription_payments fallback ------------------------------------------------------------------------
  perform pg_temp.as_user109(fin); set local role authenticated;
  r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000201');
  reset role;
  assert r is not null, 'finance admin must get the manual row by fallback';
  assert r ->> 'source' = 'subscription_payments', 'source must be subscription_payments';
  assert r ->> 'provider' = 'manual', 'provider must be manual';
  assert r ->> 'provider_reference' = 'MANUAL-109', 'manual reference must match';
  assert (r ->> 'amount')::numeric = 8000, 'manual amount must be 8000';
  assert r ->> 'status' = 'successful', 'manual status must be successful';
  assert r ->> 'provider_transaction_id' is null, 'manual rows have no Paystack transaction id';
  assert r ->> 'channel' is null, 'manual rows have no channel';

  -- 4. An unknown id returns null, not a row and not an exception ------------------------------------------------
  perform pg_temp.as_user109(fin); set local role authenticated;
  r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000099');
  reset role;
  assert r is null, 'unknown payment id must return null';

  -- 5. Everyone except finance/super admin is refused -------------------------------------------------------------
  perform pg_temp.as_user109(owner_one); set local role authenticated;
  begin r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000101'); assert false, 'the org owner must not use the admin receipt RPC, even for their own payment';
  exception when others then assert sqlerrm like 'UNAUTHORIZED%', 'org owner got the wrong error: ' || sqlerrm; end;
  reset role;
  perform pg_temp.as_user109(stranger); set local role authenticated;
  begin r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000101'); assert false, 'a stranger must not use the admin receipt RPC';
  exception when others then assert sqlerrm like 'UNAUTHORIZED%', 'stranger got the wrong error: ' || sqlerrm; end;
  reset role;
  perform pg_temp.as_user109(platf); set local role authenticated;
  begin r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000101'); assert false, 'a platform admin (not finance) must not read financial receipts';
  exception when others then assert sqlerrm like 'UNAUTHORIZED%', 'platform admin got the wrong error: ' || sqlerrm; end;
  reset role;
  perform pg_temp.as_user109(sup); set local role authenticated;
  begin r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000101'); assert false, 'a support admin must not read financial receipts';
  exception when others then assert sqlerrm like 'UNAUTHORIZED%', 'support admin got the wrong error: ' || sqlerrm; end;
  reset role;
  -- The org owner of org one must not get org two's payment through the RPC either (refused, not returned).
  perform pg_temp.as_user109(owner_one); set local role authenticated;
  begin r := public.admin_get_payment_receipt('e1090000-0000-4000-8000-000000000104'); assert false, 'an org owner must not get another organization payment through the RPC';
  exception when others then assert sqlerrm like 'UNAUTHORIZED%', 'cross-org owner got the wrong error: ' || sqlerrm; end;
  reset role;

  -- 6. Anonymous callers cannot execute the RPC at all -------------------------------------------------------------
  assert not has_function_privilege('anon', 'public.admin_get_payment_receipt(uuid)', 'execute'), 'anon must not execute admin_get_payment_receipt';
  assert has_function_privilege('authenticated', 'public.admin_get_payment_receipt(uuid)', 'execute'), 'authenticated must hold the grant (the gate is inside the function)';
end $$;
\echo ALL ADMIN PAYMENT RECEIPT CHECKS PASSED
