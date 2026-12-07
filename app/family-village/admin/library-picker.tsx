"use client";

import { useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "../../../lib/supabase";
import DetailModal from "../detail-modal";
import { fileTypeLabel } from "../classes/file-type";
import { fetchAll } from "../../../lib/fetch-all";
import type { LibraryFile } from "./library-tab";

/**
 * Put library files on one class, from the class's side: the administrator picks files from the
 * library (searching by title or folder), says whether the class gets them as handouts or as
 * teacher-only curriculum, and they appear on the class. Files already on the class are not offered.
 */
export default function LibraryPicker({ classId, classTitle, actorUserId, onClose, onAdded }: {
  classId: string; classTitle: string; actorUserId: string; onClose: () => void; onAdded: (message: string) => void;
}) {
  const [files, setFiles] = useState<LibraryFile[] | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [kind, setKind] = useState<"curriculum" | "handout">("curriculum");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    let cancelled = false;
    (async () => {
      const [library, onClass] = await Promise.all([
        fetchAll<LibraryFile>((from, to) => supabase.from("library_files").select("id,title,storage_path,folder,created_at").order("title").order("id").range(from, to)),
        supabase.from("documents").select("library_file_id").eq("class_id", classId).not("library_file_id", "is", null),
      ]);
      if (cancelled) return;
      const already = new Set(((onClass.data ?? []) as { library_file_id: string }[]).map((row) => row.library_file_id));
      setFiles(library.filter((file) => !already.has(file.id)));
    })();
    return () => { cancelled = true; };
  }, [classId]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (files ?? []).filter((file) => !needle || `${file.title} ${file.folder ?? ""}`.toLowerCase().includes(needle)).slice(0, 200);
  }, [files, query]);

  async function add() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !files || !picked.size) return;
    setBusy(true); setProblem("");
    const rows = files.filter((file) => picked.has(file.id)).map((file) => ({
      class_id: classId, kind, title: file.title, storage_path: file.storage_path, library_file_id: file.id, uploaded_by_user_id: actorUserId,
    }));
    const { error } = await supabase.from("documents").insert(rows);
    setBusy(false);
    if (error) { setProblem(error.message); return; }
    onAdded(`Added ${rows.length} ${rows.length === 1 ? "file" : "files"} to ${classTitle}.`);
    onClose();
  }

  return <DetailModal title={`Add library files to ${classTitle}`} onClose={onClose}>
    <div className="portal-form">
      <label><span className="field-caption">Find a file</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search title or folder" /></label>
      <label><span className="field-caption">This class gets them as</span>
        <select value={kind} onChange={(event) => setKind(event.target.value as "curriculum" | "handout")} disabled={busy}>
          <option value="curriculum">Teachers only (curriculum)</option>
          <option value="handout">Families and teachers (handout)</option>
        </select>
      </label>
      {files === null && <p className="portal-empty">Loading the library…</p>}
      {files !== null && !files.length && <p className="portal-empty">Every library file is already on this class, or the library is empty. Add files under Library.</p>}
      <div className="portal-stack portal-stack-tight">
        {visible.map((file) => <label key={file.id} className="teacher-class">
          <span><input type="checkbox" checked={picked.has(file.id)} disabled={busy}
            onChange={(event) => setPicked((current) => { const next = new Set(current); if (event.target.checked) next.add(file.id); else next.delete(file.id); return next; })} /> <b>{file.title}</b></span>
          <span>{fileTypeLabel(file.storage_path)}{file.folder ? ` · ${file.folder}` : ""}</span>
        </label>)}
      </div>
      <div className="row-actions">
        <button type="button" onClick={add} disabled={busy || !picked.size}>{busy ? "Adding…" : `Add ${picked.size || ""} to class`.replace("  ", " ")}</button>
        <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
      </div>
      {problem && <p className="admin-form-status" role="alert">{problem}</p>}
    </div>
  </DetailModal>;
}
