-- Fix M1 (stress audit 2026-12-10): _build_business_report counted "Sold on credit" on two
-- different bases — full-credit sales at `total` (EX-VAT) but the credit part of a split sale
-- at sp.amount (INCL. its VAT share). Two identical ₦10,000 + ₦750 VAT credit sales
-- contributed ₦10,000 and ₦10,750 to the same figure, and it disagreed with the customer
-- ledger ("Owed to you"), which counts credit sales at total + tax_amount.
-- This migration redefines ONLY that one expression: full-credit sales now count at
-- total + tax_amount, matching the split-sale part and the customer ledger.
-- The function itself is otherwise byte-identical to 20261202090000 (lines 231-361).
-- No other function, table or policy is touched.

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
      'credit_sales_total', (select coalesce(sum(case when payment_method = 'credit' then total + coalesce(tax_amount, 0)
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
