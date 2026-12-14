import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { logEdgeError } from "../_shared/error-log.ts";
import { addFamily, sendFamilyInvites, updatePendingAdult, type AddFamilyInput } from "../_shared/add-family.ts";
import { inviteToHousehold } from "../_shared/household-invite.ts";
import { manageInvitation } from "../_shared/invitations.ts";
import { adminResetPassword } from "../_shared/password-reset.ts";
import { needsMfaStepUp } from "../_shared/aal.ts";
import { corsHeaders, json } from "../_shared/http.ts";


async function handle(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const publishableKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const authorization = req.headers.get("Authorization");
    if (!supabaseUrl || !publishableKey || !serviceRoleKey || !authorization) return json({ error: "Unauthorized" }, 401);

    const userClient = createClient(supabaseUrl, publishableKey, { global: { headers: { Authorization: authorization } } });
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) return json({ error: "Your session has expired. Please sign in again." }, 401);
    const adminClient = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const [{ data: profile }, { data: role }] = await Promise.all([
      adminClient.from("profiles").select("status").eq("id", user.id).single(),
      adminClient.from("user_roles").select("role").eq("user_id", user.id).eq("role", "admin").maybeSingle(),
    ]);
    if (profile?.status !== "active" || !role) return json({ error: "Administrator access is required." }, 403);
    if (await needsMfaStepUp(userClient, authorization)) return json({ error: "Complete two-factor verification before continuing." }, 403);

    const body = await req.json().catch(() => null) as { action?: string; invitationId?: string; email?: string; familyName?: string; adminName?: string; note?: string; familyId?: string; userId?: string; family?: AddFamilyInput; name?: string; phone?: string } | null;
    if (body?.action === "reset-password") return await adminResetPassword(adminClient, user.id, body.userId);
    if (body?.action === "add-family") return await addFamily(adminClient, user.id, body.family);
    if (body?.action === "send-family-invites") return await sendFamilyInvites(adminClient, user.id, body.familyId);
    if (body?.action === "update-added-adult") return await updatePendingAdult(adminClient, user.id, body);
    if (body?.action === "resend" || body?.action === "delete") {
      return await manageInvitation(adminClient, user.id, body.action, body.invitationId);
    }

    return await inviteToHousehold(adminClient, user.id, body);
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
        await logEdgeError(adminClient, "invite-family-admin", error);
      }
      return json({ error: "Something went wrong. This has been logged." }, 500);
    }
  },
};
