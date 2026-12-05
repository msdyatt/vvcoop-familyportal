import { json } from "./http.ts";
import type { AdminClient } from "./types.ts";
import { sendAndLog } from "./resend.ts";
import { buildPasswordResetEmail } from "./invite-email.ts";
import { loadEmailBrand } from "./coop-brand.ts";
import type { SendInviteEmail } from "./invitations.ts";
import { hasAdminPermission, permissionRefusal } from "./admin-permissions.ts";

/**
 * The page that lets a person with a valid link choose a password. It is the same page invitations use,
 * because that address is already on the project's list of allowed sign-in redirects.
 */
export const RESET_REDIRECT_URL = "https://family.veritasvillage.org/family-village/accept-invite";

/** A person can be emailed this many reset links an hour from the public form. */
export const RESETS_PER_EMAIL_PER_HOUR = 3;
/** And the whole co-op this many, so the form cannot be used to flood the email service. */
export const RESETS_PER_HOUR_OVERALL = 60;

type Outcome = { sent: boolean; reason?: "no-account" | "inactive" | "rate-limited" | "link-failed" | "email-failed"; error?: string; email?: string; name?: string };

/**
 * Email one person a link to choose a new password.
 *
 * The link comes from the auth service the same way an invitation's does, and is sent through the
 * co-op's own email service so it is branded (the auth service's built-in reset email is plain and,
 * without custom SMTP, may not reach people outside the project team at all).
 *
 * `limit` is true for the public form and false for an administrator, who is signed in and accountable.
 */
export async function sendPasswordReset(
  adminClient: AdminClient,
  email: string,
  options: { byAdmin: boolean; limit: boolean; send?: SendInviteEmail },
): Promise<Outcome> {
  const send = options.send ?? sendAndLog;
  const address = email.trim().toLowerCase();
  const { data: profile } = await adminClient.from("profiles").select("id,display_name,status").eq("email", address).maybeSingle();
  if (!profile) return { sent: false, reason: "no-account" };
  if (profile.status !== "active") return { sent: false, reason: "inactive" };
  const account = (await adminClient.auth.admin.getUserById(profile.id)).data.user;
  if (!account) return { sent: false, reason: "no-account" };

  if (options.limit) {
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const [{ data: forPerson }, { data: overall }] = await Promise.all([
      adminClient.from("email_outbox").select("id").eq("kind", "password_reset").eq("recipient_email", address).gte("created_at", since).limit(RESETS_PER_EMAIL_PER_HOUR),
      adminClient.from("email_outbox").select("id").eq("kind", "password_reset").gte("created_at", since).limit(RESETS_PER_HOUR_OVERALL),
    ]);
    if ((forPerson ?? []).length >= RESETS_PER_EMAIL_PER_HOUR || (overall ?? []).length >= RESETS_PER_HOUR_OVERALL) return { sent: false, reason: "rate-limited" };
  }

  const { data: link, error: linkError } = await adminClient.auth.admin.generateLink({ type: "recovery", email: address, options: { redirectTo: RESET_REDIRECT_URL } });
  const actionLink = link?.properties?.action_link;
  if (linkError || !actionLink) return { sent: false, reason: "link-failed", error: linkError?.message };

  const brand = await loadEmailBrand(adminClient);
  const name = profile.display_name || "there";
  const result = await send(adminClient, {
    to: address, subject: `Reset your ${brand.name} Family Village password`,
    html: buildPasswordResetEmail({ name, actionLink, byAdmin: options.byAdmin }, brand),
    kind: "password_reset", subjectType: "profile", subjectId: profile.id,
  });
  if (!result.ok) return { sent: false, reason: "email-failed", error: result.error, email: address, name };
  return { sent: true, email: address, name };
}

/**
 * An administrator sending someone a reset link from the Families tab.
 *
 * Resetting an administrator's password is resetting a way into the whole admin portal, so, like removing
 * their access, it needs the board-only "Admin permissions" permission.
 */
export async function adminResetPassword(adminClient: AdminClient, actorId: string, userId: string | undefined, send?: SendInviteEmail): Promise<Response> {
  if (!userId) return json({ error: "Whose password?" }, 400);
  const { data: profile } = await adminClient.from("profiles").select("id,email,display_name").eq("id", userId).maybeSingle();
  if (!profile) return json({ error: "That person could not be found." }, 404);

  const { data: roles } = await adminClient.from("user_roles").select("role").eq("user_id", userId);
  if ((roles ?? []).some((row: { role: string }) => row.role === "admin") && !(await hasAdminPermission(adminClient, actorId, "manage_permissions"))) {
    return json({ error: permissionRefusal("manage_permissions") }, 403);
  }

  const outcome = await sendPasswordReset(adminClient, profile.email, { byAdmin: true, limit: false, send });
  await adminClient.from("audit_log").insert({
    actor_user_id: actorId, action: "password_reset_sent", subject_type: "profile", subject_id: userId,
    detail: { email: profile.email, sent: outcome.sent, reason: outcome.reason ?? null },
  });
  if (outcome.sent) return json({ ok: true, email: profile.email, message: `A password reset link was emailed to ${profile.email}. It works once and expires in 24 hours.` });
  if (outcome.reason === "inactive") return json({ error: "That account has been removed, so it cannot sign in." }, 409);
  if (outcome.reason === "email-failed") return json({ error: `The link was created but the email could not be sent: ${outcome.error ?? "unknown error"}` }, 502);
  return json({ error: outcome.error ?? "The reset link could not be created." }, 400);
}
