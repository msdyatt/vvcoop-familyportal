/// <reference lib="deno.ns" />
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { inviteToHousehold } from "./household-invite.ts";
import type { SendInviteEmail } from "./invitations.ts";

/**
 * An in-memory stand-in for the Supabase client: the calls inviteToHousehold makes, and no more.
 *
 * What these tests pin down is the case that went wrong in production: an admin deleted a
 * household, which leaves the person's login behind, and inviting the same email again was
 * refused ("already registered") after a new empty household had already been created.
 */
type Row = Record<string, unknown>;
type Db = Record<string, Row[]>;
type AuthUsers = Record<string, { email: string; email_confirmed_at: string | null; last_sign_in_at: string | null }>;

function fakeClient(db: Db, users: AuthUsers, options: { failFamilyInsert?: boolean } = {}) {
  const calls = { generateLink: 0, deleteUser: [] as string[] };
  let nextId = 1;

  class Query {
    private filters: ((row: Row) => boolean)[] = [];
    private op: "select" | "insert" | "update" | "delete" = "select";
    private payload: Row = {};
    private inserted: Row | null = null;
    constructor(private table: string) {}
    select() { return this; }
    insert(row: Row) { this.op = "insert"; this.payload = row; return this; }
    update(row: Row) { this.op = "update"; this.payload = row; return this; }
    delete() { this.op = "delete"; return this; }
    eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this; }
    private matching() { return (db[this.table] ??= []).filter((row) => this.filters.every((fn) => fn(row))); }
    private run(): { data: unknown; error: { message: string } | null } {
      if (this.op === "insert") {
        if (this.table === "families" && options.failFamilyInsert) return { data: null, error: { message: "boom" } };
        this.inserted = { id: `new-${nextId++}`, ...this.payload };
        (db[this.table] ??= []).push(this.inserted);
        return { data: this.inserted, error: null };
      }
      const rows = this.matching();
      if (this.op === "update") { for (const row of rows) Object.assign(row, this.payload); return { data: rows, error: null }; }
      if (this.op === "delete") { db[this.table] = db[this.table].filter((row) => !rows.includes(row)); return { data: null, error: null }; }
      return { data: rows, error: null };
    }
    maybeSingle() { const result = this.run(); return Promise.resolve({ data: (result.data as Row[] | null)?.[0] ?? null, error: result.error }); }
    single() { return Promise.resolve(this.run()); }
    // deno-lint-ignore no-explicit-any
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    then(resolve: (value: any) => unknown, reject?: (reason: unknown) => unknown) { return Promise.resolve(this.run()).then(resolve, reject); }
  }

  const client = {
    from: (table: string) => new Query(table),
    auth: {
      admin: {
        getUserById: (id: string) => Promise.resolve({ data: { user: users[id] ? { id, ...users[id] } : null } }),
        deleteUser: (id: string) => { calls.deleteUser.push(id); delete users[id]; db.profiles = db.profiles.filter((row) => row.id !== id); return Promise.resolve({ error: null }); },
        generateLink: ({ email }: { email: string }) => {
          calls.generateLink += 1;
          if (Object.values(users).some((user) => user.email === email && user.email_confirmed_at)) {
            return Promise.resolve({ data: { properties: null, user: null }, error: { message: "A user with this email address has already been registered" } });
          }
          const id = `u-new-${calls.generateLink}`;
          users[id] = { email, email_confirmed_at: null, last_sign_in_at: null };
          db.profiles.push({ id, email, display_name: null, status: "pending" });
          return Promise.resolve({ data: { user: { id }, properties: { action_link: "https://example.test/accept?t=fresh" } }, error: null });
        },
      },
    },
  };
  return { client: client as never, calls };
}

function world() {
  const db: Db = {
    profiles: [{ id: "u-toni", email: "toni@example.test", display_name: "Toni", status: "active" }],
    families: [{ id: "fam-old", display_name: "Lopez", last_name: "Lopez" }],
    family_members: [{ family_id: "fam-old", user_id: "u-lopez" }],
    user_roles: [{ user_id: "u-toni", role: "parent" }],
    invitations: [], audit_log: [], children: [],
  };
  const users: AuthUsers = { "u-toni": { email: "toni@example.test", email_confirmed_at: "2026-12-05T04:05:00Z", last_sign_in_at: "2026-12-05T04:05:00Z" } };
  return { db, users };
}

const sent: Parameters<SendInviteEmail>[1][] = [];
const send: SendInviteEmail = (_admin, opts) => { sent.push(opts); return Promise.resolve({ ok: true }); };
const body = async (response: Response) => await response.json();
const invite = { email: "toni@example.test", adminName: "Toni Padilla", familyName: "Padilla" };

Deno.test("a signed-in person with no household is attached to the new one, keeping their login", async () => {
  sent.length = 0;
  const { db, users } = world();
  const { client, calls } = fakeClient(db, users);
  const response = await inviteToHousehold(client, "admin-1", invite, send);
  assertEquals(response.status, 200);
  const result = await body(response);
  assert(result.existingAccount);
  assert(String(result.message).includes("keep their current password"));
  // The account is untouched: no new link, nothing deleted.
  assertEquals(calls.generateLink, 0);
  assertEquals(calls.deleteUser.length, 0);
  // One new household, with Toni in it.
  const padilla = db.families.filter((row) => row.display_name === "Padilla");
  assertEquals(padilla.length, 1);
  assertEquals(db.family_members.filter((row) => row.user_id === "u-toni").map((row) => row.family_id), [padilla[0].id]);
  assertEquals(db.user_roles.filter((row) => row.user_id === "u-toni").length, 1);
  assertEquals(db.invitations.length, 0);
  assertEquals(db.audit_log[0].action, "family_admin_attached");
  // And they are told, with no invitation link in the email.
  assertEquals(sent.length, 1);
  assertFalse(sent[0].html.includes("accept-invite"));
});

Deno.test("a person who lost their parent role is given it back", async () => {
  const { db, users } = world();
  db.user_roles = [];
  const { client } = fakeClient(db, users);
  await inviteToHousehold(client, "admin-1", invite, send);
  assertEquals(db.user_roles.filter((row) => row.user_id === "u-toni" && row.role === "parent").length, 1);
});

Deno.test("inviting a signed-in person to an existing household attaches them as a household adult", async () => {
  const { db, users } = world();
  const { client } = fakeClient(db, users);
  const response = await inviteToHousehold(client, "admin-1", { email: "toni@example.test", adminName: "Toni", familyId: "fam-old" }, send);
  assertEquals(response.status, 200);
  assertEquals(db.families.length, 1);
  const membership = db.family_members.find((row) => row.user_id === "u-toni");
  assertEquals(membership?.family_id, "fam-old");
  assertEquals(membership?.relationship, "Household adult");
  assertEquals(db.audit_log[0].action, "family_adult_attached");
});

Deno.test("someone already in a household is refused, the household is named, and nothing is created", async () => {
  const { db, users } = world();
  db.family_members.push({ family_id: "fam-old", user_id: "u-toni" });
  const { client, calls } = fakeClient(db, users);
  const response = await inviteToHousehold(client, "admin-1", invite, send);
  assertEquals(response.status, 409);
  assert((await body(response)).error.includes("Lopez"));
  assertEquals(db.families.length, 1);
  assertEquals(calls.generateLink, 0);
  assertEquals(db.family_members.length, 2);
});

Deno.test("someone already in the household being joined gets a plain refusal", async () => {
  const { db, users } = world();
  db.family_members.push({ family_id: "fam-old", user_id: "u-toni" });
  const { client } = fakeClient(db, users);
  const response = await inviteToHousehold(client, "admin-1", { email: "toni@example.test", adminName: "Toni", familyId: "fam-old" }, send);
  assertEquals(response.status, 409);
  assert((await body(response)).error.includes("already in the Lopez household"));
});

Deno.test("a pending invitation points the admin at Resend instead of a second invite", async () => {
  const { db, users } = world();
  users["u-toni"].email_confirmed_at = null; users["u-toni"].last_sign_in_at = null;
  db.family_members.push({ family_id: "fam-old", user_id: "u-toni" });
  const { client } = fakeClient(db, users);
  const response = await inviteToHousehold(client, "admin-1", invite, send);
  assertEquals(response.status, 409);
  assert((await body(response)).error.includes("Resend"));
});

Deno.test("a brand-new email creates the account, household, membership, role and invitation", async () => {
  sent.length = 0;
  const { db, users } = world();
  const { client, calls } = fakeClient(db, users);
  const response = await inviteToHousehold(client, "admin-1", { email: "New@Example.test ", adminName: "New Person", familyName: "Newman" }, send);
  assertEquals(response.status, 200);
  assertEquals(calls.generateLink, 1);
  const household = db.families.find((row) => row.display_name === "Newman");
  assert(household);
  assertEquals(db.family_members.filter((row) => row.family_id === household.id).length, 1);
  assertEquals(db.invitations.length, 1);
  assertEquals(db.invitations[0].email, "new@example.test");
  assertEquals(sent.length, 1);
  assert(sent[0].html.includes("accept-invite") || sent[0].html.includes("accept?t=fresh"));
});

Deno.test("if the household cannot be created, the account just made is taken back so the email can be invited again", async () => {
  const { db, users } = world();
  const { client, calls } = fakeClient(db, users, { failFamilyInsert: true });
  const response = await inviteToHousehold(client, "admin-1", { email: "new@example.test", adminName: "New Person", familyName: "Newman" }, send);
  assertEquals(response.status, 500);
  assertEquals(calls.deleteUser.length, 1);
  assertFalse(db.profiles.some((row) => row.email === "new@example.test"));
});

Deno.test("a missing name or a bad email is refused before anything is touched", async () => {
  const { db, users } = world();
  const { client, calls } = fakeClient(db, users);
  assertEquals((await inviteToHousehold(client, "admin-1", { email: "nope", adminName: "X", familyName: "Y" }, send)).status, 400);
  assertEquals((await inviteToHousehold(client, "admin-1", { email: "a@b.test", adminName: "X" }, send)).status, 400);
  assertEquals(calls.generateLink, 0);
  assertEquals(db.families.length, 1);
});

Deno.test("inviting someone who was removed lets them back in", async () => {
  const { db, users } = world();
  db.profiles[0].status = "removed";
  const response = await inviteToHousehold(fakeClient(db, users).client, "admin", invite, send);
  assertEquals(response.status, 200);
  assertEquals(db.profiles[0].status, "active");
});
