"use client";
import { FormEvent, useEffect, useState } from "react";
import CoopLogo from "../../coop-logo";
import { useCoopName } from "../../../lib/coop-settings";
import dynamic from "next/dynamic";
import { functionErrorMessage, getSupabaseBrowserClient } from "../../../lib/supabase";
import PageSkeleton from "../page-skeleton";
import { useBackLayer } from "../../../lib/use-back-layer";
import { usePortalAccess } from "../../../lib/use-portal-access";
import MfaChallengeScreen from "../mfa-challenge";
import PortalPage from "../portal-page";
import AdminDashboard from "./dashboard";
import { ADMIN_TAB_EVENT } from "../../../lib/desktop-nav";
import { useAdminAccess } from "../../../lib/admin-access";
import AskBoardAdmin from "./ask-board-admin";

// Every tab used to be a static import, so an admin session downloaded all
// eight tabs' code (and everything they pull in -- rich text, CSV export,
// the PDF viewer, Resend integration wiring...) up front, before ever opening one.
// AdminDashboard stays eager since it's what actually renders first; the
// other seven only cost bytes once someone clicks their tab.
const FamiliesTab = dynamic(() => import("./families-tab"));
const NewsTab = dynamic(() => import("./news-tab"));
const ClassesTab = dynamic(() => import("./classes-tab"));
const IntegrationsTab = dynamic(() => import("./integrations-tab"));
const ActivityTab = dynamic(() => import("./activity-tab"));
const MessageReportsTab = dynamic(() => import("./message-reports-tab"));
const DocumentsTab = dynamic(() => import("./documents-tab"));
const LibraryTab = dynamic(() => import("./library-tab"));
const ReportsTab = dynamic(() => import("./reports-tab"));
const DuesTab = dynamic(() => import("./dues-tab"));
const ExpensesTab = dynamic(() => import("./expenses-tab"));
const BroadcastsTab = dynamic(() => import("./broadcasts-tab"));
const InboxTab = dynamic(() => import("./inbox-tab"));
const CommitmentTab = dynamic(() => import("./commitment-tab"));
const AppearanceTab = dynamic(() => import("./appearance-tab"));
const RecordsVaultTab = dynamic(() => import("./records-vault-tab"));
const ComplianceTab = dynamic(() => import("./compliance-tab"));
const TaxSummaryTab = dynamic(() => import("./tax-summary-tab"));
const PermissionsTab = dynamic(() => import("./permissions-tab"));
const InventoryTab = dynamic(() => import("./inventory-tab"));

type Invitation = { id: string; email: string; expires_at: string; accepted_at: string | null; families: { display_name: string } | null };
const TABS = ["dashboard", "inbox", "invitations", "families", "classes", "commitment", "documents", "library", "inventory", "dues", "expenses", "tax-summary", "news", "broadcasts", "reports", "vault", "deadlines", "activity", "message-reports", "appearance", "integrations", "permissions"] as const;
type Tab = (typeof TABS)[number];

async function signOutToEntry() {
  await getSupabaseBrowserClient()?.auth.signOut();
  window.location.assign("/family-village");
}

export default function AdminWorkspace() {
  const { state: access, userId, roles, recheck } = usePortalAccess("admin");
  const coopName = useCoopName();
  const adminAccess = useAdminAccess();
  // The bottom bar links straight to a tab with ?tab=, so read it once on load.
  const [tab, setTabState] = useState<Tab>(() => {
    if (typeof window === "undefined") return "dashboard";
    // Compliance was folded into Documents and Dues; old links still land somewhere useful.
    const raw = new URLSearchParams(window.location.search).get("tab");
    const wanted = raw === "compliance" ? "documents" : raw;
    return (TABS as readonly string[]).includes(wanted ?? "") ? (wanted as Tab) : "dashboard";
  });
  // The tab the page opened on; switching to another is a step Back can undo.
  const [startTab] = useState<Tab>(tab);
  useBackLayer(tab !== startTab, () => setTab(startTab));

  function setTab(next: Tab) {
    setTabState(next);
    // Keep the address (and the bottom bar's highlight) in step with the tab.
    window.history.replaceState(null, "", next === "dashboard" ? window.location.pathname : `?tab=${next}`);
    window.dispatchEvent(new Event("vv-locationchange"));
  }

  // The desktop sidebar, the tab strip and "Jump to" switch tabs in place with this event (lib/desktop-nav.ts).
  useEffect(() => {
    const onTab = (event: Event) => {
      const next = (event as CustomEvent<string>).detail;
      if (!(TABS as readonly string[]).includes(next)) return;
      setTabState(next as Tab);
      window.history.replaceState(null, "", next === "dashboard" ? window.location.pathname : `?tab=${next}`);
      window.dispatchEvent(new Event("vv-locationchange"));
      window.scrollTo({ top: 0 });
    };
    window.addEventListener(ADMIN_TAB_EVENT, onTab);
    return () => window.removeEventListener(ADMIN_TAB_EVENT, onTab);
  }, []);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [familyName, setFamilyName] = useState(""); const [adminName, setAdminName] = useState(""); const [email, setEmail] = useState(""); const [note, setNote] = useState("");
  const [message, setMessage] = useState(""); const [busy, setBusy] = useState(false); const [rowBusy, setRowBusy] = useState<string | null>(null); const [listMessage, setListMessage] = useState("");
  async function loadInvitations() { const supabase = getSupabaseBrowserClient(); if (!supabase) return; const { data } = await supabase.from("invitations").select("id,email,expires_at,accepted_at,families(display_name)").order("created_at", { ascending: false }).limit(200); setInvitations((data ?? []) as unknown as Invitation[]); }
  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch once access resolves
  useEffect(() => { if (access === "ready") loadInvitations(); }, [access]);
  async function manageInvitation(item: Invitation, action: "resend" | "delete") {
    const expired = new Date(item.expires_at) < new Date();
    if (action === "delete" && !confirm(`Delete the invitation for ${item.email}? Their pending account is removed, and so is the household if it has no one else and no children.`)) return;
    const supabase = getSupabaseBrowserClient(); if (!supabase) return;
    setRowBusy(item.id); setListMessage("");
    const { data, error } = await supabase.functions.invoke("invite-family-admin", { body: { action, invitationId: item.id } });
    setRowBusy(null);
    if (error || data?.error) { setListMessage(await functionErrorMessage(error, data, action === "resend" ? "The invitation could not be resent." : "The invitation could not be deleted.")); return; }
    setListMessage(action === "resend"
      ? (data?.warning ?? `${expired ? "A new link" : "The invitation"} was sent to ${item.email}. It expires in 24 hours.`)
      : `Deleted the invitation for ${item.email}${data?.householdRemoved ? " and the empty household." : "."}`);
    await loadInvitations();
  }
  async function invite(event: FormEvent<HTMLFormElement>) { event.preventDefault(); const supabase = getSupabaseBrowserClient(); if (!supabase) return; setBusy(true); setMessage(""); const { data, error } = await supabase.functions.invoke("invite-family-admin", { body: { familyName, adminName, email, note } }); setBusy(false); if (error || data?.error) { setMessage(await functionErrorMessage(error, data, "The invitation could not be sent. Check the email service configuration and try again.")); return; } setMessage(data?.warning ?? data?.message ?? `Invitation sent to ${email}. The link expires in 24 hours.`); setFamilyName(""); setAdminName(""); setEmail(""); setNote(""); await loadInvitations(); }
  // The header and bar stay put while the page fills in; only the content area is a placeholder.
  if (access === "loading") return <PortalPage className="admin-live" current="admin" roles={roles} title={"Village administration"} subtitle={"Invite families, manage rosters, and publish news."}><PageSkeleton /></PortalPage>;
  if (access === "mfa-challenge") return <MfaChallengeScreen onVerified={recheck} onCancel={signOutToEntry} />;
  if (access === "denied") return <PortalPage className="portal-state"><p className="eyebrow">Private administrator workspace</p><h1>Administrator access is required.</h1><a href="/family-village">Return to Family Village →</a></PortalPage>;
  return <PortalPage className="admin-live" current="admin" roles={roles} title="Village administration" subtitle="Invite families, manage rosters, and publish news.">
    <label className="admin-mobile-nav"><span>Admin section</span><select value={tab} onChange={(event) => setTab(event.target.value as Tab)}>
      <option value="dashboard">Overview</option><option value="inbox">Office inbox</option><option value="invitations">Invitations</option><option value="families">Families</option><option value="classes">Classes</option><option value="commitment">Teaching commitment</option><option value="documents">Documents</option><option value="library">Library</option><option value="inventory">Inventory</option><option value="dues">Dues</option><option value="expenses">Expenses</option><option value="tax-summary">Year-end tax summary</option><option value="news">News &amp; calendar</option><option value="broadcasts">Broadcasts</option><option value="reports">Reports</option><option value="vault">Records vault</option><option value="deadlines">Compliance</option><option value="activity">Activity</option><option value="message-reports">Reported messages</option><option value="appearance">Appearance</option><option value="integrations">Integrations</option><option value="permissions">Admin permissions</option>
    </select></label>
    <div className="admin-workspace-layout">
    <nav className="admin-tabs" aria-label="Administration sections">
      <button className={tab === "dashboard" ? "active" : ""} onClick={() => setTab("dashboard")}>Overview</button>
      <button className={tab === "inbox" ? "active" : ""} onClick={() => setTab("inbox")}>Office inbox</button>
      <button className={tab === "invitations" ? "active" : ""} onClick={() => setTab("invitations")}>Invitations</button>
      <button className={tab === "families" ? "active" : ""} onClick={() => setTab("families")}>Families</button>
      <button className={tab === "classes" ? "active" : ""} onClick={() => setTab("classes")}>Classes</button>
      <button className={tab === "commitment" ? "active" : ""} onClick={() => setTab("commitment")}>Teaching commitment</button>
      <button className={tab === "documents" ? "active" : ""} onClick={() => setTab("documents")}>Documents</button>
      <button className={tab === "library" ? "active" : ""} onClick={() => setTab("library")}>Library</button>
      <button className={tab === "inventory" ? "active" : ""} onClick={() => setTab("inventory")}>Inventory</button>
      <button className={tab === "dues" ? "active" : ""} onClick={() => setTab("dues")}>Dues</button>
      <button className={tab === "expenses" ? "active" : ""} onClick={() => setTab("expenses")}>Expenses</button>
      <button className={tab === "tax-summary" ? "active" : ""} onClick={() => setTab("tax-summary")}>Year-end tax summary</button>
      <button className={tab === "news" ? "active" : ""} onClick={() => setTab("news")}>News &amp; calendar</button>
      <button className={tab === "broadcasts" ? "active" : ""} onClick={() => setTab("broadcasts")}>Broadcasts</button>
      <button className={tab === "reports" ? "active" : ""} onClick={() => setTab("reports")}>Reports</button>
      <button className={tab === "vault" ? "active" : ""} onClick={() => setTab("vault")}>Records vault</button>
      <button className={tab === "deadlines" ? "active" : ""} onClick={() => setTab("deadlines")}>Compliance</button>
      <button className={tab === "activity" ? "active" : ""} onClick={() => setTab("activity")}>Activity</button>
      <button className={tab === "message-reports" ? "active" : ""} onClick={() => setTab("message-reports")}>Reported messages</button>
      <button className={tab === "appearance" ? "active" : ""} onClick={() => setTab("appearance")}>Appearance</button>
      <button className={tab === "integrations" ? "active" : ""} onClick={() => setTab("integrations")}>Integrations</button>
      <button className={tab === "permissions" ? "active" : ""} onClick={() => setTab("permissions")}>Admin permissions</button>
    </nav>
    <div className="admin-workspace-main">

    {tab === "dashboard" && <AdminDashboard onNavigate={setTab} />}

    {tab === "invitations" && <>
      <div className="admin-invite-layout"><section className="admin-invite-card"><p className="card-kicker">New household invitation</p><h2>Who are we welcoming?</h2><form onSubmit={invite} className="admin-invite-form"><label>Family or household name<input required value={familyName} onChange={event => setFamilyName(event.target.value)} placeholder="The Lewis family" disabled={busy}/></label><label>Family administrator’s name<input required value={adminName} onChange={event => setAdminName(event.target.value)} placeholder="Jordan Lewis" disabled={busy}/></label><label>Email address<input required type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="jordan@example.com" disabled={busy}/></label><label>Personal note <span>optional</span><textarea value={note} onChange={event => setNote(event.target.value)} placeholder="A short welcome from the Village…" disabled={busy}/></label><button disabled={busy}>{busy ? "Preparing invitation…" : "Send family invitation"}</button></form><p className="admin-form-status" role="status">{message || "The recipient will set a private password and enter as the administrator for this household. To enter a family now and email them later, use Add a family on the Families tab."}</p></section><aside className="invitation-letter-preview"><p className="card-kicker">Email preview</p><div className="email-paper"><CoopLogo className="email-logo" tone="on-light" /><span className="email-rule"/><p>You’re invited</p><h2>There is a place for your family at the table.</h2><p>Hello {adminName || "friend"},</p><p>You have been invited to join Family Village, the private home for {coopName} families.</p>{note && <blockquote>{note}</blockquote>}<span className="email-button">Accept your invitation</span><small>This private link expires in 24 hours.</small></div></aside></div>
      <section className="recent-invitations"><p className="eyebrow">Recent invitations</p><h2>Invitations in motion</h2><p className="admin-form-status" role="status">{listMessage}</p>{invitations.length ? <div>{invitations.map(item => <article key={item.id}><div><b>{item.families?.display_name ?? "Household"}</b><span>{item.email}</span></div><span className={item.accepted_at ? "accepted" : "pending"}>{item.accepted_at ? "Accepted" : new Date(item.expires_at) < new Date() ? "Expired" : "Awaiting response"}</span>{!item.accepted_at && <div className="invitation-actions"><button type="button" className="ghost" disabled={rowBusy === item.id} onClick={() => manageInvitation(item, "resend")}>{rowBusy === item.id ? "Working…" : new Date(item.expires_at) < new Date() ? "Send a new link" : "Resend"}</button><button type="button" className="danger" disabled={rowBusy === item.id} onClick={() => manageInvitation(item, "delete")}>Delete</button></div>}</article>)}</div> : <p>No invitations have been sent yet.</p>}</section>
    </>}

    {tab === "inbox" && <InboxTab />}
    {tab === "families" && <FamiliesTab actorUserId={userId} />}
    {tab === "classes" && <ClassesTab actorUserId={userId} />}
    {tab === "commitment" && <CommitmentTab />}
        {tab === "documents" && <DocumentsTab actorUserId={userId} />}
        {tab === "library" && <LibraryTab actorUserId={userId} />}
    {tab === "inventory" && <InventoryTab />}
    {tab === "dues" && <DuesTab actorUserId={userId} />}
    {tab === "expenses" && <ExpensesTab />}
    {/* Board-only areas: the database refuses them too; this just says so up front. */}
    {tab === "tax-summary" && (adminAccess.loading ? null : adminAccess.can("tax_compliance") ? <TaxSummaryTab /> : <AskBoardAdmin permission="tax_compliance" />)}
    {tab === "news" && <NewsTab actorUserId={userId} />}
    {tab === "broadcasts" && <BroadcastsTab />}
    {tab === "reports" && <ReportsTab />}
    {tab === "vault" && (adminAccess.loading ? null : adminAccess.can("tax_compliance") ? <RecordsVaultTab /> : <AskBoardAdmin permission="tax_compliance" />)}
    {tab === "deadlines" && (adminAccess.loading ? null : adminAccess.can("tax_compliance") ? <ComplianceTab /> : <AskBoardAdmin permission="tax_compliance" />)}
    {tab === "activity" && <ActivityTab />}
    {tab === "message-reports" && <MessageReportsTab />}
    {tab === "appearance" && <AppearanceTab />}
    {tab === "integrations" && <IntegrationsTab actorUserId={userId} />}
    {tab === "permissions" && <PermissionsTab />}
    </div>
    </div>
  </PortalPage>;
}
