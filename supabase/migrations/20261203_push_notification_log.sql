create table if not exists public.push_notification_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  notification_key text not null,
  sent_date date not null default current_date,
  created_at timestamptz not null default now(),
  unique (user_id, notification_key, sent_date)
);

alter table public.push_notification_log enable row level security;
revoke all on public.push_notification_log from anon, authenticated, public;
grant all on public.push_notification_log to service_role;
