// Inventory helpers (lib/inventory.ts): search, status, overdue, low stock, report rows,
// plus the wiring that puts the Inventory tab in Admin.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

const dir = await mkdtemp(path.join(tmpdir(), "inventory-"));
const source = await readFile(new URL("../lib/inventory.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
await writeFile(path.join(dir, "inventory.mjs"), outputText);
const inv = await import(pathToFileURL(path.join(dir, "inventory.mjs")).href);
const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

const base = {
  id: "i1", name: "Projector", category_id: "c1", tracking: "single", quantity: null, unit: null, low_stock_at: null, location_id: "l1",
  location_note: null, notes: null, value_cents: null, serial_number: null, photo_path: null, retired_at: null, retired_reason: null, updated_at: "",
};
const fmt = (d) => d;
const person = () => "Pat Example";

test("today is taken in co-op time, not UTC", () => {
  // 03:00 UTC on 10 Dec is still 9 Dec in Chicago.
  assert.equal(inv.coopToday(new Date("2026-12-10T03:00:00Z")), "2026-12-09");
});

test("amounts drop needless decimals and carry their unit", () => {
  assert.equal(inv.formatQuantity(3, "bags"), "3 bags");
  assert.equal(inv.formatQuantity("2.50", "lbs"), "2.5 lbs");
  assert.equal(inv.formatQuantity(null, "bags"), "");
  assert.equal(inv.formatAmount(0), "0");
});

test("overdue means the due date has passed, not that it is today", () => {
  assert.equal(inv.isOverdue({ due_on: "2026-12-08" }, "2026-12-09"), true);
  assert.equal(inv.isOverdue({ due_on: "2026-12-09" }, "2026-12-09"), false);
  assert.equal(inv.isOverdue({ due_on: null }, "2026-12-09"), false);
});

test("low stock is at or below the level, for counted items only", () => {
  assert.equal(inv.isLowStock({ tracking: "quantity", quantity: 2, low_stock_at: 2 }), true);
  assert.equal(inv.isLowStock({ tracking: "quantity", quantity: 3, low_stock_at: 2 }), false);
  assert.equal(inv.isLowStock({ tracking: "quantity", quantity: 0, low_stock_at: null }), false);
  assert.equal(inv.isLowStock({ tracking: "single", quantity: null, low_stock_at: null }), false);
});

test("status says who has it, and flags overdue", () => {
  const loan = { id: "o1", item_id: "i1", borrower_user_id: "p1", checked_out_at: "", due_on: "2026-12-01", note: null };
  assert.deepEqual(inv.itemStatus(base, undefined, person, fmt, "2026-12-09"), { kind: "in", text: "In" });
  const out = inv.itemStatus(base, loan, person, fmt, "2026-12-09");
  assert.equal(out.kind, "out");
  assert.equal(out.overdue, true);
  assert.match(out.text, /^With Pat Example, overdue since 2026-12-01$/);
  const candy = { ...base, tracking: "quantity", quantity: 1, unit: "bags", low_stock_at: 2 };
  assert.deepEqual(inv.itemStatus(candy, undefined, person, fmt, "2026-12-09"), { kind: "count", text: "1 bags", low: true, empty: false });
  assert.equal(inv.itemStatus({ ...candy, quantity: 0 }, undefined, person, fmt).empty, true);
  assert.equal(inv.itemStatus({ ...base, retired_at: "x", retired_reason: "Broken" }, undefined, person, fmt).text, "Retired: Broken");
});

test("search needs every word somewhere, in any case", () => {
  const hay = ["Christmas lights", "Decor", "Church storage closet", "Bin 4"];
  assert.equal(inv.matchesSearch(hay, ""), true);
  assert.equal(inv.matchesSearch(hay, "lights  BIN"), true);
  assert.equal(inv.matchesSearch(hay, "lights garage"), false);
});

test("most used ranks check-outs plus uses", () => {
  const rows = [
    { item: "A", checkouts: 1, uses: 0, value_cents: null },
    { item: "B", checkouts: 0, uses: 3, amount: 5, value_cents: null },
    { item: "C", checkouts: 2, uses: 1, value_cents: null },
  ];
  assert.deepEqual(inv.mostUsed(rows).map((r) => r.item), ["B", "C", "A"]);
  assert.equal(inv.mostUsed(rows, 1).length, 1);
});

test("usage CSV rows have plain numbers and name the unnamed", () => {
  const rows = inv.usageCsv("person-item", [{ name: "", item: "Candy", unit: "bags", checkouts: 0, uses: 2, amount: 2.5, value_cents: 1000 }]);
  assert.deepEqual(rows[0], ["Person", "Item", "Check-outs", "Times used or taken", "Amount used or taken", "Unit", "Value"]);
  assert.deepEqual(rows[1], ["No one named", "Candy", 0, 2, "2.5", "bags", "10.00"]);
  assert.equal(inv.usageCsv("category", [{ category: "Decor", checkouts: 1, uses: 0, items: 1, value_cents: null }])[1][4], "");
});

test("history lines read as plain sentences", () => {
  const e = (action, extra = {}) => ({ id: "e", item_id: "i1", action, actor_user_id: null, person_user_id: "p1", amount: null, value_cents: null,
    from_location_id: null, to_location_id: null, note: null, detail: null, created_at: "", ...extra });
  const place = () => "Garage";
  assert.equal(inv.describeEvent(e("checked_out", { detail: { due_on: "2026-12-20" } }), base, person, place, fmt), "Checked out to Pat Example, due 2026-12-20");
  assert.equal(inv.describeEvent(e("used", { amount: 2 }), { unit: "bags" }, person, place, fmt), "2 bags taken or used by Pat Example");
  assert.equal(inv.describeEvent(e("moved", { person_user_id: null, to_location_id: "l2", detail: { to_note: "Shelf 2" } }), base, person, place, fmt), "Moved to Garage (Shelf 2)");
  assert.equal(inv.describeEvent(e("edited", { detail: { quantity: [3, 7], value_cents: [400, 450] } }), base, person, place, fmt), "Edited: count 3 → 7, value");
});

test("Inventory is an Admin tab with its own sidebar group", async () => {
  const workspace = await read("app/family-village/admin/workspace.tsx");
  assert.match(workspace, /"inventory"/);
  assert.match(workspace, /<InventoryTab \/>/);
  const nav = await read("lib/desktop-nav.ts");
  assert.match(nav, /id: "inventory", label: "Inventory"/);
  const layout = await read("app/layout.tsx");
  assert.match(layout, /import "\.\/inventory\.css";/);
});

test("inventory styles use role tokens, never raw colours", async () => {
  const css = await read("app/inventory.css");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(css, /rgba\(\s*11\s*,\s*42\s*,\s*61/);
  assert.doesNotMatch(css, /var\(--navy\)|var\(--terracotta\)/);
});
