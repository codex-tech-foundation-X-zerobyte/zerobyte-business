-- 1 Dec 2026. Two things that were only half built:
--   A. Invoices: a customer, line items, tax, part payments with a balance, automatic numbering, editing while a draft,
--      and "how to pay" details printed on the invoice.
--   B. Split payment on a sale: the sale page let you pick "Split payment" but never recorded HOW it was split.
-- Everything is written through checked database functions; nothing here is writable straight from the browser.

-- ===== A0. Payment details printed on invoices (bank name, account number, account name, anything else) =====
alter table public.organizations add column if not exists payment_details text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organizations_payment_details_length') then
    alter table public.organizations add constraint organizations_payment_details_length
      check (payment_details is null or char_length(payment_details) <= 500);
  end if;
end $$;

-- ===== A1. Invoice columns =====
alter table public.invoices
  add column if not exists notes text,
  add column if not exists subtotal numeric(12,2) not null default 0,
  add column if not exists discount_amount numeric(12,2) not null default 0,
  add column if not exists tax_amount numeric(12,2) not null default 0,
  add column if not exists amount_paid numeric(12,2) not null default 0,
  add column if not exists paid_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

-- Invoices made before this change have only a total. Give them a matching subtotal, and mark old PAID ones fully paid.
update public.invoices set subtotal = total where subtotal = 0 and total > 0;
update public.invoices set amount_paid = total, paid_at = coalesce(paid_at, created_at) where status = 'PAID' and amount_paid = 0 and total > 0;

alter table public.invoices drop constraint if exists invoices_amounts_check;
alter table public.invoices add constraint invoices_amounts_check
  check (discount_amount >= 0 and tax_amount >= 0 and amount_paid >= 0 and amount_paid <= total);
alter table public.invoices drop constraint if exists invoices_notes_length;
alter table public.invoices add constraint invoices_notes_length check (notes is null or char_length(notes) <= 1000);

create table if not exists public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  position integer not null default 0,
  description text not null check (char_length(description) between 1 and 200),
  quantity numeric(12,3) not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  line_total numeric(12,2) generated always as (round(quantity * unit_price, 2)) stored
);
create index if not exists invoice_items_invoice_idx on public.invoice_items (invoice_id, position);

create table if not exists public.invoice_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  method text not null check (method in ('cash', 'card', 'transfer', 'mobile_money', 'other')),
  note text check (note is null or char_length(note) <= 200),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists invoice_payments_invoice_idx on public.invoice_payments (invoice_id, created_at);

alter table public.invoice_items enable row level security;
alter table public.invoice_payments enable row level security;
revoke insert, update, delete on public.invoice_items, public.invoice_payments from anon, authenticated;
-- Reading follows the invoice itself: whoever can see the invoice (its branch scope included) sees its lines and payments.
drop policy if exists "invoice items follow invoice" on public.invoice_items;
create policy "invoice items follow invoice" on public.invoice_items for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_id));
drop policy if exists "invoice payments follow invoice" on public.invoice_payments;
create policy "invoice payments follow invoice" on public.invoice_payments for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_id));

-- Keeps the invoice honest whichever way its status is changed.
create or replace function public.invoices_guard()
returns trigger language plpgsql as $$
begin
  if new.status = 'CANCELED' and old.status <> 'CANCELED' and old.amount_paid > 0 then
    raise exception 'An invoice that has payments cannot be cancelled';
  end if;
  if new.status = 'PAID' and old.status <> 'PAID' then
    new.amount_paid := new.total;
    new.paid_at := coalesce(new.paid_at, now());
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists invoices_guard_trg on public.invoices;
create trigger invoices_guard_trg before update on public.invoices for each row execute function public.invoices_guard();

-- ===== A2. Create an invoice (next number is picked for you) =====
create or replace function public.create_invoice(
  target_org uuid,
  target_customer uuid,
  items jsonb,
  target_due_date date default null,
  invoice_notes text default null,
  discount_amount numeric default 0,
  target_branch uuid default null,
  send_now boolean default false,
  requested_number text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  line jsonb;
  line_desc text;
  line_qty numeric;
  line_price numeric;
  sub numeric(12,2) := 0;
  disc numeric(12,2) := round(coalesce(discount_amount, 0), 2);
  tax numeric(12,2);
  rate numeric(5,2) := 0;
  seq bigint;
  number_text text;
  new_id uuid;
  pos integer := 0;
begin
  if auth.uid() is null or not public.is_org_manager(target_org) then
    raise exception 'Only owners and managers can create invoices';
  end if;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) = 0 then raise exception 'Add at least one line to the invoice'; end if;
  if jsonb_array_length(items) > 100 then raise exception 'An invoice can have at most 100 lines'; end if;
  if target_branch is not null and not (public.valid_org_branch(target_org, target_branch) and public.can_access_branch(target_org, target_branch)) then
    raise exception 'Branch is not available to you';
  end if;
  if target_customer is not null and not exists (select 1 from public.customers c where c.id = target_customer and c.organization_id = target_org) then
    raise exception 'Customer does not belong to this business';
  end if;
  for line in select * from jsonb_array_elements(items) loop
    line_desc := left(btrim(coalesce(line->>'description', '')), 200);
    line_qty := (line->>'quantity')::numeric;
    line_price := (line->>'unit_price')::numeric;
    if line_desc = '' then raise exception 'Every invoice line needs a description'; end if;
    if line_qty is null or line_qty <= 0 or line_qty > 1000000 then raise exception 'Every line needs a quantity above zero'; end if;
    if line_price is null or line_price < 0 or line_price > 1000000000 then raise exception 'Every line needs a valid price'; end if;
    sub := sub + round(line_qty * line_price, 2);
  end loop;
  if disc < 0 or disc > sub then raise exception 'The discount cannot be more than the subtotal'; end if;
  select coalesce(tax_rate, 0) into rate from public.organizations where id = target_org;
  tax := round((sub - disc) * rate / 100, 2);

  number_text := nullif(btrim(coalesce(requested_number, '')), '');
  if number_text is null then
    perform pg_advisory_xact_lock(hashtextextended('invoice-number:' || target_org::text, 0));
    select coalesce(max((substring(invoice_number from '^INV-([0-9]{1,9})$'))::bigint), 0) + 1 into seq
      from public.invoices where organization_id = target_org;
    number_text := 'INV-' || lpad(seq::text, 4, '0');
  elsif char_length(number_text) > 40 then
    raise exception 'The invoice number is too long';
  end if;

  insert into public.invoices (organization_id, branch_id, customer_id, invoice_number, status, subtotal, discount_amount, tax_amount, total, due_date, notes)
  values (target_org, target_branch, target_customer, number_text, case when send_now then 'SENT' else 'DRAFT' end,
          sub, disc, tax, sub - disc + tax, target_due_date, nullif(left(btrim(coalesce(invoice_notes, '')), 1000), ''))
  returning id into new_id;

  for line in select * from jsonb_array_elements(items) loop
    pos := pos + 1;
    insert into public.invoice_items (organization_id, invoice_id, position, description, quantity, unit_price)
    values (target_org, new_id, pos, left(btrim(line->>'description'), 200), (line->>'quantity')::numeric, (line->>'unit_price')::numeric);
  end loop;

  insert into public.audit_logs (organization_id, actor_id, action, entity_type, entity_id, metadata)
  values (target_org, auth.uid(), 'invoice.created', 'invoice', new_id, jsonb_build_object('invoice_number', number_text, 'total', sub - disc + tax));
  return new_id;
end;
$$;

-- ===== A3. Edit a draft (sent invoices are locked: cancel and re-issue instead) =====
create or replace function public.update_draft_invoice(
  target_org uuid,
  target_invoice uuid,
  target_customer uuid,
  items jsonb,
  target_due_date date default null,
  invoice_notes text default null,
  discount_amount numeric default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.invoices%rowtype;
  line jsonb;
  line_desc text;
  line_qty numeric;
  line_price numeric;
  sub numeric(12,2) := 0;
  disc numeric(12,2) := round(coalesce(discount_amount, 0), 2);
  tax numeric(12,2);
  rate numeric(5,2) := 0;
  pos integer := 0;
begin
  if auth.uid() is null or not public.is_org_manager(target_org) then
    raise exception 'Only owners and managers can edit invoices';
  end if;
  select * into inv from public.invoices where id = target_invoice and organization_id = target_org for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.status <> 'DRAFT' then raise exception 'Only a draft invoice can be edited'; end if;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) = 0 then raise exception 'Add at least one line to the invoice'; end if;
  if jsonb_array_length(items) > 100 then raise exception 'An invoice can have at most 100 lines'; end if;
  if target_customer is not null and not exists (select 1 from public.customers c where c.id = target_customer and c.organization_id = target_org) then
    raise exception 'Customer does not belong to this business';
  end if;
  for line in select * from jsonb_array_elements(items) loop
    line_desc := left(btrim(coalesce(line->>'description', '')), 200);
    line_qty := (line->>'quantity')::numeric;
    line_price := (line->>'unit_price')::numeric;
    if line_desc = '' then raise exception 'Every invoice line needs a description'; end if;
    if line_qty is null or line_qty <= 0 or line_qty > 1000000 then raise exception 'Every line needs a quantity above zero'; end if;
    if line_price is null or line_price < 0 or line_price > 1000000000 then raise exception 'Every line needs a valid price'; end if;
    sub := sub + round(line_qty * line_price, 2);
  end loop;
  if disc < 0 or disc > sub then raise exception 'The discount cannot be more than the subtotal'; end if;
  select coalesce(tax_rate, 0) into rate from public.organizations where id = target_org;
  tax := round((sub - disc) * rate / 100, 2);

  delete from public.invoice_items where invoice_id = target_invoice;
  for line in select * from jsonb_array_elements(items) loop
    pos := pos + 1;
    insert into public.invoice_items (organization_id, invoice_id, position, description, quantity, unit_price)
    values (target_org, target_invoice, pos, left(btrim(line->>'description'), 200), (line->>'quantity')::numeric, (line->>'unit_price')::numeric);
  end loop;
  update public.invoices
     set customer_id = target_customer, subtotal = sub, discount_amount = disc, tax_amount = tax, total = sub - disc + tax,
         due_date = target_due_date, notes = nullif(left(btrim(coalesce(invoice_notes, '')), 1000), '')
   where id = target_invoice;
  insert into public.audit_logs (organization_id, actor_id, action, entity_type, entity_id, metadata)
  values (target_org, auth.uid(), 'invoice.updated', 'invoice', target_invoice, jsonb_build_object('total', sub - disc + tax));
end;
$$;

-- ===== A4. Record a (part) payment against an invoice =====
create or replace function public.record_invoice_payment(
  target_org uuid,
  target_invoice uuid,
  payment_amount numeric,
  payment_method text default 'cash',
  payment_note text default null
)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.invoices%rowtype;
  amt numeric(12,2) := round(coalesce(payment_amount, 0), 2);
  method_text text := lower(coalesce(nullif(btrim(payment_method), ''), 'cash'));
  balance numeric(12,2);
begin
  if auth.uid() is null or not public.is_org_manager(target_org) then
    raise exception 'Only owners and managers can record invoice payments';
  end if;
  if method_text not in ('cash', 'card', 'transfer', 'mobile_money', 'other') then raise exception 'Unsupported payment method'; end if;
  select * into inv from public.invoices where id = target_invoice and organization_id = target_org for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.status not in ('SENT', 'OVERDUE') then raise exception 'Payments can only be recorded on a sent or overdue invoice'; end if;
  balance := inv.total - inv.amount_paid;
  if amt <= 0 then raise exception 'The payment must be more than zero'; end if;
  if amt > balance then raise exception 'That is more than the balance of % still owed', balance; end if;

  insert into public.invoice_payments (organization_id, invoice_id, amount, method, note, created_by)
  values (target_org, target_invoice, amt, method_text, nullif(left(btrim(coalesce(payment_note, '')), 200), ''), auth.uid());
  update public.invoices
     set amount_paid = amount_paid + amt,
         status = case when amount_paid + amt >= total then 'PAID' else status end,
         paid_at = case when amount_paid + amt >= total then now() else paid_at end
   where id = target_invoice;
  insert into public.audit_logs (organization_id, actor_id, action, entity_type, entity_id, metadata)
  values (target_org, auth.uid(), 'invoice.payment_recorded', 'invoice', target_invoice, jsonb_build_object('amount', amt, 'method', method_text));
  return balance - amt;
end;
$$;

revoke all on function public.create_invoice(uuid, uuid, jsonb, date, text, numeric, uuid, boolean, text) from public, anon;
revoke all on function public.update_draft_invoice(uuid, uuid, uuid, jsonb, date, text, numeric) from public, anon;
revoke all on function public.record_invoice_payment(uuid, uuid, numeric, text, text) from public, anon;
grant execute on function public.create_invoice(uuid, uuid, jsonb, date, text, numeric, uuid, boolean, text) to authenticated;
grant execute on function public.update_draft_invoice(uuid, uuid, uuid, jsonb, date, text, numeric) to authenticated;
grant execute on function public.record_invoice_payment(uuid, uuid, numeric, text, text) to authenticated;

-- ===== B1. How each sale was paid =====
create table if not exists public.sale_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  sale_id uuid not null references public.sales(id) on delete cascade,
  method text not null check (method in ('cash', 'card', 'transfer', 'mobile_money', 'credit', 'other')),
  amount numeric(12,2) not null check (amount > 0),
  created_at timestamptz not null default now()
);
create index if not exists sale_payments_sale_idx on public.sale_payments (sale_id);
alter table public.sale_payments enable row level security;
revoke insert, update, delete on public.sale_payments from anon, authenticated;
drop policy if exists "sale payments follow sale" on public.sale_payments;
create policy "sale payments follow sale" on public.sale_payments for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id));

-- Internal helper (not callable from the browser). `due` is what the customer owes: total + tax.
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
  entered numeric(12,2) := 0;
  methods text[] := '{}';
  has_credit boolean := false;
begin
  select round(total + tax_amount, 2) into due from public.sales where id = p_sale and organization_id = p_org;
  if due is null then raise exception 'Sale not found'; end if;
  if p_payments is null or jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) = 0 then
    -- One method for the whole sale (and old queued split sales that carried no amounts): record the single method.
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
    a := round((entry->>'amount')::numeric, 2);
    if a is null or a <= 0 then raise exception 'Every part of a split payment must be more than zero'; end if;
    if m = any(methods) then raise exception 'Each payment method can only be used once in a split'; end if;
    methods := methods || m;
    entered := entered + a;
    if m = 'credit' then has_credit := true; end if;
  end loop;
  if cardinality(methods) < 2 then raise exception 'A split payment needs at least two payment methods'; end if;
  if abs(entered - due) > 0.01 then raise exception 'The split adds up to % but the sale total is %', entered, due; end if;
  if has_credit and p_customer is null then raise exception 'The credit part of a split needs a registered customer'; end if;
  for entry in select * from jsonb_array_elements(p_payments) loop
    insert into public.sale_payments (organization_id, sale_id, method, amount)
    values (p_org, p_sale, lower(entry->>'method'), round((entry->>'amount')::numeric, 2));
  end loop;
end;
$$;
revoke all on function public._record_sale_payments(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;

-- ===== B2. The sale wrapper now takes the split =====
drop function if exists public.create_sale_with_operation(uuid, uuid, jsonb, uuid, text, uuid, numeric);
create or replace function public.create_sale_with_operation(
  target_org uuid,
  target_customer uuid,
  items jsonb,
  target_branch uuid,
  target_payment_method text default 'cash',
  operation_id uuid default null,
  discount_amount numeric default 0,
  target_payments jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  existing public.sale_sync_operations%rowtype;
  created_sale uuid;
  requested_operation_id uuid := operation_id;
begin
  if requested_operation_id is null then
    raise exception 'An operation id is required';
  end if;
  if auth.uid() is null or not public.is_org_member(target_org) then
    raise exception 'Not authorized for organization';
  end if;

  insert into public.sale_sync_operations(operation_id, organization_id, actor_id)
  values (requested_operation_id, target_org, auth.uid())
  on conflict (operation_id) do nothing;

  select * into existing
  from public.sale_sync_operations
  where sale_sync_operations.operation_id = requested_operation_id
  for update;
  if existing.organization_id <> target_org or existing.actor_id <> auth.uid() then
    raise exception 'Operation id belongs to another account';
  end if;
  if existing.sale_id is not null then
    return existing.sale_id;
  end if;

  created_sale := public.create_sale(
    target_org, target_customer, items, target_branch, target_payment_method,
    coalesce(discount_amount, 0)
  );
  -- Same transaction: if the split is wrong the whole sale (stock included) is rolled back.
  perform public._record_sale_payments(created_sale, target_org, target_customer, lower(coalesce(nullif(trim(target_payment_method), ''), 'cash')), target_payments);
  update public.sale_sync_operations
  set sale_id = created_sale
  where sale_sync_operations.operation_id = requested_operation_id;
  return created_sale;
end;
$$;
revoke all on function public.create_sale_with_operation(uuid, uuid, jsonb, uuid, text, uuid, numeric, jsonb) from public, anon;
grant execute on function public.create_sale_with_operation(uuid, uuid, jsonb, uuid, text, uuid, numeric, jsonb) to authenticated;

-- ===== B3. A credit part of a split counts toward what the customer owes =====
create or replace function public.get_customer_balances(target_org uuid, target_customers uuid[] default null)
returns table (customer_id uuid, total_credit numeric, total_paid numeric, balance numeric)
language sql
stable
security definer
set search_path = public
as $$
  select
    c.id as customer_id,
    coalesce(s.credit_total, 0) as total_credit,
    coalesce(p.paid_total, 0) as total_paid,
    coalesce(s.credit_total, 0) - coalesce(p.paid_total, 0) as balance
  from public.customers c
  left join (
    select customer_id,
           sum(case when payment_method = 'credit' then total + tax_amount
                    else coalesce((select sum(sp.amount) from public.sale_payments sp where sp.sale_id = sales.id and sp.method = 'credit'), 0) end) as credit_total
    from public.sales
    where organization_id = target_org and payment_method in ('credit', 'mixed') and customer_id is not null
      and (target_customers is null or customer_id = any(target_customers))
    group by customer_id
  ) s on s.customer_id = c.id
  left join (
    select customer_id, sum(amount) as paid_total
    from public.customer_payments
    where organization_id = target_org
      and (target_customers is null or customer_id = any(target_customers))
    group by customer_id
  ) p on p.customer_id = c.id
  where c.organization_id = target_org
    and (target_customers is null or c.id = any(target_customers))
    and public.is_org_member(target_org);
$$;

-- ===== B4. The daily/weekly business report uses the same credit figures as the Customers page =====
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
      select coalesce(s.credit_total, 0) - coalesce(p.paid_total, 0) as bal
        from public.customers c
        left join (select customer_id,
                           sum(case when payment_method = 'credit' then total + tax_amount
                                    else coalesce((select sum(sp.amount) from public.sale_payments sp where sp.sale_id = sales.id and sp.method = 'credit'), 0) end) as credit_total
                      from public.sales
                    where organization_id = p_org and payment_method in ('credit', 'mixed') and customer_id is not null group by customer_id) s on s.customer_id = c.id
        left join (select customer_id, sum(amount) as paid_total from public.customer_payments
                    where organization_id = p_org group by customer_id) p on p.customer_id = c.id
       where c.organization_id = p_org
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
                      from (select payment_method, count(*) c, sum(total) t from public.sales
                             where organization_id = p_org and status = 'completed' and created_at >= v_start and created_at < v_end group by payment_method) m),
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
