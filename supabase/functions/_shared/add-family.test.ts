/// <reference lib="deno.ns" />
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { addFamily, checkFamily, sendFamilyInvites, updatePendingAdult } from "./add-family.ts";
import type { SendInviteEmail } from "./invitations.ts";

type Row = Record<string, unknown>;
type Db = Record<string, Row[]>;
type AuthUser = { email: string; email_confirmed_at: string | null; last_sign_in_at: string | null };

/** An in-memory stand-in for the Supabase client: the calls add-family makes, and no more. */
function fakeClient(db: Db, users: Record<string, AuthUser>, options: { failInsertInto?: string } = {}) {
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
        if (this.table === options.failInsertInto) return { data: null, error: { message: "boom" } };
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
    single() { const result = this.run(); return Promise.resolve({ data: this.inserted ?? (result.data as Row[] | null)?.[0] ?? null, error: result.error }); }
    // deno-lint-ignore no-explicit-any
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    then(resolve: (value: any) => unknown, reject?: (reason: unknown) => unknown) { return Promise.resolve(this.run()).then(resolve, reject); }
  }

  const client = {
    from: (table: string) => new Query(table),
    auth: {
      admin: {
        createUser: ({ email }: { email: string }) => {
          const id = `u-${nextId++}`;
          users[id] = { email, email_confirmed_at: null, last_sign_in_at: null };
          db.profiles.push({ id, email, display_name: null, status: "pending", is_demo: false });
          return Promise.resolve({ data: { user: { id } }, error: null });
        },
        getUserById: (id: string) => Promise.resolve({ data: { user: users[id] ? { id, ...users[id] } : null } }),
        updateUserById: (id: string, change: { email: string }) => { users[id].email = change.email; return Promise.resolve({ error: null }); },
        deleteUser: (id: string) => { calls.deleteUser.push(id); delete users[id]; db.profiles = db.profiles.filter((row) => row.id !== id); return Promise.resolve({ error: null }); },
        generateLink: () => { calls.generateLink += 1; return Promise.resolve({ data: { properties: { action_link: "https://example.test/accept?t=fresh" } }, error: null }); },
      },
    },
  };
  return { client: client as never, calls };
}

function world() {
  const db: Db = { profiles: [], families: [], family_members: [], user_roles: [], invitations: [], audit_log: [], children: [] };
  return { db, users: {} as Record<string, AuthUser> };
}

const sent: Parameters<SendInviteEmail>[1][] = [];
const send: SendInviteEmail = (_admin, opts) => { sent.push(opts); return Promise.resolve({ ok: true }); };
const pause = () => Promise.resolve();
const rivera = {
  familyName: "Rivera",
  adults: [{ name: "Jordan Rivera", email: "Jordan@Family.test", phone: "555-0100" }, { name: "Sam Ortiz", email: "sam@family.test" }],
  children: [{ firstName: "Maya", birthdate: "2018-03-14" }, { firstName: "Leo", lastName: "Ortiz", grade: "K" }],
};

Deno.test("adding a family creates everyone, leaves the adults pending, and sends nothing", async () => {
  const { db, users } = world();
  const { client, calls } = fakeClient(db, users);
  sent.length = 0;
  const response = await addFamily(client, "admin", rivera);
  assertEquals(response.status, 200);
  assertEquals(db.families.length, 1);
  assertEquals(db.profiles.map((row) => [row.email, row.status]), [["jordan@family.test", "pending"], ["sam@family.test", "pending"]]);
  assertEquals(db.family_members.map((row) => row.relationship), ["Family administrator", "Household adult"]);
  assertEquals(db.children.map((row) => [row.first_name, row.last_name_override, row.age_band ?? null]), [["Maya", false, null], ["Leo", true, "K"]]);
  assertEquals(db.invitations.length, 0);
  assertEquals(calls.generateLink, 0);
  assertEquals(sent.length, 0);
});

Deno.test("an address that is already in a household stops the whole family, before anything is written", async () => {
  const { db, users } = world();
  db.profiles.push({ id: "u-x", email: "sam@family.test", status: "active" });
  db.families.push({ id: "fam-x", display_name: "Lopez", last_name: "Lopez" });
  db.family_members.push({ family_id: "fam-x", user_id: "u-x" });
  const response = await addFamily(fakeClient(db, users).client, "admin", rivera);
  assertEquals(response.status, 409);
  assertEquals(db.families.length, 1);
  assertEquals(db.profiles.length, 1);
});

Deno.test("someone removed earlier can be added again, and is let back in by the invitation", async () => {
  const { db, users } = world();
  db.profiles.push({ id: "u-old", email: "jordan@family.test", display_name: "Jordan", status: "removed", is_demo: false });
  users["u-old"] = { email: "jordan@family.test", email_confirmed_at: "2026-10-01", last_sign_in_at: "2026-10-01" };
  const { client, calls } = fakeClient(db, users);
  sent.length = 0;

  const added = await (await addFamily(client, "admin", { familyName: "Rivera", adults: [rivera.adults[0]] })).json();
  assertEquals(added.restored, ["jordan@family.test"]);
  assertEquals(added.attached, []);
  assertEquals(db.profiles[0].status, "pending");
  assertEquals(db.profiles.length, 1);
  assertEquals(sent.length, 0);

  const invited = await (await sendFamilyInvites(client, "admin", db.families[0].id as string, send, pause)).json();
  assertEquals(invited.sent, ["jordan@family.test"]);
  assertEquals(db.profiles[0].status, "active");
  assertEquals(calls.generateLink, 0, "they keep their login, so there is no new password link");
});

Deno.test("if adding fails, a removed account stays removed", async () => {
  const { db, users } = world();
  db.profiles.push({ id: "u-old", email: "jordan@family.test", status: "removed" });
  const { client, calls } = fakeClient(db, users, { failInsertInto: "children" });
  const response = await addFamily(client, "admin", rivera);
  assertEquals(response.status, 500);
  assertEquals(db.profiles.find((row) => row.id === "u-old")!.status, "removed");
  assertEquals(calls.deleteUser.length, 1, "only the account made just now is deleted");
});

Deno.test("a suspended account is still refused", async () => {
  const { db, users } = world();
  db.profiles.push({ id: "u-s", email: "jordan@family.test", status: "suspended" });
  const response = await addFamily(fakeClient(db, users).client, "admin", rivera);
  assertEquals(response.status, 409);
  assertEquals(db.families.length, 0);
});

Deno.test("a failure part way through takes back the household and the new accounts", async () => {
  const { db, users } = world();
  const { client, calls } = fakeClient(db, users, { failInsertInto: "children" });
  const response = await addFamily(client, "admin", rivera);
  assertEquals(response.status, 500);
  assertEquals(db.families.length, 0);
  assertEquals(calls.deleteUser.length, 2);
});

Deno.test("sending invitations emails each pending adult once and makes them active", async () => {
  const { db, users } = world();
  const { client, calls } = fakeClient(db, users);
  await addFamily(client, "admin", rivera);
  const familyId = db.families[0].id as string;
  sent.length = 0;

  const first = await (await sendFamilyInvites(client, "admin", familyId, send, pause)).json();
  assertEquals(first.sent, ["jordan@family.test", "sam@family.test"]);
  assertEquals(db.profiles.map((row) => row.status), ["active", "active"]);
  assertEquals(db.invitations.length, 2);
  assertEquals(calls.generateLink, 2);

  const again = await (await sendFamilyInvites(client, "admin", familyId, send, pause)).json();
  assertEquals(again.sent, []);
  assertEquals(sent.length, 2);
});

Deno.test("an email that fails is reported, and the invitation is left for Resend", async () => {
  const { db, users } = world();
  const { client } = fakeClient(db, users);
  await addFamily(client, "admin", { familyName: "Rivera", adults: [rivera.adults[0]] });
  const failing: SendInviteEmail = () => Promise.resolve({ ok: false, error: "rate limited" });
  const result = await (await sendFamilyInvites(client, "admin", db.families[0].id as string, failing, pause)).json();
  assertEquals(result.sent, []);
  assert(result.failed[0].error.includes("rate limited"));
  assertEquals(db.invitations.length, 1);
});

Deno.test("a mistyped address can be fixed until the invitation goes out, not after", async () => {
  const { db, users } = world();
  const { client } = fakeClient(db, users);
  await addFamily(client, "admin", { familyName: "Rivera", adults: [rivera.adults[0]] });
  const userId = db.profiles[0].id as string;

  const fixed = await updatePendingAdult(client, "admin", { userId, name: "Jordan Rivera", email: "jordan.r@family.test" });
  assertEquals(fixed.status, 200);
  assertEquals(users[userId].email, "jordan.r@family.test");
  assertEquals(db.profiles[0].email, "jordan.r@family.test");

  await sendFamilyInvites(client, "admin", db.families[0].id as string, send, pause);
  const late = await updatePendingAdult(client, "admin", { userId, name: "Someone Else", email: "other@family.test" });
  assertEquals(late.status, 409);
});

Deno.test("an administrator's address cannot be swapped out from under them", async () => {
  const { db, users } = world();
  const { client } = fakeClient(db, users);
  await addFamily(client, "admin", { familyName: "Rivera", adults: [rivera.adults[0]] });
  const userId = db.profiles[0].id as string;
  db.user_roles.push({ user_id: userId, role: "admin" });
  const response = await updatePendingAdult(client, "admin", { userId, name: "X", email: "mine@family.test" });
  assertEquals(response.status, 409);
  assertEquals(users[userId].email, "jordan@family.test");
});

Deno.test("checkFamily refuses what cannot be stored", () => {
  assert("error" in checkFamily({ familyName: "A", adults: [] }));
  assert("error" in checkFamily({ familyName: "A", adults: [{ name: "B", email: "not-an-address" }] }));
  assert("error" in checkFamily({ familyName: "A", adults: [{ name: "B", email: "b@x.test" }, { name: "C", email: "B@x.test" }] }));
  assert("error" in checkFamily({ familyName: "A", adults: [{ name: "B", email: "b@x.test" }], children: [{ firstName: "D", birthdate: "2018-02-31" }] }));
  assertFalse("error" in checkFamily({ familyName: "A", adults: [{ name: "B", email: "b@x.test" }] }));
});
