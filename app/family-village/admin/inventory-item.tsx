"use client";

// One inventory item: its pop-up (details, actions, history), the add/edit form, and the
// two pickers the quick sheets share (person, place).

import { FormEvent, useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "../../../lib/supabase";
import { PRIVATE_BUCKET } from "../../../lib/storage";
import { resizeImage } from "../../../lib/image-resize";
import { formatCents, formatDueDate, formatWhen, parseDollars } from "../../../lib/dues";
import {
  describeEvent, formatAmount, formatQuantity, isOverdue, matchesSearch,
  type InventoryEvent, type InventoryItem, type InventoryLoan, type InventoryPerson,
} from "../../../lib/inventory";
import DetailModal from "../detail-modal";
import type { InventoryData } from "./inventory-tab";

type Names = { person: (id: string) => string; place: (id: string) => string; category: (id: string) => string };
const NEW_PLACE = "__new__";

/* ---------- pickers ---------- */

/** Type a few letters, tap the person. Phone-friendly; no long drop-down. */
export function PersonPicker({ people, value, onChange, label, optional = false }: {
  people: InventoryPerson[]; value: InventoryPerson | null; onChange: (p: InventoryPerson | null) => void; label: string; optional?: boolean;
}) {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => query.trim() ? people.filter((p) => matchesSearch([p.name, p.email, p.household], query)).slice(0, 8) : [], [people, query]);
  if (value) {
    return <div className="inv-field">
      <span className="inv-field-label">{label}</span>
      <div className="inv-person-chosen"><b>{value.name}</b>{value.household && <span>{value.household}</span>}<button type="button" className="ghost" onClick={() => { onChange(null); setQuery(""); }}>Change</button></div>
    </div>;
  }
  return <div className="inv-field">
    <label className="inv-field-label" htmlFor="inv-person-search">{label} {optional && <small>optional</small>}</label>
    <input id="inv-person-search" type="search" autoComplete="off" placeholder="Type a name" value={query} onChange={(e) => setQuery(e.target.value)} />
    {query.trim() && <ul className="inv-person-list">
      {matches.length ? matches.map((p) => <li key={p.id}><button type="button" onClick={() => onChange(p)}><b>{p.name}</b>{p.household && <span>{p.household}</span>}</button></li>)
        : <li className="inv-person-none">No one by that name.</li>}
    </ul>}
  </div>;
}

/** Place select plus shelf or bin. "New place…" lets you name one on the spot. */
export function PlaceFields({ data, location, setLocation, note, setNote, label = "Where it is kept", newPlace, setNewPlace }: {
  data: InventoryData; location: string; setLocation: (v: string) => void; note: string; setNote: (v: string) => void; label?: string;
  newPlace?: string; setNewPlace?: (v: string) => void;
}) {
  const places = data.locations.filter((l) => l.active || l.id === location);
  return <div className="inv-place">
    <label>{label}
      <select value={location} onChange={(e) => setLocation(e.target.value)} required>
        {!location && <option value="">Choose a place</option>}
        {places.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        {setNewPlace && <option value={NEW_PLACE}>New place…</option>}
      </select>
    </label>
    {location === NEW_PLACE && setNewPlace && <label>Name of the new place<input value={newPlace ?? ""} maxLength={80} onChange={(e) => setNewPlace(e.target.value)} placeholder="Church storage closet" required /></label>}
    <label><span className="inv-label">Shelf or bin <small>optional</small></span><input value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} placeholder="Top shelf, bin 4" /></label>
  </div>;
}

/* ---------- add and edit ---------- */

export function ItemForm({ data, item, reload, onSaved, onCancel }: {
  data: InventoryData; item?: InventoryItem; reload: () => Promise<void>; onSaved: (id: string, name: string) => void; onCancel?: () => void;
}) {
  const [name, setName] = useState(item?.name ?? "");
  const [category, setCategory] = useState(item?.category_id ?? data.categories.find((c) => c.active)?.id ?? "");
  const [tracking, setTracking] = useState<"single" | "quantity">(item?.tracking ?? "single");
  const [quantity, setQuantity] = useState(item?.quantity !== null && item?.quantity !== undefined ? formatAmount(item.quantity) : "");
  const [unit, setUnit] = useState(item?.unit ?? "");
  const [low, setLow] = useState(item?.low_stock_at !== null && item?.low_stock_at !== undefined ? formatAmount(item.low_stock_at) : "");
  const [location, setLocation] = useState(item?.location_id ?? data.locations.find((l) => l.active)?.id ?? NEW_PLACE);
  const [newPlace, setNewPlace] = useState("");
  const [locationNote, setLocationNote] = useState(item?.location_note ?? "");
  const [value, setValue] = useState(item?.value_cents !== null && item?.value_cents !== undefined ? (item.value_cents / 100).toFixed(2) : "");
  const [serial, setSerial] = useState(item?.serial_number ?? "");
  const [notes, setNotes] = useState(item?.notes ?? "");
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const cents = value.trim() ? parseDollars(value) : null;
    if (value.trim() && cents === null) { setError("Enter the value as dollars, for example 25 or 4.50."); return; }
    setBusy(true); setError("");
    let place = location;
    if (location === NEW_PLACE) {
      const { data: id, error: e } = await supabase.rpc("admin_inventory_save_location", { p_id: null, p_name: newPlace, p_active: true });
      if (e) { setBusy(false); setError(e.message); return; }
      place = id as string;
      setLocation(place);
    }
    const { data: id, error: e } = await supabase.rpc("admin_inventory_save_item", {
      p_id: item?.id ?? null, p_name: name, p_category: category, p_tracking: tracking,
      p_quantity: tracking === "quantity" ? Number(quantity || 0) : null, p_unit: tracking === "quantity" ? unit : null,
      p_low_stock_at: tracking === "quantity" && low.trim() ? Number(low) : null,
      p_location: place, p_location_note: locationNote || null, p_notes: notes || null, p_value_cents: cents, p_serial_number: serial || null,
    });
    if (e) { setBusy(false); setError(e.message); await reload(); return; }
    if (photo) {
      const problem = await savePhoto(id as string, photo);
      if (problem) { setBusy(false); setError(`Saved, but the photo did not upload: ${problem}`); await reload(); return; }
    }
    setBusy(false);
    onSaved(id as string, name.trim());
  }

  return <form className="inv-sheet inv-form" onSubmit={submit}>
    <label>Name<input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Folding table 3, Candy, Christmas lights" required /></label>
    <label>Category
      <select value={category} onChange={(e) => setCategory(e.target.value)} required>
        {data.categories.filter((c) => c.active || c.id === category).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>
    <fieldset className="inv-tracking">
      <legend>How is it tracked?</legend>
      <label><input type="radio" name="tracking" checked={tracking === "single"} onChange={() => setTracking("single")} />
        <b>One of a kind</b><small>Checked out to someone and brought back. A projector, a tent, table 3.</small></label>
      <label><input type="radio" name="tracking" checked={tracking === "quantity"} onChange={() => setTracking("quantity")} />
        <b>A count</b><small>Gets used up or partly taken. 3 bags of candy, 40 paper plates.</small></label>
    </fieldset>
    {tracking === "quantity" && <div className="inv-form-row">
      <label>How many<input type="number" inputMode="decimal" min="0" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} required /></label>
      <label>Unit<input value={unit} maxLength={30} onChange={(e) => setUnit(e.target.value)} placeholder="bags" required /></label>
      <label><span className="inv-label">Low at <small>optional</small></span><input type="number" inputMode="decimal" min="0" step="any" value={low} onChange={(e) => setLow(e.target.value)} placeholder="2" /></label>
    </div>}
    <PlaceFields data={data} location={location} setLocation={setLocation} note={locationNote} setNote={setLocationNote} newPlace={newPlace} setNewPlace={setNewPlace} />
    <label><span className="inv-label">Photo <small>optional</small></span><input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} /></label>
    <details className="inv-more" open={Boolean(item?.value_cents || item?.serial_number || item?.notes)}>
      <summary>Value, serial number and notes</summary>
      <div className="inv-form-row">
        <label><span className="inv-label">{tracking === "quantity" ? "Value of one" : "Value"} <small>optional</small></span><input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="$0.00" /></label>
        <label><span className="inv-label">Serial number <small>optional</small></span><input value={serial} maxLength={120} onChange={(e) => setSerial(e.target.value)} /></label>
      </div>
      <label><span className="inv-label">Notes <small>optional</small></span><textarea value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} /></label>
    </details>
    {error && <p className="inv-sheet-error" role="alert">{error}</p>}
    <div className="inv-sheet-actions">
      <button disabled={busy}>{busy ? "Saving…" : item ? "Save changes" : "Add item"}</button>
      {onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancel</button>}
    </div>
  </form>;
}

/** Upload a photo for an item and record it; removes the photo it replaced. Returns a problem, or "". */
async function savePhoto(itemId: string, file: File): Promise<string> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return "not signed in";
  const prepared = file.type === "image/png" || file.type === "image/webp" ? file : await resizeImage(file, 1600, 0.85);
  const ext = prepared.type === "image/png" ? "png" : prepared.type === "image/webp" ? "webp" : "jpg";
  const path = `inventory/${itemId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(PRIVATE_BUCKET).upload(path, prepared, { upsert: false, contentType: prepared.type || "image/jpeg" });
  if (error) return error.message;
  const { data: old, error: e } = await supabase.rpc("admin_inventory_set_photo", { p_item: itemId, p_path: path });
  if (e) { await supabase.storage.from(PRIVATE_BUCKET).remove([path]); return e.message; }
  if (old) await supabase.storage.from(PRIVATE_BUCKET).remove([old as string]);
  return "";
}

/* ---------- the pop-up ---------- */

export function ItemModal({ item, loan, data, names, onClose, reload, onAction }: {
  item: InventoryItem; loan: InventoryLoan | undefined; data: InventoryData; names: Names;
  onClose: () => void; reload: () => Promise<void>; onAction: (kind: "checkout" | "checkin" | "use" | "restock") => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "move" | "retire">("view");
  const [history, setHistory] = useState<InventoryEvent[] | null>(null);
  const [extraNames, setExtraNames] = useState<Map<string, string>>(new Map());
  const [message, setMessage] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) return;
      const { data: rows } = await supabase.from("inventory_events")
        .select("id,item_id,action,actor_user_id,person_user_id,amount,value_cents,from_location_id,to_location_id,note,detail,created_at")
        .eq("item_id", item.id).order("created_at", { ascending: false }).limit(200);
      const events = (rows ?? []) as InventoryEvent[];
      // Admins who are not in the people list (none should be, but a former member can be) get their name looked up.
      const known = new Set(data.people.map((p) => p.id));
      const missing = [...new Set(events.flatMap((e) => [e.actor_user_id, e.person_user_id]).filter((id): id is string => Boolean(id) && !known.has(id!)))];
      let extra = new Map<string, string>();
      if (missing.length) {
        const { data: profiles } = await supabase.from("profiles").select("id,display_name,email").in("id", missing);
        extra = new Map((profiles ?? []).map((p: { id: string; display_name: string | null; email: string }) => [p.id, p.display_name || p.email]));
      }
      if (live) { setHistory(events); setExtraNames(extra); }
    })();
    return () => { live = false; };
  }, [item.id, item.updated_at, loan?.id, data.people]);

  const person = (id: string) => extraNames.get(id) ?? names.person(id);
  const photo = item.photo_path ? data.photos.get(item.photo_path) : undefined;
  const overdue = isOverdue(loan);

  async function retire(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
    const { error } = await supabase.rpc("admin_inventory_retire", { p_item: item.id, p_retire: !item.retired_at, p_reason: reason || null });
    if (error) { setMessage(error.message); return; }
    setMode("view"); setMessage(item.retired_at ? "Brought back." : "Retired. It stays in the history and the reports.");
    await reload();
  }

  async function removePhoto() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const { data: old, error } = await supabase.rpc("admin_inventory_set_photo", { p_item: item.id, p_path: null });
    if (error) { setMessage(error.message); return; }
    if (old) await supabase.storage.from(PRIVATE_BUCKET).remove([old as string]);
    await reload();
  }

  if (mode === "edit") {
    return <DetailModal title={`Edit ${item.name}`} onClose={onClose}>
      <ItemForm data={data} item={item} reload={reload} onCancel={() => setMode("view")} onSaved={() => { setMode("view"); setMessage("Saved."); void reload(); }} />
    </DetailModal>;
  }
  if (mode === "move") {
    return <DetailModal title={`Move ${item.name}`} onClose={onClose}>
      <MoveForm item={item} data={data} onCancel={() => setMode("view")} onDone={async () => { setMode("view"); setMessage("Moved."); await reload(); }} />
    </DetailModal>;
  }

  return <DetailModal title={item.name} onClose={onClose}>
    <div className="inv-detail">
      {/* eslint-disable-next-line @next/next/no-img-element -- signed private-bucket URL */}
      {photo && <img className="inv-detail-photo" src={photo} alt={item.name} />}
      <dl className="inv-detail-facts">
        <div><dt>Status</dt><dd className={overdue ? "inv-overdue" : ""}>{item.retired_at ? `Retired: ${item.retired_reason}`
          : item.tracking === "quantity" ? `${formatQuantity(item.quantity, item.unit) || `0 ${item.unit ?? ""}`} on hand${item.low_stock_at !== null ? ` (low at ${formatAmount(item.low_stock_at)})` : ""}`
          : loan ? `With ${person(loan.borrower_user_id)} since ${formatWhen(loan.checked_out_at)}${loan.due_on ? `, due ${formatDueDate(loan.due_on)}${overdue ? " (overdue)" : ""}` : ""}` : "In"}</dd></div>
        <div><dt>Where</dt><dd>{names.place(item.location_id)}{item.location_note ? `, ${item.location_note}` : ""}</dd></div>
        <div><dt>Category</dt><dd>{names.category(item.category_id)}</dd></div>
        {item.value_cents !== null && <div><dt>{item.tracking === "quantity" ? "Value of one" : "Value"}</dt><dd>{formatCents(item.value_cents)}</dd></div>}
        {item.serial_number && <div><dt>Serial number</dt><dd>{item.serial_number}</dd></div>}
        {loan?.note && <div><dt>Check-out note</dt><dd>{loan.note}</dd></div>}
        {item.notes && <div className="inv-detail-notes"><dt>Notes</dt><dd>{item.notes}</dd></div>}
      </dl>
      {message && <p className="dues-flash" role="status">{message}</p>}
      {!item.retired_at && <div className="inv-detail-actions">
        {item.tracking === "single"
          ? loan ? <button onClick={() => onAction("checkin")}>Check in</button> : <button onClick={() => onAction("checkout")}>Check out</button>
          : <><button onClick={() => onAction("use")} disabled={Number(item.quantity ?? 0) <= 0}>Use</button><button onClick={() => onAction("restock")}>Restock</button></>}
        <button className="ghost" onClick={() => setMode("move")}>Move</button>
        <button className="ghost" onClick={() => setMode("edit")}>Edit</button>
      </div>}
      <section className="inv-history">
        <h3>History</h3>
        {history === null ? <p className="inv-empty">Loading…</p> : !history.length ? <p className="inv-empty">Nothing yet.</p>
          : <ol>{history.map((e) => <li key={e.id}>
              <span>{describeEvent(e, item, person, names.place, formatDueDate)}{e.note ? ` · “${e.note}”` : ""}</span>
              <small>{formatWhen(e.created_at)}{e.actor_user_id ? ` · by ${person(e.actor_user_id)}` : ""}</small>
            </li>)}</ol>}
      </section>
      <div className="inv-detail-footer">
        {photo && !item.retired_at && <button className="ghost" onClick={removePhoto}>Remove photo</button>}
        {mode === "retire"
          ? <form className="inv-retire" onSubmit={retire}>
              <label>{item.retired_at ? "Note" : "Why is it being retired?"} {item.retired_at && <small>optional</small>}<input name="reason" maxLength={200} required={!item.retired_at} placeholder={item.retired_at ? "" : "Broken, given away, lost"} /></label>
              <div className="inv-sheet-actions"><button className={item.retired_at ? "" : "danger"}>{item.retired_at ? "Bring back" : "Retire item"}</button><button type="button" className="ghost" onClick={() => setMode("view")}>Cancel</button></div>
            </form>
          : <button className={item.retired_at ? "ghost" : "ghost inv-retire-button"} onClick={() => setMode("retire")} disabled={Boolean(loan)} title={loan ? "Check it in first" : undefined}>
              {item.retired_at ? "Bring back" : "Retire item"}
            </button>}
      </div>
    </div>
  </DetailModal>;
}

function MoveForm({ item, data, onCancel, onDone }: { item: InventoryItem; data: InventoryData; onCancel: () => void; onDone: () => Promise<void> }) {
  const [location, setLocation] = useState(item.location_id);
  const [newPlace, setNewPlace] = useState("");
  const [note, setNote] = useState(item.location_note ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true); setError("");
    let place = location;
    if (location === NEW_PLACE) {
      const { data: id, error: e } = await supabase.rpc("admin_inventory_save_location", { p_id: null, p_name: newPlace, p_active: true });
      if (e) { setBusy(false); setError(e.message); return; }
      place = id as string;
    }
    const { error: e } = await supabase.rpc("admin_inventory_move", { p_item: item.id, p_location: place, p_location_note: note || null, p_note: null });
    setBusy(false);
    if (e) { setError(e.message); return; }
    await onDone();
  }
  return <form className="inv-sheet" onSubmit={submit}>
    <PlaceFields data={data} location={location} setLocation={setLocation} note={note} setNote={setNote} label="Move to" newPlace={newPlace} setNewPlace={setNewPlace} />
    {error && <p className="inv-sheet-error" role="alert">{error}</p>}
    <div className="inv-sheet-actions"><button disabled={busy}>{busy ? "Saving…" : "Move"}</button><button type="button" className="ghost" onClick={onCancel}>Cancel</button></div>
  </form>;
}
