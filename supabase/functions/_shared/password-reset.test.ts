/// <reference lib="deno.ns" />
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { adminResetPassword, RESETS_PER_EMAIL_PER_HOUR, sendPasswordReset } from "./password-reset.ts";
import type { SendInviteEmail } from "./invitations.ts";

/** An in-memory stand-in for the Supabase client: only the calls the reset code makes. */
type Row = Record<string, unknown>;
type Db = Record<string, Row[]>;

function fakeClient(db: Db, options: { canManageAdmins?: boolean } = {}) {
  const calls = { generateLink: [] as { type: string; email: string }[] };
  class Query {
    private filters: ((row: Row) => boolean)[] = [];
    private op: "select" | "insert" = "select";
    private payload: Row = {};
    private max = Infinity;
    constructor(private table: string) {}
    select() { return this; }
    insert(row: Row) { this.op = "insert"; this.payload = row; return this; }
    eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this; }
    gte(column: string, value: string) { this.filters.push((row) => String(row[column]) >= value); return this; }
    limit(count: number) { this.max = count; return this; }
    private rows() { return (db[this.table] ??= []).filter((row) => this.filters.every((fn) => fn(row))).slice(0, this.max); }
    maybeSingle() { return Promise.resolve({ data: this.rows()[0] ?? null, error: null }); }
    // deno-lint-ignore no-explicit-any
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    then(resolve: (value: any) => unknown, reject?: (reason: unknown) => unknown) {
      if (this.op === "insert") { (db[this.table] ??= []).push(this.payload); return Promise.resolve({ error: null }).then(resolve, reject); }
      return Promise.resolve({ data: this.rows(), error: null }).then(resolve, reject);
    }
  }
  const client = {
    from: (table: string) => new Query(table),
    rpc: (_fn: string, _args: Record<string, unknown>) => Promise.resolve({ data: options.canManageAdmins === true, error: null }),
    auth: { admin: {
      getUserById: (id: string) => Promise.resolve({ data: { user: (db.profiles ?? []).some((row) => row.id === id) ? { id } : null } }),
      generateLink: (args: { type: string; email: string }) => { calls.generateLink.push(args); return Promise.resolve({ data: { properties: { action_link: "https://example.test/reset?t=1" } }, error: null }); },
    } },
  };
  return { client: client as never, calls };
}

function world() {
  const db: Db = {
    profiles: [
      { id: "u-toni", email: "toni@example.test", display_name: "Toni", status: "active" },
      { id: "u-gone", email: "gone@example.test", display_name: "Gone", status: "removed" },
      { id: "u-boss", email: "boss@example.test", display_name: "Boss", status: "active" },
    ],
    user_roles: [{ user_id: "u-toni", role: "parent" }, { user_id: "u-boss", role: "admin" }],
    email_outbox: [], audit_log: [],
  };
  return db;
}

const sent: Parameters<SendInviteEmail>[1][] = [];
const send: SendInviteEmail = (_admin, opts) => { sent.push(opts); return Promise.resolve({ ok: true }); };

Deno.test("an active account gets a recovery link by email", async () => {
  sent.length = 0;
  const db = world(); const { client, calls } = fakeClient(db);
  const outcome = await sendPasswordReset(client, " Toni@Example.test ", { byAdmin: false, limit: true, send });
  assert(outcome.sent);
  assertEquals(calls.generateLink, [{ type: "recovery", email: "toni@example.test", options: { redirectTo: "https://family.veritasvillage.org/family-village/accept-invite" } } as never]);
  assertEquals(sent.length, 1);
  assertEquals(sent[0].to, "toni@example.test");
  assertEquals(sent[0].kind, "password_reset");
  assert(sent[0].html.includes("https://example.test/reset?t=1"));
  assertFalse(sent[0].html.includes("administrator sent"));
});

Deno.test("an unknown address sends nothing and creates nothing", async () => {
  sent.length = 0;
  const db = world(); const { client, calls } = fakeClient(db);
  const outcome = await sendPasswordReset(client, "nobody@example.test", { byAdmin: false, limit: true, send });
  assertEquals(outcome, { sent: false, reason: "no-account" });
  assertEquals(calls.generateLink.length, 0);
  assertEquals(sent.length, 0);
});

Deno.test("a removed account is not sent a link", async () => {
  sent.length = 0;
  const db = world(); const { client } = fakeClient(db);
  assertEquals((await sendPasswordReset(client, "gone@example.test", { byAdmin: false, limit: true, send })).reason, "inactive");
  assertEquals(sent.length, 0);
});

Deno.test("the public form stops after a few links an hour for one address", async () => {
  const db = world(); const { client, calls } = fakeClient(db);
  const now = new Date().toISOString();
  for (let i = 0; i < RESETS_PER_EMAIL_PER_HOUR; i++) db.email_outbox.push({ kind: "password_reset", recipient_email: "toni@example.test", created_at: now });
  const outcome = await sendPasswordReset(client, "toni@example.test", { byAdmin: false, limit: true, send });
  assertEquals(outcome.reason, "rate-limited");
  assertEquals(calls.generateLink.length, 0);
  // Old requests do not count.
  db.email_outbox.forEach((row) => { row.created_at = "2020-01-01T00:00:00.000Z"; });
  assert((await sendPasswordReset(client, "toni@example.test", { byAdmin: false, limit: true, send })).sent);
});

Deno.test("an administrator is not held to the public limit", async () => {
  const db = world(); const { client } = fakeClient(db);
  const now = new Date().toISOString();
  for (let i = 0; i < 5; i++) db.email_outbox.push({ kind: "password_reset", recipient_email: "toni@example.test", created_at: now });
  const response = await adminResetPassword(client, "admin-1", "u-toni", send);
  assertEquals(response.status, 200);
  assert((await response.json()).message.includes("toni@example.test"));
  assertEquals(db.audit_log[0].action, "password_reset_sent");
});

Deno.test("an administrator's own password needs the Admin permissions permission", async () => {
  sent.length = 0;
  const db = world();
  const refused = await adminResetPassword(fakeClient(db).client, "admin-1", "u-boss", send);
  assertEquals(refused.status, 403);
  assertEquals(sent.length, 0);
  const allowed = await adminResetPassword(fakeClient(db, { canManageAdmins: true }).client, "admin-1", "u-boss", send);
  assertEquals(allowed.status, 200);
  assertEquals(sent.length, 1);
  assert(sent[0].html.includes("administrator sent"));
});

Deno.test("an unknown person or a removed account is refused for an administrator", async () => {
  const db = world(); const { client } = fakeClient(db);
  assertEquals((await adminResetPassword(client, "admin-1", undefined, send)).status, 400);
  assertEquals((await adminResetPassword(client, "admin-1", "u-missing", send)).status, 404);
  assertEquals((await adminResetPassword(client, "admin-1", "u-gone", send)).status, 409);
});
