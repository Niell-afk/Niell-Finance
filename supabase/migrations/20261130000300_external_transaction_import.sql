-- Map a connected bank/e-wallet to one Niell Finance wallet.
alter table public.connected_accounts
  add column if not exists wallet_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'connected_accounts_wallet_owner_fkey'
      and conrelid = 'public.connected_accounts'::regclass
  ) then
    alter table public.connected_accounts
      add constraint connected_accounts_wallet_owner_fkey
      foreign key (wallet_id, user_id)
      references public.wallets(id, user_id)
      on delete set null (wallet_id);
  end if;
end $$;

create or replace function public.set_connected_account_wallet(
  p_connected_account_id uuid,
  p_wallet_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Silakan masuk terlebih dahulu.';
  end if;

  if not exists (
    select 1 from public.wallets
    where id = p_wallet_id and user_id = v_user_id
  ) then
    raise exception 'Dompet tidak ditemukan.';
  end if;

  update public.connected_accounts
  set wallet_id = p_wallet_id,
      updated_at = now()
  where id = p_connected_account_id
    and user_id = v_user_id
    and status in ('pending', 'connected');

  if not found then
    raise exception 'Akun terhubung tidak ditemukan atau tidak dapat diubah.';
  end if;
end;
$$;

create or replace function public.import_external_transaction(
  p_external_transaction_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_external public.external_transactions%rowtype;
  v_wallet_id uuid;
  v_transaction_id uuid;
  v_type text;
  v_name text;
  v_category text;
  v_date date;
begin
  if v_user_id is null then
    raise exception 'Silakan masuk terlebih dahulu.';
  end if;

  select ext.*
  into v_external
  from public.external_transactions ext
  where ext.id = p_external_transaction_id
    and ext.user_id = v_user_id
  for update;

  if not found then
    raise exception 'Transaksi impor tidak ditemukan.';
  end if;

  select ca.wallet_id
  into v_wallet_id
  from public.connected_accounts ca
  where ca.id = v_external.connected_account_id
    and ca.user_id = v_user_id;

  if v_external.import_status <> 'pending' then
    raise exception 'Transaksi ini sudah diproses atau tidak dapat diimpor.';
  end if;

  if v_wallet_id is null then
    raise exception 'Pilih dompet Niell Finance untuk akun ini terlebih dahulu.';
  end if;

  if v_external.direction = 'transfer' then
    raise exception 'Transaksi transfer perlu dipasangkan dengan rekening tujuan dan belum dapat diimpor otomatis.';
  end if;

  v_type := case
    when v_external.direction = 'income' then 'income'
    when v_external.direction = 'expense' then 'expense'
    else null
  end;

  v_name := coalesce(nullif(trim(v_external.description), ''), 'Transaksi impor');
  v_category := coalesce(nullif(trim(v_external.suggested_category), ''), 'Lainnya');
  v_date := (v_external.occurred_at at time zone 'Asia/Jakarta')::date;

  select public.record_wallet_transaction(
    v_wallet_id,
    v_type,
    v_name,
    v_external.amount,
    v_date,
    v_category
  ) into v_transaction_id;

  update public.external_transactions
  set import_status = 'imported',
      transaction_id = v_transaction_id
  where id = v_external.id
    and user_id = v_user_id
    and import_status = 'pending';

  if not found then
    raise exception 'Status transaksi berubah. Silakan muat ulang.';
  end if;

  return v_transaction_id;
end;
$$;

revoke all on function public.set_connected_account_wallet(uuid, uuid) from public, anon;
grant execute on function public.set_connected_account_wallet(uuid, uuid) to authenticated;

revoke all on function public.import_external_transaction(uuid) from public, anon;
grant execute on function public.import_external_transaction(uuid) to authenticated;
