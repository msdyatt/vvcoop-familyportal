"use client";

// Admin, Inventory: what the co-op owns, where it is, who has it, and what gets used.
// Built for a phone in the storage closet: search at the top, and each item has its one
// likely action (Check out, Check in or Use) right on its card.

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { getSupabaseBrowserClient } from "../../../lib/supabase";
import { getSignedFileUrls } from "../../../lib/storage";
import { formatDueDate, formatWhen } from "../../../lib/dues";
import {
  coopToday, formatQuantity, isLowStock, itemStatus, matchesSearch,
  type InventoryCategory, type InventoryItem, type InventoryLoan, type InventoryLocation, type InventoryPerson,
} from "../../../lib/inventory";
import DetailModal from "../detail-modal";
import { ItemModal, ItemForm, PersonPicker, PlaceFields } from "./inventory-item";

const InventoryReports = dynamic(() => import("./inventory-reports"));
const InventoryLists = dynamic(() => import("./inventory-lists"));

export type InventoryData = {
  categories: InventoryCategory[];
  locations: InventoryLocation[];
  items: InventoryItem[];
  loans: InventoryLoan[];
  people: InventoryPerson[];
  photos: Map<string, string>;
};

type View = "items" | "reports" | "lists";
type Show = "all" | "out" | "low" | "retired";
type Sheet =
  | { kind: "checkout"; item: InventoryItem }
  | { kind: "checkin"; item: InventoryItem }
  | { kind: "use"; item: InventoryItem }
  | { kind: "restock"; item: InventoryItem }
  | { kind: "add" }
  | { kind: "item"; itemId: string };

export function useInventoryData() {
  const [data, setData] = useState<InventoryData>({ categories: [], locations: [], items: [], loans: [], people: [], photos: new Map() });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const [c, l, i, o, p] = await Promise.all([
      supabase.from("inventory_categories").select("id,name,active,sort_order").order("sort_order").order("name"),
      supabase.from("inventory_locations").select("id,name,active,sort_order").order("sort_order").order("name"),
      supabase.from("inventory_items").select("id,name,category_id,tracking,quantity,unit,low_stock_at,location_id,location_note,notes,value_cents,serial_number,photo_path,retired_at,retired_reason,updated_at").order("name").limit(5000),
      supabase.from("inventory_loans").select("id,item_id,borrower_user_id,checked_out_at,due_on,note").is("returned_at", null),
      supabase.rpc("admin_inventory_people"),
    ]);
    const failed = [c, l, i, o, p].find((r) => r.error);
    if (failed?.error) { setError(failed.error.message); setLoaded(true); return; }
    const items = (i.data ?? []) as InventoryItem[];
    const photos = await getSignedFileUrls(supabase, items.map((x) => x.photo_path).filter((x): x is string => Boolean(x)));
    setData({
      categories: (c.data ?? []) as InventoryCategory[], locations: (l.data ?? []) as InventoryLocation[], items,
      loans: (o.data ?? []) as InventoryLoan[], people: (p.data ?? []) as InventoryPerson[], photos,
    });
    setError("");
    setLoaded(true);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on open
  useEffect(() => { void load(); }, [load]);
  return { data, loaded, error, reload: load };
}

export function useInventoryNames(data: InventoryData) {
  return useMemo(() => {
    const people = new Map(data.people.map((p) => [p.id, p.name]));
    const places = new Map(data.locations.map((l) => [l.id, l.name]));
    const categories = new Map(data.categories.map((c) => [c.id, c.name]));
    return {
      person: (id: string) => people.get(id) ?? "a former member",
      place: (id: string) => places.get(id) ?? "",
      category: (id: string) => categories.get(id) ?? "",
    };
  }, [data.people, data.locations, data.categories]);
}

export default function InventoryTab() {
  const { data, loaded, error, reload } = useInventoryData();
  const names = useInventoryNames(data);
  const [view, setView] = useState<View>("items");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [place, setPlace] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [flash, setFlash] = useState("");
  const today = coopToday();

  const loanByItem = useMemo(() => new Map(data.loans.map((l) => [l.item_id, l])), [data.loans]);
  const counts = useMemo(() => {
    const live = data.items.filter((i) => !i.retired_at);
    return {
      out: data.loans.length,
      overdue: data.loans.filter((l) => l.due_on && l.due_on < today).length,
      low: live.filter((i) => i.tracking === "quantity" && (isLowStock(i) || Number(i.quantity ?? 0) <= 0)).length,
      retired: data.items.length - live.length,
    };
  }, [data.items, data.loans, today]);

  const shown = useMemo(() => data.items.filter((item) => {
    if (show === "retired" ? !item.retired_at : item.retired_at) return false;
    if (category && item.category_id !== category) return false;
    if (place && item.location_id !== place) return false;
    const loan = loanByItem.get(item.id);
    const status = itemStatus(item, loan, names.person, formatDueDate, today);
    if (show === "out" && status.kind !== "out") return false;
    if (show === "low" && !(status.kind === "count" && (status.low || status.empty))) return false;
    return matchesSearch([item.name, names.category(item.category_id), names.place(item.location_id), item.location_note,
      item.serial_number, item.notes, loan ? names.person(loan.borrower_user_id) : null], query);
  }), [data.items, show, category, place, query, loanByItem, names, today]);

  async function done(message: string) {
    setSheet(null);
    setFlash(message);
    await reload();
  }
  // The confirmation stays in view while scrolling, then goes away by itself.
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(""), 8000);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const openItem = sheet?.kind === "item" ? data.items.find((i) => i.id === sheet.itemId) : undefined;

  return <div className="inv">
    <header className="inv-head">
      <div><p className="card-kicker">Inventory</p><h2>What the co-op owns</h2></div>
      {view === "items" && <button className="inv-add" onClick={() => { setFlash(""); setSheet({ kind: "add" }); }}>+ Add item</button>}
    </header>

    <div className="inv-views" role="tablist" aria-label="Inventory">
      {([["items", "Items"], ["reports", "Reports"], ["lists", "Places and categories"]] as [View, string][]).map(([id, label]) =>
        <button key={id} role="tab" aria-selected={view === id} className={view === id ? "active" : ""} onClick={() => { setView(id); setFlash(""); }}>{label}</button>)}
    </div>

    {flash && <p className="dues-flash inv-flash" role="status">{flash}</p>}
    {error && <p className="dues-flash inv-error" role="alert">{error}</p>}

    {view === "items" && <>
      <div className="inv-search">
        <label className="inv-search-box">
          <span className="sr-only">Search inventory</span>
          <input type="search" inputMode="search" enterKeyHint="search" autoComplete="off" placeholder="Search: name, place, bin, who has it…"
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="inv-filters">
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.active ? "" : " (hidden)"}</option>)}
          </select>
          <select aria-label="Place" value={place} onChange={(e) => setPlace(e.target.value)}>
            <option value="">All places</option>
            {data.locations.map((l) => <option key={l.id} value={l.id}>{l.name}{l.active ? "" : " (hidden)"}</option>)}
          </select>
        </div>
        <div className="inv-chips" role="group" aria-label="Show">
          {([["all", "Everything", null], ["out", "Checked out", counts.out], ["low", "Low stock", counts.low], ["retired", "Retired", counts.retired]] as [Show, string, number | null][]).map(([id, label, n]) =>
            <button key={id} aria-pressed={show === id} className={show === id ? "active" : ""} onClick={() => setShow(id)}>
              {label}{n ? <span className="inv-chip-count">{n}</span> : null}
            </button>)}
        </div>
        {counts.overdue > 0 && <p className="inv-overdue-note">{counts.overdue === 1 ? "1 item is" : `${counts.overdue} items are`} overdue. <button className="inv-link" onClick={() => setShow("out")}>Show checked out</button></p>}
      </div>

      {!loaded ? <p className="inv-empty">Loading…</p>
        : !data.items.length ? <div className="inv-empty">
            <p>Nothing here yet.</p>
            <p>{data.locations.length ? "Add the first item." : "Start by adding an item. You can name the place it is kept as you go."}</p>
          </div>
        : !shown.length ? <p className="inv-empty">Nothing matches. {query && <button className="inv-link" onClick={() => setQuery("")}>Clear the search</button>}</p>
        : <ul className="inv-list">
            {shown.map((item) => {
              const loan = loanByItem.get(item.id);
              const status = itemStatus(item, loan, names.person, formatDueDate, today);
              const photo = item.photo_path ? data.photos.get(item.photo_path) : undefined;
              return <li key={item.id} className={`inv-card inv-card-${status.kind}`}>
                <button className="inv-card-main" onClick={() => { setFlash(""); setSheet({ kind: "item", itemId: item.id }); }} aria-label={`${item.name}: details`}>
                  <span className="inv-thumb" aria-hidden="true">{/* eslint-disable-next-line @next/next/no-img-element -- signed private-bucket URL */}
                    {photo ? <img src={photo} alt="" loading="lazy" /> : <span>{item.name.slice(0, 1).toUpperCase()}</span>}</span>
                  <span className="inv-card-text">
                    <b>{item.name}</b>
                    <span className="inv-card-meta">{names.place(item.location_id)}{item.location_note ? ` · ${item.location_note}` : ""}</span>
                    <span className={`inv-status inv-status-${status.kind}${status.kind === "out" && status.overdue ? " overdue" : ""}${status.kind === "count" && (status.low || status.empty) ? " low" : ""}`}>
                      {status.text}{status.kind === "count" && status.low && !status.empty ? " · low" : ""}
                    </span>
                  </span>
                </button>
                {!item.retired_at && <div className="inv-card-action">
                  {item.tracking === "single"
                    ? loan
                      ? <button className="ghost" onClick={() => { setFlash(""); setSheet({ kind: "checkin", item }); }}>Check in</button>
                      : <button onClick={() => { setFlash(""); setSheet({ kind: "checkout", item }); }}>Check out</button>
                    : <button onClick={() => { setFlash(""); setSheet({ kind: "use", item }); }} disabled={Number(item.quantity ?? 0) <= 0}>Use</button>}
                </div>}
              </li>;
            })}
          </ul>}
    </>}

    {view === "reports" && <InventoryReports data={data} />}
    {view === "lists" && <InventoryLists data={data} reload={reload} />}

    {sheet?.kind === "checkout" && <CheckOutSheet item={sheet.item} people={data.people} onClose={() => setSheet(null)} onDone={done} />}
    {sheet?.kind === "checkin" && <CheckInSheet item={sheet.item} loan={loanByItem.get(sheet.item.id)} data={data} personName={names.person} onClose={() => setSheet(null)} onDone={done} />}
    {sheet?.kind === "use" && <UseSheet item={sheet.item} people={data.people} onClose={() => setSheet(null)} onDone={done} />}
    {sheet?.kind === "restock" && <RestockSheet item={sheet.item} onClose={() => setSheet(null)} onDone={done} />}
    {sheet?.kind === "add" && <DetailModal title="Add an item" onClose={() => setSheet(null)}>
      <ItemForm data={data} reload={reload} onSaved={async (id, name) => { await reload(); setFlash(`${name} added.`); setSheet({ kind: "item", itemId: id }); }} />
    </DetailModal>}
    {sheet?.kind === "item" && openItem && <ItemModal item={openItem} loan={loanByItem.get(openItem.id)} data={data} names={names}
      onClose={() => setSheet(null)} reload={reload}
      onAction={(kind) => setSheet({ kind, item: openItem })} />}
  </div>;
}

/* ---------- the quick sheets ---------- */

function SheetError({ text }: { text: string }) {
  return text ? <p className="inv-sheet-error" role="alert">{text}</p> : null;
}

function CheckOutSheet({ item, people, onClose, onDone }: { item: InventoryItem; people: InventoryPerson[]; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const [person, setPerson] = useState<InventoryPerson | null>(null);
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!person) { setError("Choose who is taking it."); return; }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true); setError("");
    const { error: e } = await supabase.rpc("admin_inventory_check_out", { p_item: item.id, p_person: person.id, p_due_on: due || null, p_note: note || null });
    setBusy(false);
    if (e) { setError(e.message); return; }
    await onDone(`${item.name} is checked out to ${person.name}.`);
  }
  return <DetailModal title={`Check out ${item.name}`} onClose={onClose}>
    <form className="inv-sheet" onSubmit={submit}>
      <PersonPicker people={people} value={person} onChange={setPerson} label="Who is taking it?" />
      <label><span className="inv-label">Due back <small>optional</small></span><input type="date" value={due} min={coopToday()} onChange={(e) => setDue(e.target.value)} /></label>
      <label><span className="inv-label">Note <small>optional</small></span><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="For the science fair" /></label>
      <SheetError text={error} />
      <div className="inv-sheet-actions"><button disabled={busy}>{busy ? "Saving…" : "Check out"}</button><button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
    </form>
  </DetailModal>;
}

function CheckInSheet({ item, loan, data, personName, onClose, onDone }: {
  item: InventoryItem; loan: InventoryLoan | undefined; data: InventoryData; personName: (id: string) => string; onClose: () => void; onDone: (m: string) => Promise<void>;
}) {
  const [location, setLocation] = useState(item.location_id);
  const [locationNote, setLocationNote] = useState(item.location_note ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true); setError("");
    const { error: e } = await supabase.rpc("admin_inventory_check_in", { p_item: item.id, p_location: location, p_location_note: locationNote || null, p_note: note || null });
    setBusy(false);
    if (e) { setError(e.message); return; }
    await onDone(`${item.name} is checked in.`);
  }
  return <DetailModal title={`Check in ${item.name}`} onClose={onClose}>
    <form className="inv-sheet" onSubmit={submit}>
      {loan && <p className="inv-sheet-lead">With {personName(loan.borrower_user_id)} since {formatWhen(loan.checked_out_at)}.</p>}
      <PlaceFields data={data} location={location} setLocation={setLocation} note={locationNote} setNote={setLocationNote} label="Put back at" />
      <label><span className="inv-label">Note <small>optional</small></span><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Came back with a scratch" /></label>
      <SheetError text={error} />
      <div className="inv-sheet-actions"><button disabled={busy}>{busy ? "Saving…" : "Check in"}</button><button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
    </form>
  </DetailModal>;
}

function AmountField({ value, onChange, unit, max }: { value: string; onChange: (v: string) => void; unit: string | null; max?: number }) {
  const n = Number(value) || 0;
  const step = (d: number) => { const next = Math.max(0, Math.round((n + d) * 100) / 100); onChange(String(max !== undefined ? Math.min(next, max) : next)); };
  return <div className="inv-amount">
    <button type="button" className="ghost" aria-label="One fewer" onClick={() => step(-1)} disabled={n <= 1}>−</button>
    <label><span className="sr-only">How many</span><input type="number" inputMode="decimal" min="0.01" step="any" value={value} onChange={(e) => onChange(e.target.value)} required /></label>
    <span className="inv-amount-unit">{unit}</span>
    <button type="button" className="ghost" aria-label="One more" onClick={() => step(1)} disabled={max !== undefined && n + 1 > max}>+</button>
  </div>;
}

function UseSheet({ item, people, onClose, onDone }: { item: InventoryItem; people: InventoryPerson[]; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const [amount, setAmount] = useState("1");
  const [person, setPerson] = useState<InventoryPerson | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const have = Number(item.quantity ?? 0);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const n = Number(amount);
    if (!(n > 0)) { setError("Enter how many were taken or used."); return; }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true); setError("");
    const { data: left, error: e } = await supabase.rpc("admin_inventory_use", { p_item: item.id, p_amount: n, p_person: person?.id ?? null, p_note: note || null });
    setBusy(false);
    if (e) { setError(e.message); return; }
    await onDone(`${item.name}: ${formatQuantity(n, item.unit)} taken, ${formatQuantity(left as number, item.unit) || "none"} left.`);
  }
  return <DetailModal title={`Use ${item.name}`} onClose={onClose}>
    <form className="inv-sheet" onSubmit={submit}>
      <p className="inv-sheet-lead">{formatQuantity(have, item.unit)} on hand.</p>
      <AmountField value={amount} onChange={setAmount} unit={item.unit} max={have} />
      <PersonPicker people={people} value={person} onChange={setPerson} label="Who took it?" optional />
      <label><span className="inv-label">Note <small>optional</small></span><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Class party" /></label>
      <SheetError text={error} />
      <div className="inv-sheet-actions"><button disabled={busy}>{busy ? "Saving…" : "Take or use"}</button><button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
    </form>
  </DetailModal>;
}

function RestockSheet({ item, onClose, onDone }: { item: InventoryItem; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const [amount, setAmount] = useState("1");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    const n = Number(amount);
    if (!(n > 0)) { setError("Enter how many were added."); return; }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true); setError("");
    const { data: total, error: e } = await supabase.rpc("admin_inventory_restock", { p_item: item.id, p_amount: n, p_note: note || null });
    setBusy(false);
    if (e) { setError(e.message); return; }
    await onDone(`${item.name} restocked. ${formatQuantity(total as number, item.unit)} on hand.`);
  }
  return <DetailModal title={`Restock ${item.name}`} onClose={onClose}>
    <form className="inv-sheet" onSubmit={submit}>
      <p className="inv-sheet-lead">{formatQuantity(item.quantity, item.unit) || "None"} on hand. How many are you adding?</p>
      <AmountField value={amount} onChange={setAmount} unit={item.unit} />
      <label><span className="inv-label">Note <small>optional</small></span><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Bought at the store" /></label>
      <SheetError text={error} />
      <div className="inv-sheet-actions"><button disabled={busy}>{busy ? "Saving…" : "Restock"}</button><button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
    </form>
  </DetailModal>;
}
