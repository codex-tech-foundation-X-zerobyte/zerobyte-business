-- Admin payment receipt: one payment's full detail for the Admin Revenue page.
--
-- The Revenue page's "Recent transactions" table shows one line per payment and
-- no way to see what happened behind it. This RPC is the detail behind a click:
-- an admin opens a payment and gets everything recorded about it, as a receipt.
--
-- Gate: the same financial gate as admin_get_revenue_overview
-- (can_view_financial_admin_data(): SUPER_ADMIN + FINANCE_ADMIN). A plain
-- platform admin, a support/moderation admin, a stranger and an org owner are
-- all refused, even though an org owner can read their own payments row through
-- RLS — the receipt (owner email, price version, period, failure detail) is an
-- admin-only view. This is deliberately narrower than is_platform_admin().
--
-- Sources: public.payments is the primary record (Paystack subscription
-- payments). If the id is not there, fall back to public.subscription_payments
-- (manually recorded non-Paystack rows). An unknown id returns NULL jsonb
-- (not an exception), so the UI can show "Payment not found".
--
-- Paystack fee: NOT stored anywhere. payments has no fee column and
-- payment_events records only the amount Paystack reported, so fee_kobo is
-- always null and fee_note says 'not recorded'. Never invent a fee: the
-- customer pays the Paystack fee on top of the plan price (see the
-- paystack_fee_bearer migration), so the recorded amount is the plan price.
--
-- Status is returned exactly as stored ('success' / 'pending' / 'failed' /
-- 'mismatch' for payments; the subscription_payments statuses as stored).
-- The UI maps it to a display label.

create or replace function public.admin_get_payment_receipt(p_payment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  pay public.payments%rowtype;
  sp public.subscription_payments%rowtype;
  org_id uuid;
  org_name text;
  owner_email text;
  plan_name text;
  pv_amount numeric;
  pv_currency text;
  pv_interval text;
  sub_start timestamptz;
  sub_end timestamptz;
  sub_status text;
begin
  if not public.can_view_financial_admin_data() then
    raise exception 'UNAUTHORIZED: financial admin access required';
  end if;

  select * into pay from public.payments where id = p_payment_id;
  if pay.id is not null then
    org_id := pay.organization_id;
    select o.name into org_name from public.organizations o where o.id = org_id;
    select u.email into owner_email
      from public.organization_members m
      join auth.users u on u.id = m.user_id
      where m.organization_id = org_id and m.role = 'owner'
      limit 1;
    select p.name into plan_name from public.plans p where p.id = pay.plan_id;
    select pv.amount, pv.currency, pv.billing_interval
      into pv_amount, pv_currency, pv_interval
      from public.plan_price_versions pv where pv.id = pay.price_version_id;
    select s.current_period_start, s.current_period_end, s.status
      into sub_start, sub_end, sub_status
      from public.subscriptions s where s.organization_id = org_id;

    return jsonb_build_object(
      'id', pay.id,
      'source', 'payments',
      'organization_id', org_id,
      'organization_name', org_name,
      'owner_email', owner_email,
      'plan_name', plan_name,
      'price_version_amount', pv_amount,
      'price_version_currency', pv_currency,
      'billing_interval', pay.billing_interval,
      'amount_kobo', pay.amount_kobo,
      'amount', (pay.amount_kobo / 100.0)::numeric(14, 2),
      'currency', pay.currency,
      'status', pay.status,
      'provider', pay.provider,
      'provider_reference', pay.reference,
      'provider_transaction_id', pay.provider_transaction_id,
      'channel', pay.channel,
      'paid_at', pay.paid_at,
      'created_at', pay.created_at,
      'failure_reason', pay.failure_reason,
      'initiated_by_email', (select u.email from auth.users u where u.id = pay.initiated_by),
      'fee_kobo', null::bigint,
      'fee_note', 'not recorded',
      'period_start', sub_start,
      'period_end', sub_end,
      'subscription_status', sub_status
    );
  end if;

  select * into sp from public.subscription_payments where id = p_payment_id;
  if sp.id is null then
    return null;
  end if;

  org_id := sp.organization_id;
  select o.name into org_name from public.organizations o where o.id = org_id;
  select u.email into owner_email
    from public.organization_members m
    join auth.users u on u.id = m.user_id
    where m.organization_id = org_id and m.role = 'owner'
    limit 1;
  select p.name into plan_name from public.plans p where p.id = sp.plan_id;
  select pv.amount, pv.currency, pv.billing_interval
    into pv_amount, pv_currency, pv_interval
    from public.plan_price_versions pv where pv.id = sp.price_version_id;
  select s.current_period_start, s.current_period_end, s.status
    into sub_start, sub_end, sub_status
    from public.subscriptions s where s.organization_id = org_id;

  return jsonb_build_object(
    'id', sp.id,
    'source', 'subscription_payments',
    'organization_id', org_id,
    'organization_name', org_name,
    'owner_email', owner_email,
    'plan_name', plan_name,
    'price_version_amount', pv_amount,
    'price_version_currency', pv_currency,
    'billing_interval', coalesce(pv_interval, 'monthly'),
    'amount_kobo', null::bigint,
    'amount', sp.amount,
    'currency', sp.currency,
    'status', sp.status,
    'provider', sp.provider,
    'provider_reference', sp.provider_reference,
    'provider_transaction_id', null::text,
    'channel', null::text,
    'paid_at', sp.paid_at,
    'created_at', sp.created_at,
    'failure_reason', null::text,
    'initiated_by_email', null::text,
    'fee_kobo', null::bigint,
    'fee_note', 'not recorded',
    'period_start', sub_start,
    'period_end', sub_end,
    'subscription_status', sub_status
  );
end;
$$;
revoke all on function public.admin_get_payment_receipt(uuid) from public, anon;
grant execute on function public.admin_get_payment_receipt(uuid) to authenticated;

notify pgrst, 'reload schema';
