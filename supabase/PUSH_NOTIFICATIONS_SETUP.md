# Setup push notification My Finance

## Edge Function secrets

Set these secrets in Supabase Dashboard → Edge Functions → Secrets:

- `VAPID_PUBLIC_KEY`: `BDMdqPYkN-tIGuEfLZlDVvSpBl0xnwpqUQuPTfDFa8WUHD4LnIXBekiqmghpJqV5I4-wCcNrwNuSYkbkEAHm4MY`
- `VAPID_PRIVATE_KEY`: private key supplied by the project owner outside GitHub
- `VAPID_SUBJECT`: `https://niell-afk.github.io/Niell-Finance/`

Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions.

Deploy the function as `send-push` with JWT verification enabled. A GitHub Actions workflow is included; add a repository secret named `SUPABASE_ACCESS_TOKEN` using a Supabase Personal Access Token. The workflow deploys this function whenever its source changes on `main`, and can also be started manually from GitHub → Actions. The function accepts the user's access token for test sends and the service-role token for scheduled daily sends.

## Database migration

Run `supabase/migrations/20261203_push_notification_log.sql` in Supabase SQL Editor.

## Daily schedule (08:00 WIB)

After deploying the function and setting secrets, run this once in SQL Editor. It stores the URL and service-role key in Supabase Vault, not in the app or repository:

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret(
  'https://wdgvxaicqcjsmtgwiehz.supabase.co/functions/v1/send-push',
  'niell_push_function_url'
);

select vault.create_secret(
  '<SERVICE_ROLE_KEY>',
  'niell_push_service_role_key'
);

select cron.schedule(
  'niell-finance-daily-push',
  '0 1 * * *',
  $$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'niell_push_function_url'),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'niell_push_service_role_key')
      ),
      body := '{"action":"daily"}'::jsonb
    );
  $$
);
```

The schedule runs at 01:00 UTC (08:00 WIB). Do not put the service-role key in GitHub, the frontend, or chat. If the schedule already exists, do not create a duplicate.

## Test

Log in to My Finance, open Settings → Device notifications, and turn the switch on. The app saves the device subscription and calls the function to send a test notification. A successful test confirms browser permission, service worker, subscription storage, and server-side delivery.
