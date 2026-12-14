import { json } from "./http.ts";
import type { AdminClient } from "./types.ts";
import { sendAndLog } from "./resend.ts";
import { buildAddedToHouseholdEmail, buildInviteEmail, inviteSubject } from "./invite-email.ts";
import { loadEmailBrand } from "./coop-brand.ts";
import type { SendInviteEmail } from "./invitations.ts";

export const ACCEPT_INVITE_URL = "https://family.veritasvillage.org/family-village/accept-invite";
export const PORTAL_URL = "https://family.veritasvillage.org/family-village";

export type InviteBody = { email?: string; familyName?: string; adminName?: string; note?: string; familyId?: string };

/**
 * Invite someone into a household: a brand-new household ("invite a new family"),
 * or an existing one ("invite another adult", when `familyId` is given).
 *
 * The email may already belong to an account, and what to do depends on where that
 * account stands:
 *
 *  - **In a household already** -- refuse and name it. Never move or duplicate someone.
 *    (A person with a pending invitation lands here too; the answer is Resend.)
 *  - **A real account with no household** -- typically someone whose household was
 *    deleted, or who was removed from it. The login, password and role are kept; they are
 *    attached to the household and told by email. They do not get a new password link.
 *  - **No account** -- create it and send the invitation link.
 *
 * Nothing is created until the account question is settled, so a refused invitation
 * cannot leave an empty household behind (it used to).
 */
export async function inviteToHousehold(
  adminClient: AdminClient,
  actorId: string,
  body: InviteBody | null,
  send: SendInviteEmail = sendAndLog,
): Promise<Response> {
  const email = body?.email?.trim().toLowerCase();
  let familyName = body?.familyName?.trim();
  const adminName = body?.adminName?.trim();
  const familyId = body?.familyId?.trim();
  if (!email || !/^\S+@\S+\.\S+$/.test(email) || !adminName) return json({ error: "A name and a valid email are required." }, 400);
  if (!familyId && !familyName) return json({ error: "A family name is required for a new household." }, 400);

  // The household being joined, when it already exists. Its real name wins over whatever the caller typed.
  let existingFamily: { id: string; display_name: string; last_name: string | null } | null = null;
  if (familyId) {
    const { data, error } = await adminClient.from("families").select("id,display_name,last_name").eq("id", familyId).maybeSingle();
    if (error || !data) return json({ error: "That household could not be found." }, 404);
    existingFamily = data;
    familyName = data.last_name || data.display_name;
  }

  const { data: profile } = await adminClient.from("profiles").select("id,display_name,status").eq("email", email).maybeSingle();
  const account = profile ? (await adminClient.auth.admin.getUserById(profile.id)).data.user : null;

  if (profile && account) {
    const { data: memberships } = await adminClient.from("family_members").select("family_id").eq("user_id", profile.id);
    if ((memberships ?? []).length > 0) {
      const sameHousehold = existingFamily && memberships!.some((row: { family_id: string }) => row.family_id === existingFamily!.id);
      if (sameHousehold) return json({ error: `${email} is already in the ${familyName} household.` }, 409);
      const { data: current } = await adminClient.from("families").select("display_name,last_name").eq("id", memberships![0].family_id).maybeSingle();
      const where = current ? `the ${current.last_name || current.display_name} household` : "a household";
      // Added ahead of time and never emailed: there is no invitation to resend.
      if (profile.status === "pending") return json({ error: `${email} was added to ${where} and has not been invited yet. Send the invitation from the Families tab.` }, 409);
      const pending = !account.email_confirmed_at && !account.last_sign_in_at;
      return json({
        error: pending
          ? `${email} already has an invitation waiting, for ${where}. Use Resend under Recent invitations to send it again.`
          : `${email} already has an account and belongs to ${where}. Remove them from there first if they should move.`,
      }, 409);
    }
    // A pending account (never signed in) with no household is a leftover; the normal
    // invitation path below can reissue its link, so only people who have signed in are re-attached.
    if (account.email_confirmed_at || account.last_sign_in_at) {
      return await attachExistingAccount(adminClient, actorId, { email, adminName, note: body?.note?.trim(), profileId: profile.id, status: profile.status, existingFamily, familyName }, send);
    }
  }

  return await inviteNewAccount(adminClient, actorId, { email, adminName, note: body?.note?.trim(), existingFamily, familyName: familyName! }, send);
}

/** A household for the invitation: the one named, or a fresh one. `created` says whether to clean it up on failure. */
async function resolveHousehold(adminClient: AdminClient, existing: { id: string } | null, familyName: string): Promise<{ id: string; created: boolean } | null> {
  if (existing) return { id: existing.id, created: false };
  const { data, error } = await adminClient.from("families").insert({ display_name: familyName }).select("id").single();
  if (error || !data) return null;
  return { id: data.id, created: true };
}

async function attachExistingAccount(
  adminClient: AdminClient, actorId: string,
  p: { email: string; adminName: string; note?: string; profileId: string; status: string; existingFamily: { id: string } | null; familyName?: string },
  send: SendInviteEmail,
): Promise<Response> {
  const household = await resolveHousehold(adminClient, p.existingFamily, p.familyName!);
  if (!household) return json({ error: "The household record needs administrator attention." }, 500);

  const { error: memberError } = await adminClient.from("family_members").insert({
    family_id: household.id, user_id: p.profileId, relationship: p.existingFamily ? "Household adult" : "Family administrator",
  });
  if (memberError) {
    if (household.created) await adminClient.from("families").delete().eq("id", household.id);
    return json({ error: "That person could not be added to the household. Nothing was changed." }, 500);
  }
  // Someone removed from the portal (or added ahead and never invited) is let back in by being invited.
  if (p.status === "removed" || p.status === "pending") await adminClient.from("profiles").update({ status: "active" }).eq("id", p.profileId);
  // Their parent role normally survives a household delete; make sure of it rather than assume.
  const { data: parentRole } = await adminClient.from("user_roles").select("role").eq("user_id", p.profileId).eq("role", "parent").maybeSingle();
  if (!parentRole) await adminClient.from("user_roles").insert({ user_id: p.profileId, role: "parent" });
  await adminClient.from("audit_log").insert({
    actor_user_id: actorId, action: p.existingFamily ? "family_adult_attached" : "family_admin_attached", subject_type: "family", subject_id: household.id,
    detail: { email: p.email, family_name: p.familyName, existing_account: true },
  });

  const brand = await loadEmailBrand(adminClient);
  const html = buildAddedToHouseholdEmail({ adminName: p.adminName, familyName: p.familyName!, note: p.note, signInUrl: PORTAL_URL }, brand);
  const result = await send(adminClient, {
    to: p.email, subject: `You've been added to ${p.familyName} on ${brand.name} Family Village`, html,
    kind: "invite", subjectType: "family", subjectId: household.id,
  });
  const message = `${p.email} already had an account, so they were added to the ${p.familyName} household and keep their current password. They can sign in as usual.`;
  if (!result.ok) return json({ ok: true, email: p.email, familyName: p.familyName, existingAccount: true, warning: `${message} The email telling them could not be sent: ${result.error}` });
  return json({ ok: true, email: p.email, familyName: p.familyName, existingAccount: true, message });
}

async function inviteNewAccount(
  adminClient: AdminClient, actorId: string,
  p: { email: string; adminName: string; note?: string; existingFamily: { id: string } | null; familyName: string },
  send: SendInviteEmail,
): Promise<Response> {
  // generateLink creates the auth user the same way inviteUserByEmail does,
  // but -- unlike inviteUserByEmail -- never sends an email itself. That's
  // exactly what's wanted: Supabase's own invite template is plain and
  // unbranded, so this sends its own email via Resend below instead, using
  // the same link.
  const { data: invited, error: inviteError } = await adminClient.auth.admin.generateLink({
    type: "invite", email: p.email,
    options: { redirectTo: ACCEPT_INVITE_URL, data: { display_name: p.adminName, family_name: p.familyName, invited_by: actorId, note: p.note || "" } },
  });
  if (inviteError || !invited.user) return json({ error: inviteError?.message ?? "The invitation could not be created." }, 400);
  const actionLink = invited.properties?.action_link;
  if (!actionLink) return json({ error: "The invitation was created but no link came back. Nothing was emailed." }, 500);

  // The household comes after the account, so a failed account step never leaves an empty one behind.
  const household = await resolveHousehold(adminClient, p.existingFamily, p.familyName);
  if (!household) {
    // Take back the account just created so the same email can be invited again.
    await adminClient.auth.admin.deleteUser(invited.user.id);
    return json({ error: "The household record needs administrator attention." }, 500);
  }

  const invitationId = crypto.randomUUID();
  const tokenBytes = new TextEncoder().encode(`${invitationId}:${p.email}:${actorId}`);
  const tokenHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", tokenBytes))).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  // 24 hours -- the longest Supabase Auth allows for an email link's own
  // validity (Auth > Providers > Email > Email OTP Expiration, capped at
  // 86400s server-side). Setting this column any longer would just be lying
  // about how long the link actually works.
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const setupResults = await Promise.all([
    adminClient.from("profiles").update({ display_name: p.adminName, status: "active" }).eq("id", invited.user.id),
    adminClient.from("family_members").insert({ family_id: household.id, user_id: invited.user.id, relationship: p.existingFamily ? "Household adult" : "Family administrator" }),
    adminClient.from("user_roles").insert({ user_id: invited.user.id, role: "parent" }),
    adminClient.from("invitations").insert({ id: invitationId, email: p.email, family_id: household.id, invited_by_user_id: actorId, token_hash: tokenHash, expires_at: expiresAt }),
    adminClient.from("audit_log").insert({ actor_user_id: actorId, action: p.existingFamily ? "family_adult_invited" : "family_admin_invited", subject_type: "family", subject_id: household.id, detail: { email: p.email, family_name: p.familyName } }),
  ]);
  if (setupResults.some((result) => result.error)) return json({ error: "Part of the household setup needs administrator attention. No email was sent yet." }, 500);

  const brand = await loadEmailBrand(adminClient);
  const html = buildInviteEmail({ adminName: p.adminName, familyName: p.familyName, existingHousehold: Boolean(p.existingFamily), note: p.note, actionLink }, brand);
  const emailResult = await send(adminClient, {
    to: p.email, subject: inviteSubject(brand), html, kind: "invite", subjectType: "family", subjectId: household.id,
  });
  if (!emailResult.ok) return json({ ok: true, email: p.email, familyName: p.familyName, expiresAt, warning: `The account was created, but the invite email could not be sent: ${emailResult.error}` });

  return json({ ok: true, email: p.email, familyName: p.familyName, expiresAt });
}
