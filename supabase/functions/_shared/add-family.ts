import { json } from "./http.ts";
import type { AdminClient } from "./types.ts";
import { sendAndLog } from "./resend.ts";
import { buildAddedToHouseholdEmail, buildInviteEmail, inviteSubject } from "./invite-email.ts";
import { loadEmailBrand } from "./coop-brand.ts";
import { ACCEPT_INVITE_URL, PORTAL_URL } from "./household-invite.ts";
import type { SendInviteEmail } from "./invitations.ts";

/**
 * Households entered ahead of time. The administrator records a family and everyone in it,
 * nothing is emailed, and the invitations go out later.
 *
 * An adult added this way is a real login that has never been used, with their profile left
 * at `pending`. Everything that emails or notifies families only reaches `active` profiles,
 * so they stay quiet until invited; sending the invitation is what makes them active.
 */

const GRADES = ["Pre-K", "K", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"];
const EMAIL = /^\S+@\S+\.\S+$/;

export type AddFamilyInput = {
  familyName?: string;
  adults?: { name?: string; email?: string; phone?: string; emergencyName?: string; emergencyPhone?: string }[];
  children?: { firstName?: string; lastName?: string; birthdate?: string; grade?: string }[];
};

type Adult = { name: string; email: string; phone: string | null; emergencyName: string | null; emergencyPhone: string | null };
type Child = { firstName: string; lastName: string | null; birthdate: string | null; grade: string | null };
type Checked = { familyName: string; adults: Adult[]; children: Child[] };

const text = (value: unknown, max = 120) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) && date.getTime() <= Date.now();
}

/** The household as it will be written, or the first thing wrong with it. */
export function checkFamily(input: AddFamilyInput | undefined): Checked | { error: string } {
  const familyName = text(input?.familyName);
  if (!familyName) return { error: "A family name is required." };
  const rawAdults = Array.isArray(input?.adults) ? input!.adults : [];
  const rawChildren = Array.isArray(input?.children) ? input!.children : [];
  if (!rawAdults.length) return { error: "Add at least one adult with an email address." };
  if (rawAdults.length > 6 || rawChildren.length > 16) return { error: "That is more people than one household can take at once." };

  const adults: Adult[] = [];
  const seen = new Set<string>();
  for (const raw of rawAdults) {
    const name = text(raw?.name), email = text(raw?.email, 254).toLowerCase();
    if (!name) return { error: "Every adult needs a name." };
    if (!EMAIL.test(email)) return { error: `${name} needs a valid email address.` };
    if (seen.has(email)) return { error: `${email} is entered twice. Each adult needs their own address.` };
    seen.add(email);
    adults.push({ name, email, phone: text(raw.phone, 40) || null, emergencyName: text(raw.emergencyName) || null, emergencyPhone: text(raw.emergencyPhone, 40) || null });
  }

  const children: Child[] = [];
  for (const raw of rawChildren) {
    const firstName = text(raw?.firstName), birthdate = text(raw?.birthdate), grade = text(raw?.grade);
    if (!firstName) return { error: "Every child needs a first name." };
    if (birthdate && !isDate(birthdate)) return { error: `${firstName}'s birthdate is not a date.` };
    if (grade && !GRADES.includes(grade)) return { error: `${firstName}'s grade must be Pre-K, K or 1 to 12.` };
    children.push({ firstName, lastName: text(raw.lastName) || null, birthdate: birthdate || null, grade: grade || null });
  }
  return { familyName, adults, children };
}

/** The household an account already belongs to, in words, or null. */
async function householdOf(adminClient: AdminClient, userId: string): Promise<string | null> {
  const { data: memberships } = await adminClient.from("family_members").select("family_id").eq("user_id", userId);
  if (!(memberships ?? []).length) return null;
  const { data } = await adminClient.from("families").select("display_name,last_name").eq("id", memberships![0].family_id).maybeSingle();
  return data ? `the ${data.last_name || data.display_name} household` : "a household";
}

/** Creates a household, its adults' logins and its children. Sends nothing. All of it, or none of it. */
export async function addFamily(adminClient: AdminClient, actorId: string, input: AddFamilyInput | undefined): Promise<Response> {
  const family = checkFamily(input);
  if ("error" in family) return json({ error: family.error }, 400);

  // Settle every address before writing anything.
  const existing = new Map<string, { id: string; status: string }>();
  for (const adult of family.adults) {
    const { data: profile } = await adminClient.from("profiles").select("id,status").eq("email", adult.email).maybeSingle();
    if (!profile) continue;
    const where = await householdOf(adminClient, profile.id);
    if (where) return json({ error: `${adult.email} already belongs to ${where}.` }, 409);
    if (profile.status === "suspended") return json({ error: `${adult.email} belongs to a suspended account, so they cannot be added.` }, 409);
    existing.set(adult.email, { id: profile.id, status: profile.status });
  }

  const createdUsers: string[] = [];
  const restored: { id: string; email: string }[] = [];
  let familyId: string | null = null;
  const undo = async (error: string) => {
    for (const { id } of restored) await adminClient.from("profiles").update({ status: "removed" }).eq("id", id);
    if (familyId) await adminClient.from("families").delete().eq("id", familyId);
    for (const id of createdUsers) await adminClient.auth.admin.deleteUser(id);
    return json({ error: `${error} Nothing was added.` }, 500);
  };

  const { data: household, error: familyError } = await adminClient.from("families")
    .insert({ display_name: family.familyName, last_name: family.familyName }).select("id").single();
  if (familyError || !household) return await undo("The household could not be created.");
  familyId = household.id as string;

  const attached: string[] = [];
  for (const [index, adult] of family.adults.entries()) {
    const account = existing.get(adult.email);
    let userId = account?.id;
    const isNew = !userId;
    if (!userId) {
      // createUser never emails anyone; the address is confirmed when they use their invitation.
      const { data, error } = await adminClient.auth.admin.createUser({ email: adult.email, email_confirm: false, user_metadata: { display_name: adult.name, added_by: actorId } });
      if (error || !data.user) return await undo(`The account for ${adult.email} could not be created${error ? `: ${error.message}` : ""}.`);
      userId = data.user.id;
      createdUsers.push(userId);
    } else if (account!.status === "active") {
      attached.push(adult.email);
    }

    // Details already on an existing account are theirs; only blanks are filled in.
    const { data: current } = await adminClient.from("profiles").select("display_name,phone,emergency_contact_name,emergency_contact_phone").eq("id", userId).maybeSingle();
    const details: Record<string, string> = {};
    const fill = (column: "display_name" | "phone" | "emergency_contact_name" | "emergency_contact_phone", value: string | null) => {
      if (value && (isNew || !current?.[column])) details[column] = value;
    };
    fill("display_name", adult.name);
    fill("phone", adult.phone);
    fill("emergency_contact_name", adult.emergencyName);
    fill("emergency_contact_phone", adult.emergencyPhone);
    if (Object.keys(details).length) {
      const { error } = await adminClient.from("profiles").update(details).eq("id", userId);
      if (error) return await undo(`${adult.name}'s details could not be saved.`);
    }

    // Someone removed earlier comes back the same way a new person arrives: quiet until invited.
    if (account?.status === "removed") {
      const { error } = await adminClient.from("profiles").update({ status: "pending" }).eq("id", userId);
      if (error) return await undo(`${adult.name}'s account could not be restored.`);
      restored.push({ id: userId, email: adult.email });
    }

    const { error: memberError } = await adminClient.from("family_members").insert({ family_id: familyId, user_id: userId, relationship: index === 0 ? "Family administrator" : "Household adult" });
    if (memberError) return await undo(`${adult.name} could not be added to the household.`);
    const { data: parentRole } = await adminClient.from("user_roles").select("role").eq("user_id", userId).eq("role", "parent").maybeSingle();
    if (!parentRole) {
      const { error } = await adminClient.from("user_roles").insert({ user_id: userId, role: "parent" });
      if (error) return await undo(`${adult.name} could not be given parent access.`);
    }
  }

  for (const child of family.children) {
    const { error } = await adminClient.from("children").insert({
      family_id: familyId,
      first_name: child.firstName,
      last_name: child.lastName,
      last_name_override: Boolean(child.lastName && child.lastName !== family.familyName),
      birthdate: child.birthdate,
      // A grade that was typed in is kept as typed; without one it follows the birthdate.
      ...(child.grade ? { age_band: child.grade, age_band_override: true } : {}),
    });
    if (error) return await undo(`${child.firstName} could not be added.`);
  }

  await adminClient.from("audit_log").insert({
    actor_user_id: actorId, action: "family_added", subject_type: "family", subject_id: familyId,
    detail: { family_name: family.familyName, adults: family.adults.length, children: family.children.length },
  });
  return json({ ok: true, familyId, familyName: family.familyName, attached, restored: restored.map((person) => person.email) });
}

/** Emails the invitation to each adult in the household who has not had one. */
export async function sendFamilyInvites(
  adminClient: AdminClient, actorId: string, familyId: string | undefined,
  send: SendInviteEmail = sendAndLog,
  pause: () => Promise<unknown> = () => new Promise((resolve) => setTimeout(resolve, 600)),
): Promise<Response> {
  if (!familyId) return json({ error: "Which household?" }, 400);
  const { data: family } = await adminClient.from("families").select("id,display_name,last_name").eq("id", familyId).maybeSingle();
  if (!family) return json({ error: "That household could not be found." }, 404);
  const familyName = family.last_name || family.display_name;
  const { data: members } = await adminClient.from("family_members").select("user_id,relationship").eq("family_id", familyId);

  const sent: string[] = [];
  const failed: { email: string; error: string }[] = [];
  let brand: Awaited<ReturnType<typeof loadEmailBrand>> | null = null;

  for (const member of members ?? []) {
    const { data: profile } = await adminClient.from("profiles").select("id,email,display_name,status,is_demo").eq("id", member.user_id).maybeSingle();
    if (!profile || profile.status !== "pending" || profile.is_demo) continue;
    const email = profile.email as string;
    const account = (await adminClient.auth.admin.getUserById(profile.id)).data.user;
    if (!account) { failed.push({ email, error: "Their account no longer exists." }); continue; }
    const hasLogin = Boolean(account.email_confirmed_at || account.last_sign_in_at);

    let actionLink: string | null = null;
    if (!hasLogin) {
      const { data: link, error } = await adminClient.auth.admin.generateLink({ type: "invite", email, options: { redirectTo: ACCEPT_INVITE_URL } });
      actionLink = link?.properties?.action_link ?? null;
      if (error || !actionLink) { failed.push({ email, error: error?.message ?? "No invitation link came back." }); continue; }
    }

    const { error: activeError } = await adminClient.from("profiles").update({ status: "active" }).eq("id", profile.id);
    if (activeError) { failed.push({ email, error: "Their access could not be switched on." }); continue; }

    brand ??= await loadEmailBrand(adminClient);
    const adminName = profile.display_name || email;
    if (actionLink) {
      const invitationId = crypto.randomUUID();
      const tokenBytes = new TextEncoder().encode(`${invitationId}:${email}:${actorId}`);
      const tokenHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", tokenBytes))).map((byte) => byte.toString(16).padStart(2, "0")).join("");
      await adminClient.from("invitations").insert({ id: invitationId, email, family_id: familyId, invited_by_user_id: actorId, token_hash: tokenHash, expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() });
    }

    if (sent.length || failed.length) await pause();
    const result = await send(adminClient, actionLink
      ? { to: email, subject: inviteSubject(brand), html: buildInviteEmail({ adminName, familyName, existingHousehold: member.relationship !== "Family administrator", actionLink }, brand), kind: "invite", subjectType: "family", subjectId: familyId }
      : { to: email, subject: `You've been added to ${familyName} on ${brand.name} Family Village`, html: buildAddedToHouseholdEmail({ adminName, familyName, signInUrl: PORTAL_URL }, brand), kind: "invite", subjectType: "family", subjectId: familyId });
    if (result.ok) sent.push(email);
    else failed.push({ email, error: `The account is ready, but the email could not be sent: ${result.error}` });
  }

  if (sent.length || failed.length) {
    await adminClient.from("audit_log").insert({ actor_user_id: actorId, action: "family_invites_sent", subject_type: "family", subject_id: familyId, detail: { family_name: familyName, sent: sent.length, failed: failed.length } });
  }
  return json({ ok: true, familyName, sent, failed });
}

export type PendingAdultInput = { userId?: string; name?: string; email?: string; phone?: string };

/** Corrects someone who was added and not yet invited, typically a mistyped email address. */
export async function updatePendingAdult(adminClient: AdminClient, actorId: string, input: PendingAdultInput): Promise<Response> {
  const name = text(input.name), email = text(input.email, 254).toLowerCase(), phone = text(input.phone, 40);
  if (!input.userId || !name || !EMAIL.test(email)) return json({ error: "A name and a valid email are required." }, 400);
  const { data: profile } = await adminClient.from("profiles").select("id,email,status").eq("id", input.userId).maybeSingle();
  if (!profile) return json({ error: "That person could not be found." }, 404);
  const account = (await adminClient.auth.admin.getUserById(profile.id)).data.user;
  // Once invited, their sign-in address is theirs to change.
  if (!account || profile.status !== "pending") return json({ error: "Only someone who has not been invited yet can be edited here." }, 409);
  if (account.email_confirmed_at || account.last_sign_in_at) return json({ error: "They have signed in before, so their login details are theirs to change." }, 409);

  // Changing an admin's sign-in address would hand over their access; that is a board matter.
  const { data: adminRole } = await adminClient.from("user_roles").select("role").eq("user_id", profile.id).eq("role", "admin").maybeSingle();
  if (adminRole) return json({ error: "This person is an administrator, so their details cannot be changed here." }, 409);

  if (email !== String(profile.email).toLowerCase()) {
    const { data: taken } = await adminClient.from("profiles").select("id").eq("email", email).maybeSingle();
    if (taken) return json({ error: `${email} already belongs to another account.` }, 409);
    const { error } = await adminClient.auth.admin.updateUserById(profile.id, { email });
    if (error) return json({ error: error.message }, 400);
  }
  const { error } = await adminClient.from("profiles").update({ display_name: name, email, phone: phone || null }).eq("id", profile.id);
  if (error) return json({ error: "Their details could not be saved." }, 500);
  await adminClient.from("audit_log").insert({ actor_user_id: actorId, action: "pending_adult_updated", subject_type: "profile", subject_id: profile.id, detail: { email } });
  return json({ ok: true, email });
}
