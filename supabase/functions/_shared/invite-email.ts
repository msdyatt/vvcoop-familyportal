import { DEFAULT_EMAIL_BRAND, escapeHtml, renderEmail, type EmailBrand } from "./email-template.ts";

export type InviteEmailInput = { adminName: string; familyName: string; existingHousehold: boolean; note?: string; actionLink: string };

/** The invitation email, shared by the first send and a resend so they can never drift apart. */
export function buildInviteEmail({ adminName, familyName, existingHousehold, note, actionLink }: InviteEmailInput, brand: EmailBrand = DEFAULT_EMAIL_BRAND): string {
  // adminName/familyName are admin-typed free text, not markup -- escape
  // before splicing into the *Html fields below, or a stray "&"/"<" (or a
  // deliberate tag) breaks the card layout or rides along inside an email
  // recipients are primed to trust. The note is plain text too; \n -> <br>
  // after escaping keeps line breaks without opening the door to raw HTML.
  const safeAdminName = escapeHtml(adminName);
  const safeFamilyName = escapeHtml(familyName);
  const safeNote = note ? escapeHtml(note).replace(/\n/g, "<br>") : undefined;
  const coop = escapeHtml(brand.name);
  return renderEmail({
    eyebrow: "You're invited",
    heading: existingHousehold ? "There is a place for you at the table." : "There is a place for your family at the table.",
    preheader: `${safeAdminName}, ${safeFamilyName}'s invitation to ${coop} is ready.`,
    bodyHtml: existingHousehold
      ? `<p>Hello ${safeAdminName},</p><p>You have been invited to join the <b>${safeFamilyName}</b> household in Family Village, ${coop}'s private portal for classes, schedules, notes, and paperwork.</p>`
      : `<p>Hello ${safeAdminName},</p><p>You have been invited to join Family Village, the private home for ${coop} families.</p>`,
    noteHtml: safeNote,
    ctaLabel: "Accept your invitation",
    ctaUrl: actionLink,
    footerHtml: "This private link expires in 24 hours.",
    brand,
  });
}

export function inviteSubject(brand: EmailBrand = DEFAULT_EMAIL_BRAND): string {
  return `You're invited to ${brand.name} Family Village`;
}

export type AddedToHouseholdEmailInput = { adminName: string; familyName: string; note?: string; signInUrl: string };

/**
 * For someone who already has a Family Village account and has just been put into a household.
 * There is no invitation link to accept and no new password: they sign in as they always have.
 */
export function buildAddedToHouseholdEmail({ adminName, familyName, note, signInUrl }: AddedToHouseholdEmailInput, brand: EmailBrand = DEFAULT_EMAIL_BRAND): string {
  const safeAdminName = escapeHtml(adminName);
  const safeFamilyName = escapeHtml(familyName);
  const safeNote = note ? escapeHtml(note).replace(/\n/g, "<br>") : undefined;
  const coop = escapeHtml(brand.name);
  return renderEmail({
    eyebrow: "You're all set",
    heading: "Your household is ready.",
    preheader: `${safeAdminName}, you have been added to the ${safeFamilyName} household.`,
    bodyHtml: `<p>Hello ${safeAdminName},</p><p>You have been added to the <b>${safeFamilyName}</b> household in Family Village, ${coop}'s private portal for classes, schedules, notes, and paperwork.</p><p>Sign in with the email and password you already use. Nothing else to set up.</p>`,
    noteHtml: safeNote,
    ctaLabel: "Open Family Village",
    ctaUrl: signInUrl,
    brand,
  });
}

export type PasswordResetEmailInput = { name: string; actionLink: string; byAdmin: boolean };

/** The password reset email, for both "I forgot it" (sent to whoever asked) and an administrator sending one. */
export function buildPasswordResetEmail({ name, actionLink, byAdmin }: PasswordResetEmailInput, brand: EmailBrand = DEFAULT_EMAIL_BRAND): string {
  const safeName = escapeHtml(name);
  const coop = escapeHtml(brand.name);
  return renderEmail({
    eyebrow: "Password reset",
    heading: "Choose a new password.",
    preheader: `${safeName}, here is your link to choose a new ${coop} Family Village password.`,
    bodyHtml: `<p>Hello ${safeName},</p><p>${byAdmin
      ? `A ${coop} administrator sent you this link so you can choose a new Family Village password.`
      : `We received a request to reset your Family Village password.`} The link works once.</p><p>If you did not ask for this, you can ignore this email. Your password stays the same until you choose a new one.</p>`,
    ctaLabel: "Choose a new password",
    ctaUrl: actionLink,
    footerHtml: "This private link expires in 24 hours.",
    brand,
  });
}
