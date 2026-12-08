-- 2 Dec 2026. Finishes the gaps left by the invoice / split-payment release:
--   1. Refunding a sale (stock goes back, the customer's credit balance drops, reports already show refunds).
--   2. Deleting a customer, but only one with no history (so a debt can never vanish by deleting its customer).
--   3. One shared "what does this customer owe" calculation (credit sales + unpaid invoices - repayments) used by the
--      Customers page AND the daily/weekly report, so the two can never disagree.
--   4. Reports break split sales down by the method actually used.
--   5. A private link a customer can open to see their invoice.
--   6. Split payments tolerate a VAT change between going offline and syncing.

-- ===== 1. Refunds =====
alter table public.sales
  add column if not exists refunded_at timestamptz,
  add column if not exists refund_reason text,
  add column if not exists refunded_by uuid references auth.users(id) on delete set null;

create or replace function public.refund_sale(target_org uuid, target_sale uuid, reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  sale_row public.sales%rowtype;
  line record;
  product_row public.products%rowtype;
begin
  if auth.uid() is null or not public.is_org_manager(target_org) then
    raise exception 'Only owners and managers can refund a sale';
  end if;
  select * into sale_row from public.sales where id = target_sale and organization_id = target_org for update;
  if not found then raise exception 'Sale not found'; end if;
  if sale_row.branch_id is not null and not public.can_access_branch(target_org, sale_row.branch_id) then
    raise exception 'This sale belongs to a branch you cannot access';
  end if;
  if sale_row.status <> 'completed' then raise exception 'Only a completed sale can be refunded'; end if;

  perform set_config('app.inventory_mutation', 'on', true);
  for line in select product_id, quantity from public.sale_items where sale_id = target_sale loop
    select * into product_row from public.products where id = line.product_id and organization_id = target_org for update;
    if found then
      update public.products set stock = stock + line.quantity, updated_at = now() where id = product_row.id;
      insert into public.stock_movements
        (organization_id, branch_id, product_id, movement_type, quantity, cost_price, selling_price, actor_id)
      values
        (target_org, sale_row.branch_id, product_row.id, 'RETURN', line.quantity, product_row.cost_price, product_row.price, auth.uid());
    end if;
  end loop;

  update public.sales
     set status = 'refunded', refunded_at = now(), refunded_by = auth.uid(),
         refund_reason = nullif(left(btrim(coalesce(reason, '')), 300), '')
   where id = target_sale;
  insert into public.audit_logs (organization_id, actor_id, action, entity_type, entity_id, metadata)
  values (target_org, auth.uid(), 'sale.refunded', 'sale', target_sale,
          jsonb_build_object('total', sale_row.total, 'tax_amount', sale_row.tax_amount, 'payment_method', sale_row.payment_method));
end;
$$;
revoke all on function public.refund_sale(uuid, uuid, text) from public, anon;
grant execute on function public.refund_sale(uuid, uuid, text) to authenticated;

-- ===== 2. Delete a customer who has no history =====
create or replace function public.delete_customer(target_org uuid, target_customer uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_org_manager(target_org) then
    raise exception 'Only owners and managers can delete a customer';
  end if;
  if not exists (select 1 from public.customers where id = target_customer and organization_id = target_org) then
    raise exception 'Customer not found';
  end if;
  if exists (select 1 from public.sales where customer_id = target_customer)
     or exists (select 1 from public.invoices where customer_id = target_customer)
     or exists (select 1 from public.customer_payments where customer_id = target_customer) then
    raise exception 'This customer has sales, invoices or payments on record, so it cannot be deleted';
  end if;
  delete from public.customers where id = target_customer and organization_id = target_org;
  insert into public.audit_logs (organization_id, actor_id, action, entity_type, entity_id, metadata)
  values (target_org, auth.uid(), 'customer.deleted', 'customer', target_customer, '{}'::jsonb);
end;
$$;
revoke all on function public.delete_customer(uuid, uuid) from public, anon;
grant execute on function public.delete_customer(uuid, uuid) to authenticated;

-- ===== 3. One shared customer ledger =====
-- credit  = credit sales (and the credit part of split sales, refunds excluded) + invoices that have been sent
-- paid    = repayments recorded on the Customers page + payments recorded against invoices
create or replace function public._customer_ledger(p_org uuid, p_customers uuid[] default null)
returns table (customer_id uuid, total_credit numeric, total_paid numeric)
language sql
stable
security definer
set search_path = public
as $$
  select c.id,
         coalesce(cs.v, 0) + coalesce(inv.t, 0),
         coalesce(cp.v, 0) + coalesce(inv.p, 0)
  from public.customers c
  left join (
    select customer_id,
           sum(case when payment_method = 'credit' then total + tax_amount
                    else coalesce((select sum(sp.amount) from public.sale_payments sp where sp.sale_id = sales.id and sp.method = 'credit'), 0) end) as v
    from public.sales
    where organization_id = p_org and status <> 'refunded' and payment_method in ('credit', 'mixed') and customer_id is not null
      and (p_customers is null or customer_id = any(p_customers))
    group by customer_id
  ) cs on cs.customer_id = c.id
  left join (
    select customer_id, sum(amount) as v from public.customer_payments
    where organization_id = p_org and (p_customers is null or customer_id = any(p_customers))
    group by customer_id
  ) cp on cp.customer_id = c.id
  left join (
    select customer_id, sum(total) as t, sum(amount_paid) as p from public.invoices
    where organization_id = p_org and status in ('SENT', 'OVERDUE', 'PAID') and customer_id is not null
      and (p_customers is null or customer_id = any(p_customers))
    group by customer_id
  ) inv on inv.customer_id = c.id
  where c.organization_id = p_org and (p_customers is null or c.id = any(p_customers));
$$;
revoke all on function public._customer_ledger(uuid, uuid[]) from public, anon, authenticated;

create or replace function public.get_customer_balances(target_org uuid, target_customers uuid[] default null)
returns table (customer_id uuid, total_credit numeric, total_paid numeric, balance numeric)
language sql
stable
security definer
set search_path = public
as $$
  select l.customer_id, l.total_credit, l.total_paid, l.total_credit - l.total_paid
  from public._customer_ledger(target_org, target_customers) l
  where public.is_org_member(target_org);
$$;

-- ===== 6. Split payments: one part may be marked "rest" (the server works out its amount) =====
create or replace function public._record_sale_payments(p_sale uuid, p_org uuid, p_customer uuid, p_method text, p_payments jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  due numeric(12,2);
  entry jsonb;
  m text;
  a numeric(12,2);
  others numeric(12,2) := 0;
  methods text[] := '{}';
  amounts numeric[] := '{}';
  rest_index integer := 0;
  has_credit boolean := false;
  i integer;
begin
  select round(total + tax_amount, 2) into due from public.sales where id = p_sale and organization_id = p_org;
  if due is null then raise exception 'Sale not found'; end if;
  if p_payments is null or jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) = 0 then
    if p_method in ('cash', 'card', 'transfer', 'mobile_money', 'credit', 'other') and due > 0 then
      insert into public.sale_payments (organization_id, sale_id, method, amount) values (p_org, p_sale, p_method, due);
    end if;
    return;
  end if;
  if p_method <> 'mixed' then raise exception 'Payment amounts can only be sent with the split payment method'; end if;
  if jsonb_array_length(p_payments) > 6 then raise exception 'A split payment can use at most 6 methods'; end if;
  for entry in select * from jsonb_array_elements(p_payments) loop
    m := lower(coalesce(entry->>'method', ''));
    if m not in ('cash', 'card', 'transfer', 'mobile_money', 'credit', 'other') then raise exception 'Unsupported payment method in the split'; end if;
    if m = any(methods) then raise exception 'Each payment method can only be used once in a split'; end if;
    methods := methods || m;
    if coalesce((entry->>'rest')::boolean, false) then
      if rest_index <> 0 then raise exception 'Only one part of a split can take the rest'; end if;
      rest_index := cardinality(methods);
      amounts := amounts || 0::numeric;
    else
      a := round((entry->>'amount')::numeric, 2);
      if a is null or a <= 0 then raise exception 'Every part of a split payment must be more than zero'; end if;
      others := others + a;
      amounts := amounts || a;
    end if;
    if m = 'credit' then has_credit := true; end if;
  end loop;
  if cardinality(methods) < 2 then raise exception 'A split payment needs at least two payment methods'; end if;
  if rest_index <> 0 then
    amounts[rest_index] := round(due - others, 2);
    if amounts[rest_index] <= 0 then raise exception 'The other parts of the split already cover the whole sale'; end if;
  elsif abs(others - due) > 0.01 then
    raise exception 'The split adds up to % but the sale total is %', others, due;
  end if;
  if has_credit and p_customer is null then raise exception 'The credit part of a split needs a registered customer'; end if;
  for i in 1 .. cardinality(methods) loop
    insert into public.sale_payments (organization_id, sale_id, method, amount) values (p_org, p_sale, methods[i], amounts[i]);
  end loop;
end;
$$;
revoke all on function public._record_sale_payments(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;

-- ===== 5. A private invoice link for the customer =====
alter table public.invoices add column if not exists share_token uuid not null default gen_random_uuid();
create unique index if not exists invoices_share_token_idx on public.invoices (share_token);

create or replace function public.get_public_invoice(p_token uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'invoice_number', i.invoice_number, 'status', i.status, 'issued', i.created_at, 'due_date', i.due_date,
    'subtotal', i.subtotal, 'discount_amount', i.discount_amount, 'tax_amount', i.tax_amount, 'total', i.total,
    'amount_paid', i.amount_paid, 'notes', i.notes, 'customer_name', c.name,
    'business', jsonb_build_object('name', o.name, 'tagline', o.tagline, 'address', o.address, 'phone', o.phone, 'email', o.email,
                                   'website', o.website, 'logo_url', o.logo_url, 'currency', coalesce(o.currency, 'NGN'),
                                   'payment_details', o.payment_details),
    'items', coalesce((select jsonb_agg(jsonb_build_object('description', x.description, 'quantity', x.quantity,
                                                           'unit_price', x.unit_price, 'line_total', x.line_total) order by x.position)
                         from public.invoice_items x where x.invoice_id = i.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('date', p.created_at, 'method', p.method, 'amount', p.amount) order by p.created_at)
                            from public.invoice_payments p where p.invoice_id = i.id), '[]'::jsonb))
  from public.invoices i
  join public.organizations o on o.id = i.organization_id
  left join public.customers c on c.id = i.customer_id
  where i.share_token = p_token and i.status <> 'DRAFT';
$$;
revoke all on function public.get_public_invoice(uuid) from public;
grant execute on function public.get_public_invoice(uuid) to anon, authenticated;

-- ===== 4. The daily/weekly report: shared ledger + split sales by real method =====
create or replace function public._build_business_report(p_org uuid, p_from date, p_to date, p_kind text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_tz text := public.org_timezone(p_org);
  v_start timestamptz := p_from::timestamp at time zone v_tz;
  v_end timestamptz := (p_to + 1)::timestamp at time zone v_tz;
  v_days integer := (p_to - p_from) + 1;
  v_prev_from date := p_from - ((p_to - p_from) + 1);
  v_prev_to date := p_from - 1;
  v_prev_start timestamptz := (p_from - ((p_to - p_from) + 1))::timestamp at time zone v_tz;
  v_org record;
  v_revenue numeric; v_sales bigint; v_cogs numeric; v_expenses numeric; v_items bigint; v_discount numeric; v_tax numeric;
  v_refund_count bigint; v_refund_total numeric; v_prev_revenue numeric; v_prev_sales bigint; v_collected numeric;
  v_owing_count bigint; v_owing_total numeric;
begin
  select name, currency into v_org from public.organizations where id = p_org;
  if not found then raise exception 'NOT_FOUND: organization'; end if;

  select count(*), coalesce(sum(total), 0), coalesce(sum(discount_amount), 0), coalesce(sum(tax_amount), 0)
    into v_sales, v_revenue, v_discount, v_tax
    from public.sales where organization_id = p_org and status = 'completed' and created_at >= v_start and created_at < v_end;

  select coalesce(sum(si.quantity * coalesce(si.cost_price, 0)), 0), coalesce(sum(si.quantity), 0)
    into v_cogs, v_items
    from public.sale_items si join public.sales s on s.id = si.sale_id
   where s.organization_id = p_org and s.status = 'completed' and s.created_at >= v_start and s.created_at < v_end;

  select coalesce(sum(amount), 0) into v_expenses from public.expenses where organization_id = p_org and expense_date between p_from and p_to;

  select count(*), coalesce(sum(total), 0) into v_refund_count, v_refund_total
    from public.sales where organization_id = p_org and status = 'refunded' and created_at >= v_start and created_at < v_end;

  select count(*), coalesce(sum(total), 0) into v_prev_sales, v_prev_revenue
    from public.sales where organization_id = p_org and status = 'completed' and created_at >= v_prev_start and created_at < v_start;

  select coalesce(sum(amount), 0) into v_collected
    from public.customer_payments where organization_id = p_org and created_at >= v_start and created_at < v_end;

  -- Same formula as the Customers page (get_customer_balances): credit sales incl. tax minus repayments.
  select count(*) filter (where bal > 0), coalesce(sum(bal) filter (where bal > 0), 0) into v_owing_count, v_owing_total
    from (
      select l.total_credit - l.total_paid as bal from public._customer_ledger(p_org, null) l
    ) balances;

  return jsonb_build_object(
    'version', 1,
    'kind', p_kind,
    'period_from', p_from,
    'period_to', p_to,
    'days', v_days,
    'timezone', v_tz,
    'generated_at', now(),
    'business', jsonb_build_object('name', v_org.name, 'currency', coalesce(v_org.currency, 'NGN')),
    'summary', jsonb_build_object(
      'revenue', v_revenue, 'sales_count', v_sales,
      'average_sale', case when v_sales > 0 then round(v_revenue / v_sales, 2) else 0 end,
      'items_sold', v_items, 'cogs', v_cogs, 'gross_profit', v_revenue - v_cogs,
      'operating_expenses', v_expenses, 'net_profit', v_revenue - v_cogs - v_expenses,
      'discounts', v_discount, 'tax_collected', v_tax,
      'refunds_count', v_refund_count, 'refunds_total', v_refund_total),
    'comparison', jsonb_build_object(
      'previous_from', v_prev_from, 'previous_to', v_prev_to,
      'previous_revenue', v_prev_revenue, 'previous_sales_count', v_prev_sales,
      'revenue_change_pct', case when v_prev_revenue > 0 then round((v_revenue - v_prev_revenue) / v_prev_revenue * 100, 1) else null end),
    'payments', jsonb_build_object(
      'by_method', (select coalesce(jsonb_agg(jsonb_build_object('method', m.payment_method, 'sales_count', m.c, 'total', m.t) order by m.t desc), '[]'::jsonb)
                      from (select u.method as payment_method, count(*) c, sum(u.t) t from (
                              -- one method per sale, and split sales that carry no amounts (made before they were recorded)
                              select s.payment_method::text as method, s.total as t from public.sales s
                               where s.organization_id = p_org and s.status = 'completed' and s.created_at >= v_start and s.created_at < v_end
                                 and (s.payment_method <> 'mixed' or not exists (select 1 from public.sale_payments sp where sp.sale_id = s.id))
                              union all
                              -- split sales: each method's share, without VAT (same basis as the other rows)
                              select sp.method, round(sp.amount * s.total / nullif(s.total + s.tax_amount, 0), 2) from public.sales s
                                join public.sale_payments sp on sp.sale_id = s.id
                               where s.organization_id = p_org and s.status = 'completed' and s.payment_method = 'mixed'
                                 and s.created_at >= v_start and s.created_at < v_end
                            ) u group by u.method) m),
      'credit_sales_total', (select coalesce(sum(case when payment_method = 'credit' then total
                                                       else coalesce((select sum(sp.amount) from public.sale_payments sp where sp.sale_id = sales.id and sp.method = 'credit'), 0) end), 0)
                                from public.sales where organization_id = p_org and status = 'completed'
                                and payment_method in ('credit', 'mixed') and created_at >= v_start and created_at < v_end),
      'credit_collected', v_collected),
    'top_products', (select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'quantity', t.q, 'revenue', t.r) order by t.r desc, t.name), '[]'::jsonb)
                       from (select p.name, sum(si.quantity) q, sum(si.line_total) r
                               from public.sale_items si join public.sales s on s.id = si.sale_id join public.products p on p.id = si.product_id
                              where s.organization_id = p_org and s.status = 'completed' and s.created_at >= v_start and s.created_at < v_end
                              group by p.id, p.name order by sum(si.line_total) desc, p.name limit 5) t),
    'low_stock', jsonb_build_object(
      'count', (select count(*) from public.products where organization_id = p_org and stock <= reorder_point),
      'items', (select coalesce(jsonb_agg(jsonb_build_object('name', l.name, 'stock', l.stock, 'reorder_point', l.reorder_point) order by l.stock, l.name), '[]'::jsonb)
                  from (select name, stock, reorder_point from public.products where organization_id = p_org and stock <= reorder_point order by stock, name limit 8) l)),
    'new_products', jsonb_build_object(
      'count', (select count(*) from public.products where organization_id = p_org and created_at >= v_start and created_at < v_end),
      'names', (select coalesce(jsonb_agg(n.name order by n.created_at), '[]'::jsonb)
                  from (select name, created_at from public.products where organization_id = p_org and created_at >= v_start and created_at < v_end order by created_at limit 5) n)),
    'customers', jsonb_build_object(
      'new_count', (select count(*) from public.customers where organization_id = p_org and created_at >= v_start and created_at < v_end),
      'new_names', (select coalesce(jsonb_agg(n.name order by n.created_at), '[]'::jsonb)
                      from (select name, created_at from public.customers where organization_id = p_org and created_at >= v_start and created_at < v_end order by created_at limit 5) n),
      'top', (select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'sales_count', t.c, 'total', t.r) order by t.r desc, t.name), '[]'::jsonb)
                from (select c.name, count(*) c, sum(s.total) r from public.sales s join public.customers c on c.id = s.customer_id
                       where s.organization_id = p_org and s.status = 'completed' and s.created_at >= v_start and s.created_at < v_end
                       group by c.id, c.name order by sum(s.total) desc, c.name limit 5) t),
      'owing_count', v_owing_count, 'owing_total', v_owing_total),
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('name', w.name, 'sales_count', w.c, 'revenue', w.r) order by w.r desc, w.name), '[]'::jsonb)
                from (select coalesce(ep.full_name, pr.full_name, 'Team member') as name, count(*) c, sum(s.total) r
                        from public.sales s
                        left join public.employee_profiles ep on ep.organization_id = s.organization_id and ep.user_id = s.created_by
                        left join public.profiles pr on pr.id = s.created_by
                       where s.organization_id = p_org and s.status = 'completed' and s.created_at >= v_start and s.created_at < v_end
                       group by s.created_by, coalesce(ep.full_name, pr.full_name, 'Team member') order by sum(s.total) desc limit 8) w),
    'branches', (select coalesce(jsonb_agg(jsonb_build_object('name', b.name, 'sales_count', b.c, 'revenue', b.r) order by b.r desc, b.name), '[]'::jsonb)
                   from (select br.name, count(s.id) c, coalesce(sum(s.total), 0) r from public.branches br
                           left join public.sales s on s.branch_id = br.id and s.organization_id = p_org and s.status = 'completed'
                                 and s.created_at >= v_start and s.created_at < v_end
                          where br.organization_id = p_org group by br.id, br.name) b),
    'expense_categories', (select coalesce(jsonb_agg(jsonb_build_object('category', e.category, 'amount', e.a) order by e.a desc), '[]'::jsonb)
                             from (select coalesce(category, 'Other') category, sum(amount) a from public.expenses
                                    where organization_id = p_org and expense_date between p_from and p_to group by 1 order by sum(amount) desc limit 5) e),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('date', g.d::date, 'sales_count', coalesce(x.c, 0), 'revenue', coalesce(x.r, 0)) order by g.d), '[]'::jsonb)
                from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g(d)
                left join (select (created_at at time zone v_tz)::date as d, count(*) c, sum(total) r from public.sales
                            where organization_id = p_org and status = 'completed' and created_at >= v_start and created_at < v_end group by 1) x
                       on x.d = g.d::date),
    'peak_hour', (select jsonb_build_object('hour', h.hr, 'revenue', h.r)
                    from (select extract(hour from created_at at time zone v_tz)::int hr, sum(total) r from public.sales
                           where organization_id = p_org and status = 'completed' and created_at >= v_start and created_at < v_end
                           group by 1 order by sum(total) desc limit 1) h)
  );
end $$;

notify pgrst, 'reload schema';
