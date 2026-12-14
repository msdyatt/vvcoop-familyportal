"use client";

import { ChangeEvent, FormEvent, useState } from "react";
import { functionErrorMessage, getSupabaseBrowserClient } from "../../../lib/supabase";
import { downloadBlob } from "../../../lib/csv";
import { IMPORT_GRADES, ImportResult, NewAdult, NewChild, NewFamily, parseCsv, readFamilyRows } from "../../../lib/family-import";
import { readXlsx } from "../../../lib/xlsx-read";
import DetailModal from "../detail-modal";

/** Who is already in the portal, so the preview can say so before anything is sent to the server. */
export type KnownHouseholds = { emails: Map<string, string>; names: Set<string> };

/** Saves one household without emailing anyone. Returns a sentence about what happened. */
async function addFamily(family: NewFamily): Promise<{ ok: boolean; message: string }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { ok: false, message: "The portal is not connected to Supabase." };
  const { data, error } = await supabase.functions.invoke("invite-family-admin", { body: { action: "add-family", family } });
  if (error || data?.error) return { ok: false, message: await functionErrorMessage(error, data, "That family could not be added.") };
  const attached = (data?.attached ?? []) as string[];
  const restored = (data?.restored ?? []) as string[];
  const notes = [
    attached.length ? `${attached.join(", ")} already had a login, so they can see this household now.` : "",
    restored.length ? `${restored.join(", ")} had been removed before; access comes back when you send the invitation.` : "",
  ].filter(Boolean);
  return { ok: true, message: notes.join(" ") || "Added." };
}

const NO_ADULT: NewAdult = { name: "", email: "", phone: "", emergencyName: "", emergencyPhone: "" };
const NO_CHILD: NewChild = { firstName: "", lastName: "", birthdate: "", grade: "" };

export function AddFamilyModal({ onClose, onAdded }: { onClose: () => void; onAdded: (message: string) => void }) {
  const [familyName, setFamilyName] = useState("");
  const [adults, setAdults] = useState<NewAdult[]>([{ ...NO_ADULT }]);
  const [children, setChildren] = useState<NewChild[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const setAdult = (index: number, patch: Partial<NewAdult>) => setAdults((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const setChild = (index: number, patch: Partial<NewChild>) => setChildren((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setProblem("");
    const result = await addFamily({ familyName: familyName.trim(), adults, children });
    setBusy(false);
    if (!result.ok) { setProblem(result.message); return; }
    onAdded(`Added the ${familyName.trim()} household. No email has been sent. ${result.message === "Added." ? "" : result.message}`.trim());
  }

  return <DetailModal title="Add a family" onClose={onClose}>
    <p className="field-note">Nothing is emailed until you choose Send invitation.</p>
    <form className="intake-form" onSubmit={save}>
      <label><span className="field-caption">Family name</span><input required value={familyName} onChange={(event) => setFamilyName(event.target.value)} placeholder="Rivera" disabled={busy} /></label>

      {adults.map((adult, index) => <fieldset key={index}>
        <legend>{index === 0 ? "Family administrator" : "Another adult"}</legend>
        <label><span className="field-caption">Full name</span><input required value={adult.name} onChange={(event) => setAdult(index, { name: event.target.value })} disabled={busy} /></label>
        <label><span className="field-caption">Email</span><input required type="email" value={adult.email} onChange={(event) => setAdult(index, { email: event.target.value })} disabled={busy} /></label>
        <label><span className="field-caption">Phone</span><input type="tel" value={adult.phone} onChange={(event) => setAdult(index, { phone: event.target.value })} disabled={busy} /></label>
        <label><span className="field-caption">Emergency contact</span><input value={adult.emergencyName} onChange={(event) => setAdult(index, { emergencyName: event.target.value })} disabled={busy} /></label>
        <label><span className="field-caption">Emergency phone</span><input type="tel" value={adult.emergencyPhone} onChange={(event) => setAdult(index, { emergencyPhone: event.target.value })} disabled={busy} /></label>
        {index > 0 && <button type="button" className="ghost" onClick={() => setAdults((rows) => rows.filter((_, i) => i !== index))} disabled={busy}>Take this adult off</button>}
      </fieldset>)}
      <button type="button" className="ghost" onClick={() => setAdults((rows) => [...rows, { ...NO_ADULT }])} disabled={busy}>Add another adult</button>

      {children.map((child, index) => <fieldset key={index}>
        <legend>Child</legend>
        <label><span className="field-caption">First name</span><input required value={child.firstName} onChange={(event) => setChild(index, { firstName: event.target.value })} disabled={busy} /></label>
        <label><span className="field-caption">Last name, if different</span><input value={child.lastName} onChange={(event) => setChild(index, { lastName: event.target.value })} disabled={busy} /></label>
        <label><span className="field-caption">Birthdate</span><input type="date" value={child.birthdate} onChange={(event) => setChild(index, { birthdate: event.target.value })} disabled={busy} /></label>
        <label><span className="field-caption">Grade</span><select value={child.grade} onChange={(event) => setChild(index, { grade: event.target.value })} disabled={busy}>
          <option value="">From birthdate</option>
          {IMPORT_GRADES.map((grade) => <option key={grade} value={grade}>{grade}</option>)}
        </select></label>
        <button type="button" className="ghost" onClick={() => setChildren((rows) => rows.filter((_, i) => i !== index))} disabled={busy}>Take this child off</button>
      </fieldset>)}
      <button type="button" className="ghost" onClick={() => setChildren((rows) => [...rows, { ...NO_CHILD }])} disabled={busy}>Add a child</button>

      {problem && <p className="admin-form-status" role="alert">{problem}</p>}
      <div className="intake-actions">
        <button disabled={busy}>{busy ? "Adding…" : "Add family"}</button>
        <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
      </div>
    </form>
  </DetailModal>;
}

/** The rows of a .xlsx or .csv file. Excel does not always save CSV as UTF-8; anything that is not is read as the usual Windows encoding. */
async function readRows(file: File): Promise<string[][]> {
  const bytes = await file.arrayBuffer();
  if (/\.xlsx$/i.test(file.name)) return await readXlsx(bytes);
  try { return parseCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return parseCsv(new TextDecoder("windows-1252").decode(bytes)); }
}

/** Marks households whose adults are already in the portal, so they are skipped. */
function checkAgainstPortal(result: ImportResult, known: KnownHouseholds): ImportResult {
  return {
    ...result,
    families: result.families.map((family) => ({
      ...family,
      problems: [
        ...family.problems,
        ...family.adults.filter((adult) => known.emails.has(adult.email))
          .map((adult) => ({ row: family.rows[0], message: `${adult.email} is already in the ${known.emails.get(adult.email)} household.` })),
      ],
    })),
  };
}

export function ImportFamiliesModal({ known, onClose, onImported }: { known: KnownHouseholds; onClose: () => void; onImported: () => void }) {
  const [result, setResult] = useState<ImportResult | null>(null);
  const [outcomes, setOutcomes] = useState<{ label: string; ok: boolean; message: string }[]>([]);
  const [progress, setProgress] = useState("");
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState("");

  const ready = result?.families.filter((family) => !family.problems.length) ?? [];
  const skipped = result?.families.filter((family) => family.problems.length) ?? [];
  const busy = Boolean(progress);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setProblem(""); setResult(null); setOutcomes([]); setDone(false);
    if (!/\.(xlsx|csv)$/i.test(file.name)) { setProblem("Choose an Excel (.xlsx) or CSV file. From Numbers or Google Sheets, export to Excel first."); return; }
    if (file.size > 3_000_000) { setProblem("That file is too large to be a family list."); return; }
    try { setResult(checkAgainstPortal(readFamilyRows(await readRows(file)), known)); }
    catch (error) { setProblem(error instanceof Error ? error.message : "That file could not be read."); }
  }

  async function downloadTemplate() {
    setProblem("");
    const response = await fetch("/family-import-template.xlsx").catch(() => null);
    if (!response?.ok) { setProblem("The template could not be downloaded. Try again."); return; }
    downloadBlob("family-import-template.xlsx", await response.blob());
  }

  async function run() {
    const rows: { label: string; ok: boolean; message: string }[] = [];
    for (const [index, family] of ready.entries()) {
      setProgress(`Adding ${index + 1} of ${ready.length}…`);
      const { familyName, adults, children, label } = family;
      rows.push({ label, ...(await addFamily({ familyName, adults, children })) });
      setOutcomes([...rows]);
    }
    setProgress("");
    setDone(true);
    onImported();
  }

  const added = outcomes.filter((outcome) => outcome.ok).length;

  return <DetailModal title="Import families" onClose={() => { if (!busy) onClose(); }}>
    <p className="field-note">Fill in the template, one row per person, then choose the file here. Nothing is emailed.</p>
    <div className="intake-actions">
      <button type="button" className="ghost" onClick={downloadTemplate} disabled={busy}>Download the template</button>
      <label className="file-drop"><span className="field-caption">Filled-in spreadsheet (.xlsx or .csv)</span><input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={choose} disabled={busy} /></label>
    </div>
    {problem && <p className="admin-form-status" role="alert">{problem}</p>}
    {result?.problems.map((item) => <p key={`${item.row}-${item.message}`} className="admin-form-status" role="alert">Row {item.row}: {item.message}</p>)}

    {result && !result.families.length && !result.problems.length && <p className="admin-form-status" role="status">There is nobody in that file yet. Fill in the rows under the column names.</p>}

    {result && !done && <>
      {ready.length > 0 && <>
        <p className="card-kicker">Ready to add ({ready.length})</p>
        <ul className="intake-list">{ready.map((family) => <li key={family.key}>
          <b>{family.label}</b>
          <span>{family.adults.map((adult) => `${adult.name} (${adult.email})`).join(", ")}</span>
          <span>{family.children.length ? family.children.map((child) => child.firstName).join(", ") : "No children"}</span>
          {family.note && <span className="intake-warning">{family.note}</span>}
          {known.names.has(family.familyName.toLowerCase()) && <span className="intake-warning">There is already a {family.familyName} household. This will add a second one.</span>}
        </li>)}</ul>
      </>}
      {skipped.length > 0 && <>
        <p className="card-kicker">Left out until fixed ({skipped.length})</p>
        <ul className="intake-list">{skipped.map((family) => <li key={family.key}>
          <b>{family.label}</b>
          {family.problems.map((item) => <span key={`${item.row}-${item.message}`} className="intake-warning">Row {item.row}: {item.message}</span>)}
        </li>)}</ul>
      </>}
    </>}

    {done && <p className="admin-form-status" role="status">Added {added} of {outcomes.length} household{outcomes.length === 1 ? "" : "s"}. No email has been sent.</p>}
    {outcomes.length > 0 && <ul className="intake-list">{outcomes.filter((outcome) => !outcome.ok || outcome.message !== "Added.").map((outcome, index) => <li key={index}>
      <b>{outcome.label}</b><span className={outcome.ok ? undefined : "intake-warning"}>{outcome.message}</span>
    </li>)}</ul>}

    <div className="intake-actions">
      {!done && <button type="button" onClick={run} disabled={busy || !ready.length}>{progress || `Add ${ready.length || ""} famil${ready.length === 1 ? "y" : "ies"}`}</button>}
      <button type="button" className="ghost" onClick={onClose} disabled={busy}>{done ? "Close" : "Cancel"}</button>
    </div>
  </DetailModal>;
}
