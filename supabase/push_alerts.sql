-- Push alerts: each approved user's browser subscriptions, and a log so each alert is sent once.
-- Run once in the Supabase SQL editor. Safe to re-run.

create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;

drop policy if exists "own subscriptions read" on public.push_subscriptions;
create policy "own subscriptions read" on public.push_subscriptions
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "own subscriptions insert" on public.push_subscriptions;
create policy "own subscriptions insert" on public.push_subscriptions
  for insert to authenticated with check (
    user_id = auth.uid()
    and exists (select 1 from public.app_users where app_users.user_id = auth.uid() and app_users.approved = true)
  );

drop policy if exists "own subscriptions update" on public.push_subscriptions;
create policy "own subscriptions update" on public.push_subscriptions
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "own subscriptions delete" on public.push_subscriptions;
create policy "own subscriptions delete" on public.push_subscriptions
  for delete to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- Written only by the server (service role); no browser access.
create table if not exists public.push_alerts_sent (
  alert_key text primary key,
  sent_at timestamptz not null default now(),
  recipients integer not null default 0
);
alter table public.push_alerts_sent enable row level security;
