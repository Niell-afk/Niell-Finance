-- Allow the send-push Edge Function (service_role) to read subscriptions
-- and remove expired endpoints. Does not change authenticated-user RLS policies.
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, DELETE ON TABLE public.push_subscriptions TO service_role;
