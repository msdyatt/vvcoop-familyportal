// Inventory (Admin, Inventory): shapes, search, status and report rows.
// Pure functions so tests/inventory.test.mjs can run them without a browser.

export type InventoryTracking = "single" | "quantity";
export type InventoryCategory = { id: string; name: string; active: boolean; sort_order: number };
export type InventoryLocation = { id: string; name: string; active: boolean; sort_order: number };
export type InventoryLoan = {
  id: string; item_id: string; borrower_user_id: string; checked_out_at: string; due_on: string | null; note: string | null;
};
export type InventoryItem = {
  id: string; name: string; category_id: string; tracking: InventoryTracking; quantity: number | null; unit: string | null;
  low_stock_at: number | null; location_id: string; location_note: string | null; notes: string | null; value_cents: number | null;
  serial_number: string | null; photo_path: string | null; retired_at: string | null; retired_reason: string | null; updated_at: string;
};
export type InventoryEvent = {
  id: string; item_id: string; action: string; actor_user_id: string | null; person_user_id: string | null; amount: number | null;
  value_cents: number | null; from_location_id: string | null; to_location_id: string | null; note: string | null;
  detail: Record<string, unknown> | null; created_at: string;
};
export type InventoryPerson = { id: string; name: string; email: string; household: string | null };

export type UsageRow = {
  person_id?: string | null; name?: string; item_id?: string; item?: string; category?: string; category_id?: string; unit?: string | null;
  tracking?: InventoryTracking; checkouts: number; uses: number; amount?: number | null; items?: number; people?: number; value_cents: number | null;
};
export type UsageReport = { from: string; to: string; by_person: UsageRow[]; by_person_item: UsageRow[]; by_item: UsageRow[]; by_category: UsageRow[] };

/** Today's date in the co-op's time zone, as YYYY-MM-DD. */
export function coopToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** A count without needless decimals: 3, 2.5, 0.25. */
export function formatAmount(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return String(Math.round(n * 100) / 100);
}

/** "3 bags", "1 box". A quantity item's count with its unit. */
export function formatQuantity(value: number | string | null | undefined, unit: string | null | undefined): string {
  const amount = formatAmount(value);
  if (!amount) return "";
  return unit ? `${amount} ${unit}` : amount;
}

export function isOverdue(loan: Pick<InventoryLoan, "due_on"> | null | undefined, today: string = coopToday()): boolean {
  return Boolean(loan?.due_on && loan.due_on < today);
}

export function isLowStock(item: Pick<InventoryItem, "tracking" | "quantity" | "low_stock_at">): boolean {
  return item.tracking === "quantity" && item.low_stock_at !== null && item.quantity !== null && Number(item.quantity) <= Number(item.low_stock_at);
}

/** What the list shows about an item at a glance. */
export type ItemStatus =
  | { kind: "out"; text: string; overdue: boolean }
  | { kind: "in"; text: string }
  | { kind: "count"; text: string; low: boolean; empty: boolean }
  | { kind: "retired"; text: string };

export function itemStatus(
  item: InventoryItem,
  loan: InventoryLoan | undefined,
  personName: (id: string) => string,
  formatDate: (iso: string) => string,
  today: string = coopToday(),
): ItemStatus {
  if (item.retired_at) return { kind: "retired", text: `Retired${item.retired_reason ? `: ${item.retired_reason}` : ""}` };
  if (item.tracking === "quantity") {
    const empty = Number(item.quantity ?? 0) <= 0;
    return { kind: "count", text: empty ? `None left (${item.unit ?? ""})`.replace(" ()", "") : formatQuantity(item.quantity, item.unit), low: isLowStock(item), empty };
  }
  if (loan) {
    const overdue = isOverdue(loan, today);
    const due = loan.due_on ? (overdue ? `, overdue since ${formatDate(loan.due_on)}` : `, due ${formatDate(loan.due_on)}`) : "";
    return { kind: "out", text: `With ${personName(loan.borrower_user_id)}${due}`, overdue };
  }
  return { kind: "in", text: "In" };
}

/**
 * Quick search for the phone in the closet: every word typed must appear somewhere in the
 * item's name, category, place, shelf or bin, serial number, notes or (if it is out) the
 * borrower's name. Case and extra spaces do not matter.
 */
export function matchesSearch(haystack: (string | null | undefined)[], query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = haystack.filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

/** Dollars from cents for CSV cells (blank when there is no value). */
export function csvDollars(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? "" : (Number(cents) / 100).toFixed(2);
}

/** Most-used items first: check-outs plus uses, then the larger amount, then by name. */
export function mostUsed(rows: UsageRow[], limit = 10): UsageRow[] {
  return [...rows]
    .sort((a, b) => (b.checkouts + b.uses) - (a.checkouts + a.uses) || Number(b.amount ?? 0) - Number(a.amount ?? 0) || String(a.item).localeCompare(String(b.item)))
    .slice(0, limit);
}

/** Usage rows as CSV tables. Amounts and values are plain numbers so a spreadsheet can add them up. */
export function usageCsv(kind: "person" | "person-item" | "item" | "category", rows: UsageRow[]): (string | number | null)[][] {
  const who = (r: UsageRow) => r.name || "No one named";
  switch (kind) {
    case "person":
      return [["Person", "Check-outs", "Times used or taken", "Different items", "Value"],
        ...rows.map((r) => [who(r), r.checkouts, r.uses, r.items ?? 0, csvDollars(r.value_cents)])];
    case "person-item":
      return [["Person", "Item", "Check-outs", "Times used or taken", "Amount used or taken", "Unit", "Value"],
        ...rows.map((r) => [who(r), r.item ?? "", r.checkouts, r.uses, Number(r.amount ?? 0) ? formatAmount(r.amount) : "", r.unit ?? "", csvDollars(r.value_cents)])];
    case "item":
      return [["Item", "Category", "Check-outs", "Times used or taken", "Amount used or taken", "Unit", "People", "Value"],
        ...rows.map((r) => [r.item ?? "", r.category ?? "", r.checkouts, r.uses, Number(r.amount ?? 0) ? formatAmount(r.amount) : "", r.unit ?? "", r.people ?? 0, csvDollars(r.value_cents)])];
    case "category":
      return [["Category", "Check-outs", "Times used or taken", "Different items", "Value"],
        ...rows.map((r) => [r.category ?? "", r.checkouts, r.uses, r.items ?? 0, csvDollars(r.value_cents)])];
  }
}

/** One line of history in plain words, for the item pop-up. */
export function describeEvent(
  event: InventoryEvent,
  item: Pick<InventoryItem, "unit">,
  personName: (id: string) => string,
  placeName: (id: string) => string,
  formatDate: (iso: string) => string,
): string {
  const who = event.person_user_id ? personName(event.person_user_id) : "";
  const amount = formatQuantity(event.amount, item.unit);
  const detail = event.detail ?? {};
  switch (event.action) {
    case "added": return amount ? `Added (${amount})` : "Added";
    case "checked_out": {
      const due = typeof detail.due_on === "string" ? `, due ${formatDate(detail.due_on)}` : "";
      return `Checked out to ${who || "someone"}${due}`;
    }
    case "returned": return `Checked in${who ? ` from ${who}` : ""}`;
    case "used": return `${amount} taken or used${who ? ` by ${who}` : ""}`;
    case "restocked": return `Restocked: ${amount} added`;
    case "moved": {
      const to = event.to_location_id ? placeName(event.to_location_id) : "";
      const note = typeof detail.to_note === "string" && detail.to_note ? ` (${detail.to_note})` : "";
      return `Moved to ${to}${note}`;
    }
    case "retired": return "Retired";
    case "restored": return "Brought back";
    case "edited": {
      const parts: string[] = [];
      if (detail.photo) parts.push(detail.photo === "removed" ? "photo removed" : "photo changed");
      if (Array.isArray(detail.quantity)) parts.push(`count ${formatAmount(detail.quantity[0] as number)} → ${formatAmount(detail.quantity[1] as number)}`);
      if (Array.isArray(detail.name)) parts.push("name");
      if (detail.category) parts.push("category");
      if (Array.isArray(detail.value_cents)) parts.push("value");
      if (Array.isArray(detail.low_stock_at)) parts.push("low-stock level");
      if (Array.isArray(detail.unit)) parts.push("unit");
      if (Array.isArray(detail.tracking)) parts.push("how it is tracked");
      if (detail.notes) parts.push("notes");
      if (detail.serial_number) parts.push("serial number");
      return parts.length ? `Edited: ${parts.join(", ")}` : "Edited";
    }
    default: return event.action;
  }
}
