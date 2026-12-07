"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "../../../lib/supabase";
import { PRIVATE_BUCKET, getSignedFileUrl, uploadPrivateFile } from "../../../lib/storage";
import DetailModal from "../detail-modal";
import { ConfirmDeleteModal } from "./admin-ui";
import { fileTypeLabel } from "../classes/file-type";
import { fetchAll } from "../../../lib/fetch-all";

/** What the bucket accepts (see 20260827122320_bucket_upload_limits.sql); anything else is skipped with a note rather than failing halfway. */
const ALLOWED = new Set(["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "csv", "jpg", "jpeg", "png", "webp", "gif"]);
const MAX_BYTES = 20 * 1024 * 1024;
const PAGE = 100;

export type LibraryFile = { id: string; title: string; storage_path: string; folder: string | null; created_at: string };
type Placement = { id: string; library_file_id: string; class_id: string; kind: string };
type ClassOption = { id: string; title: string; school_year_id: string | null; active: boolean };
type Year = { id: string; label: string; is_current: boolean };

/** A file name turned into a starting title: "week_4-spelling.pdf" becomes "week 4 spelling". */
export function titleFromFileName(name: string) {
  return name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Untitled";
}

function extensionOf(name: string) { return name.split(".").pop()?.toLowerCase() ?? ""; }

/**
 * The co-op's document library: every file the administrators hold, whether or not it is on a
 * class yet. Files can be added many at a time (or a whole folder, whose folder names become the
 * library's folders), then put on the classes that use them as a family handout or as
 * teacher-only curriculum. Anything a teacher adds to their own class lands here too.
 */
export default function LibraryTab({ actorUserId }: { actorUserId: string }) {
  const [files, setFiles] = useState<LibraryFile[]>([]);
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [years, setYears] = useState<Year[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [folderFilter, setFolderFilter] = useState("all");
  const [showFilter, setShowFilter] = useState<"all" | "unassigned" | "assigned">("all");
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [status, setStatus] = useState("");
  const [folderForUpload, setFolderForUpload] = useState("");
  const [assigning, setAssigning] = useState<LibraryFile | null>(null);
  const [editing, setEditing] = useState<LibraryFile | null>(null);
  const [deleting, setDeleting] = useState<LibraryFile | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const [fileRows, placementRows, classRows, yearRows] = await Promise.all([
      fetchAll<LibraryFile>((from, to) => supabase.from("library_files").select("id,title,storage_path,folder,created_at").order("created_at", { ascending: false }).order("id").range(from, to)),
      fetchAll<Placement>((from, to) => supabase.from("documents").select("id,library_file_id,class_id,kind").not("library_file_id", "is", null).not("class_id", "is", null).order("id").range(from, to)),
      supabase.from("classes").select("id,title,school_year_id,active").order("title"),
      supabase.from("school_years").select("id,label,is_current").order("label", { ascending: false }),
    ]);
    setFiles(fileRows);
    setPlacements(placementRows);
    setClasses((classRows.data ?? []) as ClassOption[]);
    setYears((yearRows.data ?? []) as Year[]);
    setLoaded(true);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
  useEffect(() => { load(); }, [load]);

  const classTitle = useMemo(() => new Map(classes.map((row) => [row.id, row.title])), [classes]);
  const placementsByFile = useMemo(() => {
    const map = new Map<string, Placement[]>();
    for (const placement of placements) map.set(placement.library_file_id, [...(map.get(placement.library_file_id) ?? []), placement]);
    return map;
  }, [placements]);
  const folders = useMemo(() => [...new Set(files.map((file) => file.folder).filter((name): name is string => !!name))].sort((a, b) => a.localeCompare(b)), [files]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return files.filter((file) => {
      if (needle && !`${file.title} ${file.folder ?? ""}`.toLowerCase().includes(needle)) return false;
      if (folderFilter === "none" ? !!file.folder : folderFilter !== "all" && file.folder !== folderFilter) return false;
      const count = placementsByFile.get(file.id)?.length ?? 0;
      if (showFilter === "unassigned" && count > 0) return false;
      if (showFilter === "assigned" && count === 0) return false;
      return true;
    });
  }, [files, query, folderFilter, showFilter, placementsByFile]);

  /** Stores each chosen file and adds it to the library. Files the bucket would refuse are skipped and listed. */
  async function upload(chosen: File[], useRelativePath: boolean) {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !chosen.length) return;
    setBusy(true); setStatus("");
    const skipped: string[] = [];
    const failed: string[] = [];
    let added = 0;
    for (const [index, file] of chosen.entries()) {
      setProgress(`Uploading ${index + 1} of ${chosen.length}…`);
      const extension = extensionOf(file.name);
      if (!ALLOWED.has(extension)) { skipped.push(`${file.name} (${extension ? `.${extension} files are not supported` : "no file type"})`); continue; }
      if (file.size > MAX_BYTES) { skipped.push(`${file.name} (over 20 MB)`); continue; }
      // A dragged-in folder carries its path ("Curriculum/Math/week1.pdf"); its directories become the folder.
      const relative = useRelativePath ? ((file as File & { webkitRelativePath?: string }).webkitRelativePath ?? "") : "";
      const fromPath = relative.includes("/") ? relative.split("/").slice(0, -1).join(" / ") : "";
      const folder = [folderForUpload.trim(), fromPath].filter(Boolean).join(" / ") || null;
      const stored = await uploadPrivateFile(supabase, "handouts", file);
      if ("error" in stored) { failed.push(`${file.name} (${stored.error})`); continue; }
      const { error } = await supabase.from("library_files").insert({
        title: titleFromFileName(file.name), storage_path: stored.path, folder, uploaded_by_user_id: actorUserId,
      });
      if (error) { await supabase.storage.from(PRIVATE_BUCKET).remove([stored.path]); failed.push(`${file.name} (${error.message})`); continue; }
      added += 1;
    }
    setBusy(false); setProgress("");
    if (filesInput.current) filesInput.current.value = "";
    if (folderInput.current) folderInput.current.value = "";
    const notes = [
      skipped.length ? `Skipped ${skipped.length}: ${skipped.slice(0, 5).join("; ")}${skipped.length > 5 ? `; and ${skipped.length - 5} more` : ""}.` : "",
      failed.length ? `Could not upload ${failed.length}: ${failed.slice(0, 3).join("; ")}${failed.length > 3 ? "; …" : ""}.` : "",
    ].filter(Boolean).join(" ");
    setStatus(`${added ? `Added ${added} ${added === 1 ? "file" : "files"} to the library.` : "Nothing was added."} ${notes}`.trim());
    await load();
  }

  async function open(file: LibraryFile) {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const url = await getSignedFileUrl(supabase, file.storage_path);
    if (url) window.open(url, "_blank", "noopener,noreferrer"); else setStatus("That file could not be opened.");
  }

  async function remove(file: LibraryFile) {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true);
    // Deleting the library row takes every class's copy of the entry with it (a foreign key does that).
    const { error } = await supabase.from("library_files").delete().eq("id", file.id);
    if (error) { setBusy(false); setStatus(error.message); return; }
    await supabase.storage.from(PRIVATE_BUCKET).remove([file.storage_path]);
    setBusy(false); setDeleting(null);
    setStatus(`Deleted "${file.title}" from the library and every class.`);
    await load();
  }

  const shown = visible.slice(0, limit);

  return <div className="documents-tab">
    <section>
      <div className="sent-list-head"><h2>Document library</h2></div>
      <p className="sign-hint">Everything the co-op teaches from, held here by the administrators. Add files (or a whole folder) once, then put each on the classes that use it: as a handout families can open, or as curriculum only the teaching team sees. Files a teacher adds to their own class land here too. For documents families must sign, use Documents.</p>

      <div className="portal-form">
        <label><span className="field-caption">Folder for these uploads (optional)</span>
          <input value={folderForUpload} onChange={(event) => setFolderForUpload(event.target.value)} placeholder="Math / Grade 3" disabled={busy} />
        </label>
        <input ref={filesInput} type="file" multiple hidden accept={[...ALLOWED].map((extension) => `.${extension}`).join(",")}
          onChange={(event) => upload([...(event.target.files ?? [])], false)} />
        {/* A folder picker: each file arrives with its path, which becomes its library folder. */}
        <input ref={(node) => { folderInput.current = node; node?.setAttribute("webkitdirectory", ""); }} type="file" multiple hidden
          onChange={(event) => upload([...(event.target.files ?? [])], true)} />
        <div className="row-actions">
          <button type="button" disabled={busy} onClick={() => filesInput.current?.click()}>{busy ? progress || "Working…" : "Add files"}</button>
          <button type="button" disabled={busy} onClick={() => folderInput.current?.click()}>Add a whole folder</button>
        </div>
      </div>
      <p className="admin-form-status" role="status">{status}</p>

      <div className="list-filters">
        <label><span className="field-caption">Find a file</span><input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} placeholder="Search title or folder" /></label>
        <label><span className="field-caption">Folder</span>
          <select value={folderFilter} onChange={(event) => { setFolderFilter(event.target.value); setLimit(PAGE); }}>
            <option value="all">All folders</option>
            {folders.map((name) => <option key={name} value={name}>{name}</option>)}
            <option value="none">Not in a folder</option>
          </select>
        </label>
        <label><span className="field-caption">Show</span>
          <select value={showFilter} onChange={(event) => { setShowFilter(event.target.value as typeof showFilter); setLimit(PAGE); }}>
            <option value="all">All files</option>
            <option value="unassigned">Not on any class</option>
            <option value="assigned">On at least one class</option>
          </select>
        </label>
        <p className="compliance-summary">{visible.length} {visible.length === 1 ? "file" : "files"}</p>
      </div>

      {!loaded && <p className="portal-empty">Loading…</p>}
      {loaded && !files.length && <p className="portal-empty">The library is empty. Add files above, or a whole folder from your computer.</p>}
      {loaded && !!files.length && !visible.length && <p className="portal-empty">No files match.</p>}
      <div className="portal-stack portal-stack-tight">
        {shown.map((file) => {
          const on = placementsByFile.get(file.id) ?? [];
          const names = [...new Set(on.map((placement) => classTitle.get(placement.class_id)).filter((name): name is string => !!name))];
          return <div key={file.id} className="teacher-class">
            <div>
              <b>{file.title}</b>
              <span>{fileTypeLabel(file.storage_path)}{file.folder ? ` · ${file.folder}` : ""} · {names.length ? `on ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}` : "not on any class yet"}</span>
            </div>
            <div className="row-actions">
              <button onClick={() => open(file)}>Open</button>
              <button onClick={() => setAssigning(file)}>Classes</button>
              <button onClick={() => setEditing(file)}>Rename</button>
              <button className="danger" onClick={() => setDeleting(file)}>Delete</button>
            </div>
          </div>;
        })}
      </div>
      {visible.length > shown.length && <div className="row-actions"><button onClick={() => setLimit((value) => value + PAGE)}>Show more ({visible.length - shown.length} left)</button></div>}
    </section>

    {assigning && <AssignModal file={assigning} placements={placementsByFile.get(assigning.id) ?? []} classes={classes} years={years} actorUserId={actorUserId}
      onClose={() => setAssigning(null)} onSaved={(message) => { setStatus(message); setAssigning(null); load(); }} />}
    {editing && <RenameModal file={editing} folders={folders} onClose={() => setEditing(null)} onSaved={(message) => { setStatus(message); setEditing(null); load(); }} />}
    {deleting && <ConfirmDeleteModal title={`Delete “${deleting.title}”?`} busy={busy}
      description={<>This removes the file from the library{(placementsByFile.get(deleting.id)?.length ?? 0) ? ` and from ${placementsByFile.get(deleting.id)!.length} ${placementsByFile.get(deleting.id)!.length === 1 ? "class" : "classes"}, where teachers and families can no longer open it` : ""}. This cannot be undone.</>}
      onConfirm={() => remove(deleting)} onCancel={() => setDeleting(null)} />}
  </div>;
}

/** Which classes a library file is on, and whether each gets it as a handout or as teacher-only curriculum. */
function AssignModal({ file, placements, classes, years, actorUserId, onClose, onSaved }: {
  file: LibraryFile; placements: Placement[]; classes: ClassOption[]; years: Year[]; actorUserId: string;
  onClose: () => void; onSaved: (message: string) => void;
}) {
  const currentYear = years.find((year) => year.is_current)?.id ?? "all";
  const [yearId, setYearId] = useState(currentYear);
  const [search, setSearch] = useState("");
  // class id -> kind, for every class the file is (or will be) on.
  const [chosen, setChosen] = useState<Record<string, string>>(() => Object.fromEntries(placements.map((placement) => [placement.class_id, placement.kind])));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const shown = classes.filter((row) => (yearId === "all" || row.school_year_id === yearId) && (!search.trim() || row.title.toLowerCase().includes(search.trim().toLowerCase())));
  const hiddenPlaced = placements.filter((placement) => !shown.some((row) => row.id === placement.class_id)).length;

  async function save(event: FormEvent) {
    event.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true); setProblem("");
    const before = new Map(placements.map((placement) => [placement.class_id, placement]));
    // A class whose handout/curriculum choice changed is removed and added again; it is the same file either way.
    const toRemove = placements.filter((placement) => !(placement.class_id in chosen) || chosen[placement.class_id] !== placement.kind).map((placement) => placement.id);
    const toAdd = Object.entries(chosen).filter(([classId, kind]) => before.get(classId)?.kind !== kind);
    if (toRemove.length) {
      const { error } = await supabase.from("documents").delete().in("id", toRemove);
      if (error) { setBusy(false); setProblem(error.message); return; }
    }
    if (toAdd.length) {
      const { error } = await supabase.from("documents").insert(toAdd.map(([classId, kind]) => ({
        class_id: classId, kind, title: file.title, storage_path: file.storage_path, library_file_id: file.id, uploaded_by_user_id: actorUserId,
      })));
      if (error) { setBusy(false); setProblem(error.message); return; }
    }
    const total = Object.keys(chosen).length;
    onSaved(`“${file.title}” is on ${total === 0 ? "no classes" : `${total} ${total === 1 ? "class" : "classes"}`}.`);
  }

  return <DetailModal title={`Put “${file.title}” on classes`} onClose={onClose}>
    <form className="portal-form" onSubmit={save}>
      <div className="list-filters">
        <label><span className="field-caption">School year</span>
          <select value={yearId} onChange={(event) => setYearId(event.target.value)}>
            <option value="all">All years</option>
            {years.map((year) => <option key={year.id} value={year.id}>{year.is_current ? `${year.label} (this year)` : year.label}</option>)}
          </select>
        </label>
        <label><span className="field-caption">Find a class</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      </div>
      <div className="portal-stack portal-stack-tight">
        {shown.map((row) => <div key={row.id} className="teacher-class">
          <label><input type="checkbox" checked={row.id in chosen} disabled={busy}
            onChange={(event) => setChosen((current) => {
              const next = { ...current };
              if (event.target.checked) next[row.id] = "curriculum"; else delete next[row.id];
              return next;
            })} /> <b>{row.title}</b>{row.active ? "" : " (inactive)"}</label>
          {row.id in chosen && <select aria-label={`How ${row.title} gets it`} value={chosen[row.id]} disabled={busy}
            onChange={(event) => setChosen((current) => ({ ...current, [row.id]: event.target.value }))}>
            <option value="curriculum">Teachers only (curriculum)</option>
            <option value="handout">Families and teachers (handout)</option>
          </select>}
        </div>)}
        {!shown.length && <p className="portal-empty">No classes match.</p>}
      </div>
      {hiddenPlaced > 0 && <p className="field-note">Also on {hiddenPlaced} {hiddenPlaced === 1 ? "class" : "classes"} not shown here; they are left as they are.</p>}
      <div className="row-actions">
        <button disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
      </div>
      {problem && <p className="admin-form-status" role="alert">{problem}</p>}
    </form>
  </DetailModal>;
}

function RenameModal({ file, folders, onClose, onSaved }: { file: LibraryFile; folders: string[]; onClose: () => void; onSaved: (message: string) => void }) {
  const [title, setTitle] = useState(file.title);
  const [folder, setFolder] = useState(file.folder ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !title.trim()) return;
    setBusy(true); setProblem("");
    const { error } = await supabase.from("library_files").update({ title: title.trim(), folder: folder.trim() || null, updated_at: new Date().toISOString() }).eq("id", file.id);
    if (error) { setBusy(false); setProblem(error.message); return; }
    // Each class shows its own copy of the title, so keep them in step.
    if (title.trim() !== file.title) await supabase.from("documents").update({ title: title.trim() }).eq("library_file_id", file.id);
    onSaved(`Saved “${title.trim()}”.`);
  }

  return <DetailModal title="Rename or file this" onClose={onClose}>
    <form className="portal-form" onSubmit={save}>
      <label><span className="field-caption">Title</span><input required value={title} onChange={(event) => setTitle(event.target.value)} disabled={busy} /></label>
      <label><span className="field-caption">Folder</span>
        <input list="library-folders" value={folder} onChange={(event) => setFolder(event.target.value)} placeholder="None" disabled={busy} />
        <datalist id="library-folders">{folders.map((name) => <option key={name} value={name} />)}</datalist>
      </label>
      <div className="row-actions">
        <button disabled={busy || !title.trim()}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
      </div>
      {problem && <p className="admin-form-status" role="alert">{problem}</p>}
    </form>
  </DetailModal>;
}
