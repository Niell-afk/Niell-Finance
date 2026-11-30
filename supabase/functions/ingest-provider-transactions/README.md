# Niell Finance provider transaction ingestion

This endpoint is the server-side intake layer for normalized transactions from approved provider adapters.

## Important boundary

This function does **not** log in to BRI, DANA, OVO, or any other provider. It only accepts normalized transaction batches from a trusted server-side adapter after that adapter has obtained data through an officially authorized API. Provider API access, customer consent, partner approval, and provider-specific OAuth/signature handling must be implemented separately.

Never collect bank passwords, PINs, or OTPs. Never put provider secrets in browser code or this public repository.

## Required Supabase secret

Set a long random value as the Edge Function secret:

- `PROVIDER_INGEST_SECRET`

Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the Edge Function environment. Do not expose the service-role key.

## Deploy

From the repository root, after installing and authenticating the Supabase CLI and linking the correct project:

```sh
supabase secrets set PROVIDER_INGEST_SECRET="<long-random-secret>"
supabase functions deploy ingest-provider-transactions
```

The function has JWT verification disabled because it is server-to-server. It independently requires the `x-provider-ingest-secret` header. Do not call it directly from the public browser app.

## Request contract

POST to `/functions/v1/ingest-provider-transactions` with:

Header:
```
Content-Type: application/json
x-provider-ingest-secret: <PROVIDER_INGEST_SECRET>
```

Body:
```json
{
  "provider": "bri",
  "connected_account_id": "00000000-0000-0000-0000-000000000000",
  "transactions": [
    {
      "id": "provider-unique-transaction-id",
      "amount": 125000,
      "direction": "expense",
      "occurred_at": "2026-11-30T08:30:00+07:00",
      "description": "Example transaction",
      "currency": "IDR",
      "category": "Food"
    }
  ]
}
```

Supported provider identifiers are `bca`, `bri`, `mandiri`, `bni`, `seabank`, `bank_jago`, `ovo`, `shopeepay`, `linkaja`, `dana`, and `gopay`. Listing a provider here does not mean its API connector is implemented or approved.

## Behavior

- Requires a matching `connected_accounts` record with status `connected`.
- Checks that the account's provider matches the request.
- Accepts batches of 1–500 transactions.
- Validates positive amounts, directions, IDs, and timestamps.
- Uses the provider transaction ID plus connected account as the idempotency key.
- Writes raw normalized records to `external_transactions` with `import_status = pending`.
- Writes a `transaction_sync_logs` record and updates `last_synced_at`.
- Does not write to the existing `transactions` table. Import/reconciliation into the app's ledger is a separate step and must be mapped to the actual ledger schema.

## Response

The response reports received count, inserted count, and duplicate count. Existing duplicate IDs are skipped instead of being inserted again.


## Import into the existing wallet ledger

The migration `20261130000300_external_transaction_import.sql` adds a wallet mapping to each connected account and two authenticated RPC functions:

- `set_connected_account_wallet(p_connected_account_id, p_wallet_id)`: maps the connected account to one wallet owned by the signed-in user.
- `import_external_transaction(p_external_transaction_id)`: imports one pending income/expense by calling the existing `record_wallet_transaction` RPC, then marks the external row imported and stores the resulting transaction ID.

The import is transactional and rejects repeat imports. Transfers are deliberately not imported yet because they need a verified source/destination pairing; treating a transfer as ordinary income or expense would corrupt balances.

Run the new SQL migrations in order after the initial integration tables exist. Test with a separate account and a small sample before using real financial records.
