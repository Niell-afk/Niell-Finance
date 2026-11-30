-- Allow signed-in users to register an account connection request.
-- Users may only create pending records. Only trusted backend code can mark them connected.
grant insert on public.connected_accounts to authenticated;

drop policy if exists "Users create pending connected accounts" on public.connected_accounts;
create policy "Users create pending connected accounts"
  on public.connected_accounts
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and status = 'pending'
    and consent_at is not null
  );
