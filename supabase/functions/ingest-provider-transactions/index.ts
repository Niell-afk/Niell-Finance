import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const allowedProviders = new Set([
  "bri", "dana", "ovo",
  "bca", "mandiri", "bni", "seabank", "bank_jago",
  "shopeepay", "linkaja", "gopay",
]);

type IncomingTransaction = {
  id: string;
  amount: number;
  direction: "income" | "expense" | "transfer";
  occurred_at: string;
  description?: string | null;
  currency?: string;
  category?: string | null;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const aa = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

function validTransaction(value: unknown): value is IncomingTransaction {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const optionalText = (v: unknown, max: number) =>
    v === undefined || v === null || (typeof v === "string" && v.length <= max);

  return typeof item.id === "string" &&
    item.id.trim().length > 0 && item.id.length <= 200 &&
    typeof item.amount === "number" &&
    Number.isFinite(item.amount) && item.amount > 0 &&
    item.amount <= 9999999999999999.99 &&
    ["income", "expense", "transfer"].includes(String(item.direction)) &&
    typeof item.occurred_at === "string" &&
    Number.isFinite(Date.parse(item.occurred_at)) &&
    optionalText(item.description, 500) &&
    optionalText(item.category, 100) &&
    (item.currency === undefined ||
      (typeof item.currency === "string" && /^[A-Za-z]{3}$/.test(item.currency)));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const expectedSecret = Deno.env.get("PROVIDER_INGEST_SECRET");
  const suppliedSecret = req.headers.get("x-provider-ingest-secret") ?? "";
  if (!expectedSecret || !suppliedSecret ||
      !(await constantTimeEqual(suppliedSecret, expectedSecret))) {
    return json({ error: "Unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: "Server configuration incomplete" }, 500);
  }

  let payload: unknown;

  try {
    const raw = await req.text();
    if (raw.length > 1_000_000) return json({ error: "Payload too large" }, 413);
    payload = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON payload" }, 400);
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json({ error: "Invalid JSON payload" }, 400);
  }

  const body = payload as {
    provider?: unknown;
    connected_account_id?: unknown;
    transactions?: unknown;
  };
  const provider = typeof body.provider === "string" ? body.provider : "";
  const accountId = typeof body.connected_account_id === "string"
    ? body.connected_account_id
    : "";
  const transactions = body.transactions;

  if (!allowedProviders.has(provider) ||
      !/^[0-9a-f-]{36}$/i.test(accountId) ||
      !Array.isArray(transactions) ||
      transactions.length === 0 || transactions.length > 500 ||
      !transactions.every(validTransaction)) {
    return json({ error: "Invalid provider, account, or transaction batch" }, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: account, error: accountError } = await supabase
    .from("connected_accounts")
    .select("id,user_id,provider,status")
    .eq("id", accountId)
    .maybeSingle();

  if (accountError) {
    console.error("Account lookup failed:", accountError.message);
    return json({ error: "Could not validate connected account" }, 500);
  }
  if (!account || account.provider !== provider || account.status !== "connected") {
    return json({ error: "Connected account not found, mismatched, or inactive" }, 404);
  }

  const startedAt = new Date().toISOString();
  const { data: log, error: logError } = await supabase
    .from("transaction_sync_logs")
    .insert({
      user_id: account.user_id,
      connected_account_id: account.id,
      status: "running",
      transactions_found: transactions.length,
    })
    .select("id")
    .single();

  if (logError || !log) {
    console.error("Could not create sync log:", logError?.message);
    return json({ error: "Could not start sync log" }, 500);
  }

  const rows = transactions.map((item) => ({
    user_id: account.user_id,
    connected_account_id: account.id,
    external_transaction_id: item.id,
    amount: item.amount,
    currency: (item.currency ?? "IDR").slice(0, 3).toUpperCase(),
    direction: item.direction,
    description: item.description?.slice(0, 500) ?? null,
    suggested_category: item.category?.slice(0, 100) ?? null,
    occurred_at: new Date(item.occurred_at).toISOString(),
    import_status: "pending",
  }));

  const { data: inserted, error: insertError } = await supabase
    .from("external_transactions")
    .upsert(rows, {
      onConflict: "connected_account_id,external_transaction_id",
      ignoreDuplicates: true,
    })
    .select("id");

  if (insertError) {
    console.error("Transaction ingestion failed:", insertError.message);
    await supabase.from("transaction_sync_logs").update({
      status: "failed",
      error_message: "Transaction storage failed",
      finished_at: new Date().toISOString(),
    }).eq("id", log.id);

    return json({ error: "Could not store provider transactions" }, 500);
  }

  const importedCount = inserted?.length ?? 0;
  const finishedAt = new Date().toISOString();

  await Promise.all([
    supabase.from("transaction_sync_logs").update({
      status: "success",
      transactions_imported: importedCount,
      finished_at: finishedAt,
    }).eq("id", log.id),
    supabase.from("connected_accounts").update({
      last_synced_at: finishedAt,
      updated_at: finishedAt,
    }).eq("id", account.id),
  ]);

  return json({
    success: true,
    provider,
    received: transactions.length,
    inserted: importedCount,
    duplicates_skipped: transactions.length - importedCount,
    sync_log_id: log.id,
    started_at: startedAt,
    finished_at: finishedAt,
  });
});
