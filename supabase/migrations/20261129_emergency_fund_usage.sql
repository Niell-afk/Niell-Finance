-- Niell Finance: riwayat pemakaian dana darurat
create table if not exists public.emergency_fund_activity (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount numeric(18,2) not null check (amount > 0),
  activity_date date not null default current_date,
  note text,
  created_at timestamptz not null default now()
);

alter table public.emergency_fund_activity enable row level security;

drop policy if exists "Users can view own emergency fund activity" on public.emergency_fund_activity;
create policy "Users can view own emergency fund activity"
on public.emergency_fund_activity for select
to authenticated using (auth.uid() = user_id);

drop policy if exists "Users can insert own emergency fund activity" on public.emergency_fund_activity;
create policy "Users can insert own emergency fund activity"
on public.emergency_fund_activity for insert
to authenticated with check (auth.uid() = user_id);

drop policy if exists "Users can update own emergency fund activity" on public.emergency_fund_activity;
create policy "Users can update own emergency fund activity"
on public.emergency_fund_activity for update
to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant select, insert, update on public.emergency_fund_activity to authenticated;

create or replace function public.use_emergency_fund(
  p_amount numeric,
  p_date date,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_current numeric;
  v_activity_id uuid;
begin
  if v_user_id is null then
    raise exception 'Silakan masuk terlebih dahulu.';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Nominal pemakaian harus lebih dari nol.';
  end if;
  if p_date is null then
    raise exception 'Tanggal pemakaian wajib diisi.';
  end if;

  insert into public.emergency_fund(user_id, target, current, updated_at)
  values(v_user_id, 0, 0, now())
  on conflict (user_id) do nothing;

  select current into v_current
  from public.emergency_fund
  where user_id = v_user_id
  for update;

  if coalesce(v_current, 0) < p_amount then
    raise exception 'Saldo dana darurat tidak mencukupi.';
  end if;

  update public.emergency_fund
  set current = current - p_amount,
      updated_at = now()
  where user_id = v_user_id;

  insert into public.emergency_fund_activity(user_id, amount, activity_date, note)
  values(v_user_id, p_amount, p_date, nullif(trim(p_note), ''))
  returning id into v_activity_id;

  return v_activity_id;
end;
$$;

revoke all on function public.use_emergency_fund(numeric, date, text) from public;
grant execute on function public.use_emergency_fund(numeric, date, text) to authenticated;
