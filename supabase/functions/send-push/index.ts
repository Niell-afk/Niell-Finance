import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY") || "";
const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY") || "";
const vapidSubject = Deno.env.get("VAPID_SUBJECT") || "https://niell-afk.github.io/Niell-Finance/";

async function rest(path: string, init: RequestInit = {}) {
  const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  if (!response.ok) throw new Error(`Database request failed (${response.status}): ${(await response.text()).slice(0, 500)}`);
  if (response.status === 204) return null;
  const responseText = await response.text();
  return responseText ? JSON.parse(responseText) : null;
}

function jakartaDate() {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const v = Object.fromEntries(p.map((x) => [x.type, x.value]));
  return { date: `${v.year}-${v.month}-${v.day}`, month: `${v.year}-${v.month}` };
}

function daysUntil(date: string, today: string) {
  return Math.ceil((new Date(`${date}T00:00:00Z`).getTime() - new Date(`${today}T00:00:00Z`).getTime()) / 86400000);
}

async function sendToUser(userId: string, payload: { title: string; body: string; tag: string }) {
  const query = new URLSearchParams({ select: "endpoint,p256dh,auth", user_id: `eq.${userId}` });
  const subscriptions = await rest(`push_subscriptions?${query}`);
  let sent = 0;
  for (const item of subscriptions || []) {
    try {
      await webpush.sendNotification(
        { endpoint: item.endpoint, keys: { p256dh: item.p256dh, auth: item.auth } },
        JSON.stringify({ ...payload, url: "./?source=notification", icon: "./favicon.svg" }),
        { TTL: 3600 },
      );
      sent++;
    } catch (error) {
      const status = Number((error as { statusCode?: number })?.statusCode || 0);
      if (status === 404 || status === 410) {
        const remove = new URLSearchParams({ user_id: `eq.${userId}`, endpoint: `eq.${item.endpoint}` });
        await rest(`push_subscriptions?${remove}`, { method: "DELETE" });
      } else {
        console.error("Push delivery failed:", status, String(error));
      }
    }
  }
  return sent;
}

async function sendOnce(userId: string, key: string, date: string, payload: { title: string; body: string }) {
  const query = new URLSearchParams({ select: "id", user_id: `eq.${userId}`, notification_key: `eq.${key}`, limit: "1" });
  const existing = await rest(`push_notification_log?${query}`);
  if (existing?.length) return 0;
  const delivered = await sendToUser(userId, { ...payload, tag: `niell-${key}` });
  if (delivered > 0) {
    try {
      await rest("push_notification_log", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ user_id: userId, notification_key: key, sent_date: date }),
      });
    } catch (error) {
      console.error("Could not save push deduplication log:", error);
    }
  }
  return delivered;
}

async function runDailyReminders() {
  const today = jakartaDate();
  const firstDay = `${today.month}-01`;
  let page = 1, usersSeen = 0, delivered = 0;
  while (true) {
    const response = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=500`, {
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
    });
    if (!response.ok) throw new Error(`Could not list users: HTTP ${response.status}`);
    const result = await response.json();
    const users = result.users || [];
    usersSeen += users.length;

    for (const account of users) {
      const userId = account.id;
      const meta = account.user_metadata || {};
      const prefs = { bills: true, goals: true, debts: true, budget: true, ...(meta.notification_preferences || {}) };
      const notifications: Array<{ key: string; title: string; body: string }> = [];

      if (prefs.bills && Array.isArray(meta.recurring_transactions)) {
        for (const item of meta.recurring_transactions) {
          if (item?.type === "expense" && String(item.category || "").toLowerCase() === "tagihan"
              && item.last_month !== today.month) {
            notifications.push({ key: `bill-${today.month}-${item.id}`, title: "Pengingat tagihan",
              body: `${item.name || "Tagihan"} belum dicatat bulan ini · Rp ${Number(item.amount || 0).toLocaleString("id-ID")}` });
          }
        }
      }

      if (prefs.goals) {
        const q = new URLSearchParams({ select: "id,name,target_amount,current_amount", user_id: `eq.${userId}` });
        const goals = await rest(`savings_goals?${q}`);
        for (const goal of goals || []) {
          if (Number(goal.target_amount) > 0 && Number(goal.current_amount) >= Number(goal.target_amount)) {
            notifications.push({ key: `goal-${goal.id}`, title: "Target tercapai",
              body: `${goal.name || "Target tabungan"} sudah mencapai target.` });
          }
        }
      }

      if (prefs.debts && Array.isArray(meta.debt_records)) {
        for (const debt of meta.debt_records) {
          if (debt?.kind !== "debt" || Number(debt.remaining) <= 0 || !debt.due) continue;
          const days = daysUntil(String(debt.due), today.date);
          if (days <= 7) {
            const timing = days < 0 ? `terlambat ${Math.abs(days)} hari`
              : days === 0 ? "jatuh tempo hari ini" : `jatuh tempo ${days} hari lagi`;
            notifications.push({ key: `debt-${debt.id}-${debt.due}`, title: "Pengingat jatuh tempo",
              body: `${debt.title || "Utang"} ${timing}.` });
          }
        }
      }

      if (prefs.budget && Array.isArray(meta.category_budgets) && meta.category_budgets.length) {
        const q = new URLSearchParams({
          select: "category,amount", user_id: `eq.${userId}`, type: "eq.expense",
          and: `(date.gte.${firstDay},date.lte.${today.date})`,
        });
        const expenses = await rest(`transactions?${q}`);
        for (const budget of meta.category_budgets) {
          const limit = Number(budget.limit || 0);
          if (!budget.category || limit <= 0) continue;
          const spent = (expenses || []).filter((row) => (row.category || "Lainnya") === budget.category)
            .reduce((sum, row) => sum + Number(row.amount || 0), 0);
          const percent = spent / limit * 100;
          if (percent >= 80) {
            const status = percent > 100 ? "over" : "near";
            notifications.push({ key: `budget-${today.month}-${String(budget.category).toLowerCase()}-${status}`,
              title: "Batas pengeluaran",
              body: `${budget.category}: Rp ${spent.toLocaleString("id-ID")} dari Rp ${limit.toLocaleString("id-ID")} (${percent.toFixed(0)}%).` });
          }
        }
      }

      for (const item of notifications) delivered += await sendOnce(userId, item.key, today.date, item);
    }
    if (users.length < 500) break;
    page++;
  }
  return { usersSeen, delivered, date: today.date };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    if (!supabaseUrl || !anonKey || !serviceRoleKey || !vapidPublicKey || !vapidPrivateKey) {
      return json({ error: "Konfigurasi server push belum lengkap. Periksa Edge Function Secrets." }, 503);
    }
    webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
    const authorization = req.headers.get("Authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : authorization;
    const payload = await req.json().catch(() => ({}));

    if (token === serviceRoleKey && payload.action === "daily") {
      return json({ ok: true, ...(await runDailyReminders()) });
    }
    if (!authorization) return json({ error: "Sesi tidak ditemukan." }, 401);

    const authResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: authorization },
    });
    if (!authResponse.ok) return json({ error: "Sesi login tidak valid." }, 401);
    const account = await authResponse.json();
    if (payload.action === "status") {
      const q = new URLSearchParams({ select: "endpoint", user_id: `eq.${account.id}` });
      const subscriptions = await rest(`push_subscriptions?${q}`);
      return json({ ok: true, registered: (subscriptions || []).length > 0 });
    }
    if (payload.action !== "test") return json({ error: "Aksi tidak dikenal." }, 400);

    const sent = await sendToUser(account.id, {
      title: "My Finance", body: "Notifikasi perangkat berhasil diaktifkan.", tag: `niell-test-${Date.now()}`,
    });
    if (!sent) return json({ error: "Belum ada perangkat terdaftar atau pengiriman gagal." }, 404);
    return json({ ok: true, delivered: sent });
  } catch (error) {
    console.error("send-push error:", error);
    return json({ error: String((error as Error)?.message || error) }, 500);
  }
});
