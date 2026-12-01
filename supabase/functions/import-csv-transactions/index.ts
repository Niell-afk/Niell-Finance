import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return json({ error: "Unauthorized" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: "Server configuration incomplete" }, 500);
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user) return json({ error: "Unauthorized" }, 401);
  const userId = authData.user.id;

  let payload: unknown;
  try {
    const raw = await req.text();
    if (raw.length > 1_000_000) return json({ error: "Payload too large" }, 413);
    payload = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON payload" }, 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json({ error: "Invalid payload" }, 400);
  }

  const body = payload as { connected_account_id?: unknown; transactions?: unknown };
  const accountId = typeof body.connected_account_id === "string" ? body.connected_account_id : "";
  const transactions = body.transactions;
  if (!/^[0-9a-f-]{36}$/i.test(accountId) ||
      !Array.isArray(transactions) || transactions.length === 0 || transactions.length > 500) {
    return json({ error: "Pilih akun dan unggah 1 sampai 500 transaksi" }, 400);
  }

  const rows = [];
  for (const value of transactions) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return json({ error: "Format transaksi tidak valid" }, 400);
    }
    const item = value as Record<string, unknown>;
    const direction = item.direction;
    const amount = item.amount;
    const occurredAt = item.occurred_at;
    const externalId = item.external_transaction_id;
    if (typeof externalId !== "string" || !externalId.trim() || externalId.length > 200 ||
        typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 ||
        amount > 9999999999999999.99 ||
        !["income", "expense", "transfer"].includes(String(direction)) ||
        typeof occurredAt !== "string" || !Number.isFinite(Date.parse(occurredAt)) ||
        (item.description !== null && item.description !== undefined &&
          (typeof item.description !== "string" || item.description.length > 500)) ||
        (item.category !== null && item.category !== undefined &&
          (typeof item.category !== "string" || item.category.length > 100))) {
      return json({ error: "Ada baris transaksi dengan data tidak valid" }, 400);
    }
    rows.push({
      user_id: userId,
      connected_account_id: accountId,
      external_transaction_id: externalId.trim(),
      amount,
      currency: "IDR",
      direction,
      description: typeof item.description === "string" ? item.description : null,
      suggested_category: typeof item.category === "string" ? item.category : null,
      occurred_at: new Date(occurredAt).toISOString(),
      import_status: "pending",
    });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: account, error: accountError } = await admin
    .from("connected_accounts")
    .select("id,user_id,provider")
    .eq("id", accountId)
    .eq("user_id", userId)
    .maybeSingle();
  if (accountError) {
    console.error("CSV account lookup failed:", accountError.message);
    return json({ error: "Could not validate account" }, 500);
  }
  if (!account) return json({ error: "Akun tidak ditemukan" }, 404);

  const { data: log, error: logError } = await admin
    .from("transaction_sync_logs")
    .insert({
      user_id: userId,
      connected_account_id: accountId,
      status: "running",
      transactions_found: rows.length,
    })
    .select("id")
    .single();
  if (logError || !log) return json({ error: "Could not start import log" }, 500);

  const { data: inserted, error: insertError } = await admin
    .from("external_transactions")
    .upsert(rows, {
      onConflict: "connected_account_id,external_transaction_id",
      ignoreDuplicates: true,
    })
    .select("id");

  if (insertError) {
    console.error("CSV import failed:", insertError.message);
    await admin.from("transaction_sync_logs").update({
      status: "failed",
      error_message: "CSV transaction storage failed",
      finished_at: new Date().toISOString(),
    }).eq("id", log.id);
    return json({ error: "Could not store CSV transactions" }, 500);
  }

  const finishedAt = new Date().toISOString();
  await Promise.all([
    admin.from("transaction_sync_logs").update({
      status: "success",
      transactions_imported: inserted?.length ?? 0,
      finished_at: finishedAt,
    }).eq("id", log.id),
    admin.from("connected_accounts").update({
      last_synced_at: finishedAt,
      updated_at: finishedAt,
    }).eq("id", accountId).eq("user_id", userId),
  ]);

  return json({
    success: true,
    received: rows.length,
    inserted: inserted?.length ?? 0,
    duplicates_skipped: rows.length - (inserted?.length ?? 0),
  });
});
