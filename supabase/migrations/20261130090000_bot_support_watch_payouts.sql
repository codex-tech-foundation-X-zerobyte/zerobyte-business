-- Telegram bots, round 2: the downtime watcher's memory, the support queue report, new-support-message alerts and the
-- payout queue report. Everything here is callable only with the server key (never from a browser).

-- 1. What the watcher remembers between runs (is GitHub already known to be down? where did the support alerts stop?).
create table if not exists public.platform_watch_state (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.platform_watch_state enable row level security;
revoke all on public.platform_watch_state from public, anon, authenticated;
grant select, insert, update, delete on public.platform_watch_state to service_role;

-- 2. Support queue for the Support bot's "Support queue" button. Business names and waiting times only, no message text.
create or replace function public.platform_bot_support_queue()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'open', (select count(*) from public.support_conversations where status = 'open'),
    'waiting_total', (select count(*) from public.support_conversations where status = 'open' and waiting_since is not null),
    'waiting_24h', (select count(*) from public.support_conversations where status = 'open' and waiting_since is not null and waiting_since < now() - interval '24 hours'),
    'waiting', coalesce((
      select jsonb_agg(row_to_json(x)) from (
        select o.name as business,
               floor(extract(epoch from (now() - c.waiting_since)) / 3600)::int as hours,
               floor(extract(epoch from (now() - c.waiting_since)) / 60)::int as minutes,
               coalesce(c.priority::text, 'normal') as priority
        from public.support_conversations c
        join public.organizations o on o.id = c.organization_id
        where c.status = 'open' and c.waiting_since is not null
        order by c.waiting_since asc
        limit 8
      ) x
    ), '[]'::jsonb)
  );
$$;
revoke all on function public.platform_bot_support_queue() from public, anon, authenticated;
grant execute on function public.platform_bot_support_queue() to service_role;

-- 3. New customer messages in a time window, one row per conversation (the watcher turns each into one Telegram notice).
create or replace function public.platform_watch_support_new(p_since timestamptz, p_until timestamptz default now())
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(row_to_json(x)), '[]'::jsonb) from (
    select o.name as business,
           count(*)::int as messages,
           not exists (
             select 1 from public.support_messages older
             where older.conversation_id = m.conversation_id and older.created_at <= p_since
           ) as first
    from public.support_messages m
    join public.support_conversations c on c.id = m.conversation_id
    join public.organizations o on o.id = c.organization_id
    where m.sender_role = 'customer' and m.created_at > p_since and m.created_at <= p_until
    group by m.conversation_id, o.name
    order by max(m.created_at)
    limit 20
  ) x;
$$;
revoke all on function public.platform_watch_support_new(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.platform_watch_support_new(timestamptz, timestamptz) to service_role;

-- 4. Promoter payouts waiting for a decision, for the Payouts button.
create or replace function public.platform_bot_payouts()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'review_count', count(*) filter (where status = 'review'),
    'review_kobo', coalesce(sum(amount_kobo) filter (where status = 'review'), 0),
    'approved_count', count(*) filter (where status = 'approved'),
    'approved_kobo', coalesce(sum(amount_kobo) filter (where status = 'approved'), 0),
    'oldest_review_at', min(requested_at) filter (where status = 'review')
  ) from public.promoter_payout_requests where status in ('review', 'approved');
$$;
revoke all on function public.platform_bot_payouts() from public, anon, authenticated;
grant execute on function public.platform_bot_payouts() to service_role;

notify pgrst, 'reload schema';
