"use client";

// Admin, Inventory, Reports: who has what right now (overdue first), the low-stock list,
// and usage over a date range by person, by person and item, by item and by category,
// with the most-used items. Every table downloads as CSV.

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "../../../lib/supabase";
import { downloadCsv, toCsv } from "../../../lib/csv";
import { formatCents, formatDueDate, formatWhen } from "../../../lib/dues";
import {
  coopToday, formatAmount, formatQuantity, isLowStock, isOverdue, mostUsed, usageCsv, type UsageReport, type UsageRow,
} from "../../../lib/inventory";
import { useInventoryNames, type InventoryData } from "./inventory-tab";

function shiftDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function Section({ title, note, onCsv, children }: { title: string; note?: string; onCsv?: () => void; children: React.ReactNode }) {
  return <section className="inv-report">
    <header><div><h3>{title}</h3>{note && <p>{note}</p>}</div>{onCsv && <button className="ghost" onClick={onCsv}>Download CSV</button>}</header>
    {children}
  </section>;
}

const value = (cents: number | null | undefined) => (cents === null || cents === undefined ? "" : formatCents(cents));
const who = (r: UsageRow) => r.name || "No one named";

export default function InventoryReports({ data }: { data: InventoryData }) {
  const names = useInventoryNames(data);
  const today = coopToday();
  const [range, setRange] = useState(() => ({ from: shiftDays(today, -29), to: today }));
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !range.from || !range.to) return;
    const { data: result, error: e } = await supabase.rpc("admin_inventory_usage", { p_from: range.from, p_to: range.to });
    if (e) { setError(e.message); setReport(null); return; }
    setError(""); setReport(result as UsageReport);
  }, [range]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch when the range changes
  useEffect(() => { void load(); }, [load]);

  const items = useMemo(() => new Map(data.items.map((i) => [i.id, i])), [data.items]);
  const out = useMemo(() => [...data.loans].sort((a, b) =>
    Number(isOverdue(b, today)) - Number(isOverdue(a, today)) || String(a.due_on ?? "9999").localeCompare(String(b.due_on ?? "9999"))), [data.loans, today]);
  const low = useMemo(() => data.items.filter((i) => !i.retired_at && i.tracking === "quantity" && (isLowStock(i) || Number(i.quantity ?? 0) <= 0))
    .sort((a, b) => a.name.localeCompare(b.name)), [data.items]);
  const top = useMemo(() => mostUsed(report?.by_item ?? []), [report]);
  const stamp = `${range.from}-to-${range.to}`;

  return <div className="inv-reports">
    <Section title="Checked out now" note={out.length ? `${out.length} out, ${out.filter((l) => isOverdue(l, today)).length} overdue.` : "Nothing is checked out."}
      onCsv={out.length ? () => downloadCsv(`inventory-checked-out-${today}.csv`, toCsv([["Item", "Person", "Checked out", "Due back", "Overdue", "Where it lives", "Note"],
        ...out.map((l) => [items.get(l.item_id)?.name ?? "", names.person(l.borrower_user_id), l.checked_out_at.slice(0, 10), l.due_on ?? "", isOverdue(l, today) ? "Yes" : "",
          items.get(l.item_id) ? names.place(items.get(l.item_id)!.location_id) : "", l.note ?? ""])])) : undefined}>
      {out.length > 0 && <div className="inv-table-wrap"><table className="inv-table">
        <thead><tr><th>Item</th><th>Who has it</th><th>Since</th><th>Due back</th></tr></thead>
        <tbody>{out.map((l) => <tr key={l.id} className={isOverdue(l, today) ? "inv-overdue" : ""}>
          <td>{items.get(l.item_id)?.name}</td><td>{names.person(l.borrower_user_id)}</td><td>{formatWhen(l.checked_out_at)}</td>
          <td>{l.due_on ? `${formatDueDate(l.due_on)}${isOverdue(l, today) ? " (overdue)" : ""}` : "—"}</td>
        </tr>)}</tbody>
      </table></div>}
    </Section>

    <Section title="Low stock" note={low.length ? "Items at or below their low-stock level, or empty." : "Nothing is low."}
      onCsv={low.length ? () => downloadCsv(`inventory-low-stock-${today}.csv`, toCsv([["Item", "On hand", "Unit", "Low at", "Place", "Shelf or bin"],
        ...low.map((i) => [i.name, formatAmount(i.quantity), i.unit ?? "", formatAmount(i.low_stock_at), names.place(i.location_id), i.location_note ?? ""])])) : undefined}>
      {low.length > 0 && <div className="inv-table-wrap"><table className="inv-table">
        <thead><tr><th>Item</th><th>On hand</th><th>Low at</th><th>Where</th></tr></thead>
        <tbody>{low.map((i) => <tr key={i.id}><td>{i.name}</td><td>{formatQuantity(i.quantity, i.unit) || `0 ${i.unit ?? ""}`}</td><td>{formatAmount(i.low_stock_at) || "—"}</td>
          <td>{names.place(i.location_id)}{i.location_note ? `, ${i.location_note}` : ""}</td></tr>)}</tbody>
      </table></div>}
    </Section>

    <section className="inv-report inv-range">
      <h3>Usage</h3>
      <p>Check-outs, and amounts taken or used, between two dates. Value is the value of what was used plus the value of things checked out, where a value is set.</p>
      <div className="inv-range-fields">
        <label>From<input type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
        <label>To<input type="date" value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
        <div className="inv-range-quick">
          <button className="ghost" onClick={() => setRange({ from: shiftDays(today, -29), to: today })}>Last 30 days</button>
          <button className="ghost" onClick={() => setRange({ from: `${today.slice(0, 4)}-01-01`, to: today })}>This year</button>
        </div>
      </div>
      {error && <p className="inv-sheet-error" role="alert">{error}</p>}
    </section>

    {report && <>
      <Section title="Most used" note={top.length ? "Check-outs plus times taken or used." : "Nothing was checked out or used in these dates."}
        onCsv={top.length ? () => downloadCsv(`inventory-most-used-${stamp}.csv`, toCsv(usageCsv("item", top))) : undefined}>
        {top.length > 0 && <ol className="inv-top">{top.map((r) => <li key={r.item_id}><b>{r.item}</b>
          <span>{[r.checkouts ? `${r.checkouts} check-out${r.checkouts === 1 ? "" : "s"}` : "", r.uses ? `${r.uses} time${r.uses === 1 ? "" : "s"} used (${formatQuantity(r.amount, r.unit)})` : ""].filter(Boolean).join(", ")}</span></li>)}</ol>}
      </Section>

      <UsageTable title="By person" rows={report.by_person} csv={() => downloadCsv(`inventory-usage-by-person-${stamp}.csv`, toCsv(usageCsv("person", report.by_person)))}
        head={["Person", "Check-outs", "Times used", "Items", "Value"]} cells={(r) => [who(r), r.checkouts, r.uses, r.items ?? 0, value(r.value_cents)]} />
      <UsageTable title="Who used what" rows={report.by_person_item} csv={() => downloadCsv(`inventory-usage-by-person-and-item-${stamp}.csv`, toCsv(usageCsv("person-item", report.by_person_item)))}
        head={["Person", "Item", "Check-outs", "Amount used", "Value"]} cells={(r) => [who(r), r.item ?? "", r.checkouts, Number(r.amount ?? 0) ? formatQuantity(r.amount, r.unit) : "", value(r.value_cents)]} />
      <UsageTable title="By item" rows={report.by_item} csv={() => downloadCsv(`inventory-usage-by-item-${stamp}.csv`, toCsv(usageCsv("item", report.by_item)))}
        head={["Item", "Check-outs", "Amount used", "People", "Value"]} cells={(r) => [r.item ?? "", r.checkouts, Number(r.amount ?? 0) ? formatQuantity(r.amount, r.unit) : "", r.people ?? 0, value(r.value_cents)]} />
      <UsageTable title="By category" rows={report.by_category} csv={() => downloadCsv(`inventory-usage-by-category-${stamp}.csv`, toCsv(usageCsv("category", report.by_category)))}
        head={["Category", "Check-outs", "Times used", "Items", "Value"]} cells={(r) => [r.category ?? "", r.checkouts, r.uses, r.items ?? 0, value(r.value_cents)]} />
    </>}
  </div>;
}

function UsageTable({ title, rows, head, cells, csv }: { title: string; rows: UsageRow[]; head: string[]; cells: (r: UsageRow) => (string | number)[]; csv: () => void }) {
  return <Section title={title} note={rows.length ? undefined : "Nothing in these dates."} onCsv={rows.length ? csv : undefined}>
    {rows.length > 0 && <div className="inv-table-wrap"><table className="inv-table">
      <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{cells(r).map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
    </table></div>}
  </Section>;
}
