-- Niell Finance: provider transaction integration foundation
-- Safe to apply when the tables were already created manually.

create table if not exists public.connected_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in (
    'bca', 'bri', 'mandiri', 'bni', 'seabank', 'bank_jago',
    'ovo', 'shopeepay', 'linkaja', 'dana', 'gopay'
  )),
  account_type text not null check (account_type in ('bank', 'e_wallet')),
  account_label text,
  masked_identifier text,
  status text not null default 'pending'
    check (status in ('pending', 'connected', 'disconnected', 'error')),
  consent_at timestamptz,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table if not exists public.external_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  connected_account_id uuid not null,
  external_transaction_id text not null,
  amount numeric(18,2) not null check (amount > 0),
  currency text not null default 'IDR',
  direction text not null check (direction in ('income', 'expense', 'transfer')),
  description text,
  suggested_category text,
  occurred_at timestamptz not null,
  import_status text not null default 'pending'
    check (import_status in ('pending', 'imported', 'ignored', 'failed')),
  transaction_id uuid,
  created_at timestamptz not null default now(),
  constraint external_account_owner_fkey
    foreign key (connected_account_id, user_id)
    references public.connected_accounts(id, user_id) on delete cascade,
  unique (connected_account_id, external_transaction_id)
);

create table if not exists public.transaction_sync_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  connected_account_id uuid not null,
  status text not null check (status in ('running', 'success', 'failed')),
  transactions_found integer not null default 0,
  transactions_imported integer not null default 0,
  error_message text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint sync_account_owner_fkey
    foreign key (connected_account_id, user_id)
    references public.connected_accounts(id, user_id) on delete cascade
);

create index if not exists idx_connected_accounts_user
  on public.connected_accounts(user_id);
create index if not exists idx_external_transactions_user_date
  on public.external_transactions(user_id, occurred_at desc);
create index if not exists idx_external_transactions_status
  on public.external_transactions(import_status);
create index if not exists idx_sync_logs_user_date
  on public.transaction_sync_logs(user_id, started_at desc);

alter table public.connected_accounts enable row level security;
alter table public.external_transactions enable row level security;
alter table public.transaction_sync_logs enable row level security;

revoke all on public.connected_accounts from anon, authenticated;
revoke all on public.external_transactions from anon, authenticated;
revoke all on public.transaction_sync_logs from anon, authenticated;
grant select on public.connected_accounts to authenticated;
grant select on public.external_transactions to authenticated;
grant select on public.transaction_sync_logs to authenticated;

drop policy if exists "Users read own connected accounts" on public.connected_accounts;
create policy "Users read own connected accounts"
  on public.connected_accounts for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users read own external transactions" on public.external_transactions;
create policy "Users read own external transactions"
  on public.external_transactions for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users read own sync logs" on public.transaction_sync_logs;
create policy "Users read own sync logs"
  on public.transaction_sync_logs for select to authenticated
  using ((select auth.uid()) = user_id);
