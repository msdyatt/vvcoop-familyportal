"use client";

// Admin, Inventory, Places and categories: add, rename and hide. A hidden one stays on the
// items that already use it; it is just not offered for new ones.

import { FormEvent, useState } from "react";
import { getSupabaseBrowserClient } from "../../../lib/supabase";
import type { InventoryData } from "./inventory-tab";

type Row = { id: string; name: string; active: boolean };

function ListEditor({ title, hint, rows, used, rpc, placeholder, reload }: {
  title: string; hint: string; rows: Row[]; used: Map<string, number>; rpc: string; placeholder: string; reload: () => Promise<void>;
}) {
  const [adding, setAdding] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState("");

  async function save(id: string | null, name: string, active: boolean) {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return false;
    const { error: e } = await supabase.rpc(rpc, { p_id: id, p_name: name, p_active: active });
    if (e) { setError(e.message); return false; }
    setError("");
    await reload();
    return true;
  }
  async function add(event: FormEvent) {
    event.preventDefault();
    if (await save(null, adding, true)) setAdding("");
  }

  return <section className="inv-report inv-lists">
    <header><div><h3>{title}</h3><p>{hint}</p></div></header>
    <ul>
      {rows.map((row) => <li key={row.id} className={row.active ? "" : "inv-hidden"}>
        {editing?.id === row.id
          ? <form onSubmit={async (e) => { e.preventDefault(); if (await save(row.id, editing.name, row.active)) setEditing(null); }}>
              <input aria-label={`New name for ${row.name}`} value={editing.name} onChange={(e) => setEditing({ id: row.id, name: e.target.value })} required />
              <button>Save</button><button type="button" className="ghost" onClick={() => setEditing(null)}>Cancel</button>
            </form>
          : <>
              <span><b>{row.name}</b><small>{used.get(row.id) ?? 0} item{used.get(row.id) === 1 ? "" : "s"}{row.active ? "" : " · hidden"}</small></span>
              <button className="ghost" onClick={() => setEditing({ id: row.id, name: row.name })}>Rename</button>
              <button className="ghost" onClick={() => void save(row.id, row.name, !row.active)}>{row.active ? "Hide" : "Show"}</button>
            </>}
      </li>)}
    </ul>
    <form className="inv-lists-add" onSubmit={add}>
      <label><span className="sr-only">New</span><input value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={placeholder} required /></label>
      <button>Add</button>
    </form>
    {error && <p className="inv-sheet-error" role="alert">{error}</p>}
  </section>;
}

export default function InventoryLists({ data, reload }: { data: InventoryData; reload: () => Promise<void> }) {
  const count = (key: "location_id" | "category_id") => {
    const m = new Map<string, number>();
    for (const item of data.items) if (!item.retired_at) m.set(item[key], (m.get(item[key]) ?? 0) + 1);
    return m;
  };
  return <div className="inv-reports">
    <ListEditor title="Places" hint="Where things are kept. Each item also has its own shelf or bin note." rows={data.locations} used={count("location_id")}
      rpc="admin_inventory_save_location" placeholder="New place, for example a member's garage" reload={reload} />
    <ListEditor title="Categories" hint="Used to sort the list and the reports." rows={data.categories} used={count("category_id")}
      rpc="admin_inventory_save_category" placeholder="New category" reload={reload} />
  </div>;
}
