import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { logEdgeError } from "../_shared/error-log.ts";
import { corsHeaders, json } from "../_shared/http.ts";
import { sendPasswordReset } from "../_shared/password-reset.ts";

/**
 * "Forgot your password?" on the sign-in page. Public: the person asking is not signed in.
 *
 * It answers the same way whether or not the address belongs to an account, so the form cannot be used
 * to find out who is a member. Sending is limited per address and overall (see sendPasswordReset).
 */
async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return json({ error: "Not configured." }, 500);

  const body = await req.json().catch(() => null) as { email?: string } | null;
  const email = body?.email?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^\S+@\S+\.\S+$/.test(email)) return json({ error: "Enter the email address you use for Family Village." }, 400);

  const adminClient = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const outcome = await sendPasswordReset(adminClient, email, { byAdmin: false, limit: true });
  // Not-sent reasons stay in the logs for the co-op, never in the response.
  if (!outcome.sent && (outcome.reason === "link-failed" || outcome.reason === "email-failed")) {
    await logEdgeError(adminClient, "request-password-reset", new Error(`${outcome.reason}: ${outcome.error ?? ""}`));
  }
  return json({ ok: true });
}

export default {
  async fetch(req: Request) {
    try {
      return await handle(req);
    } catch (error) {
      const supabaseUrl = Deno.env.get("SUPABASE_URL");
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (supabaseUrl && serviceRoleKey) {
        const adminClient = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
        await logEdgeError(adminClient, "request-password-reset", error);
      }
      return json({ error: "Something went wrong. Try again in a moment." }, 500);
    }
  },
};
