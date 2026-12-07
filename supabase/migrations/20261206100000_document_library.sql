-- The co-op's document library.
--
-- Until now a class file lived only on its class: a row in `documents` with a
-- class_id and a stored path. Nothing held "everything we have", so the same
-- curriculum had to be uploaded once per class and was lost to the board when a
-- teacher moved on.
--
-- The library is now the home of every file, held by administrators:
--
--   library_files   one row per stored file: its title, an optional folder, who
--                   added it, and (for files that arrived through a class) which
--                   class it came from. Administrators only.
--   documents       unchanged in meaning -- a row is still "this file, on this
--                   class, as a handout or as teacher-only curriculum" -- but it
--                   now points at its library file (library_file_id). Assigning a
--                   library file to a class is inserting one of these rows, so
--                   every existing read policy, and the storage policy that lets
--                   a class's families open a handout, keep working untouched.
--
-- Anything uploaded straight to a class (by a lead teacher, or by an
-- administrator on the class card) still inserts a `documents` row; a trigger
-- gives it a library entry, so the library fills itself. Removing a file from a
-- class deletes only that row; deleting the library file removes it everywhere.

create table if not exists public.library_files (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) > 0),
  storage_path text not null unique,
  folder text check (folder is null or length(btrim(folder)) > 0),
  uploaded_by_user_id uuid references public.profiles(id) on delete set null,
  source_class_id uuid references public.classes(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists library_files_folder_idx on public.library_files (folder);
create index if not exists library_files_created_idx on public.library_files (created_at desc);

alter table public.documents
  add column if not exists library_file_id uuid references public.library_files(id) on delete cascade;
create index if not exists documents_library_file_idx on public.documents (library_file_id);

alter table public.library_files enable row level security;

drop policy if exists library_files_admin on public.library_files;
create policy library_files_admin on public.library_files
  for all to authenticated using (private.has_role('admin')) with check (private.has_role('admin'));

-- Table privileges are checked before row-level security: a table with a policy
-- and no grant is unreadable to everyone. anon is deliberately left out.
grant select, insert, update, delete on public.library_files to authenticated;

-- A file added to a class that is not yet in the library puts itself there.
-- Security definer because the person adding it (a lead teacher) cannot write
-- the library themselves; the row it creates is exactly the file they just added.
create or replace function private.documents_join_library()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_library uuid;
begin
  if new.class_id is null or new.storage_path is null or new.library_file_id is not null then
    return new;
  end if;
  select id into v_library from public.library_files where storage_path = new.storage_path;
  if v_library is null then
    insert into public.library_files (title, storage_path, uploaded_by_user_id, source_class_id)
    values (new.title, new.storage_path, new.uploaded_by_user_id, new.class_id)
    returning id into v_library;
  end if;
  new.library_file_id := v_library;
  return new;
end;
$function$;
revoke all on function private.documents_join_library() from public, anon, authenticated;

drop trigger if exists documents_join_library on public.documents;
create trigger documents_join_library
  before insert on public.documents
  for each row execute function private.documents_join_library();

-- Everything already on a class becomes a library file (one per stored path, titled
-- from the earliest copy), and the class rows are linked to it.
insert into public.library_files (title, storage_path, uploaded_by_user_id, source_class_id, created_at)
select distinct on (storage_path) title, storage_path, uploaded_by_user_id, class_id, created_at
from public.documents
where class_id is not null and storage_path is not null and library_file_id is null
order by storage_path, created_at
on conflict (storage_path) do nothing;

update public.documents d
set library_file_id = l.id
from public.library_files l
where d.class_id is not null and d.library_file_id is null and l.storage_path = d.storage_path;

-- Created after the backfill, so it cannot trip over it. A file is on a class once; its handout/teacher-only choice is changed, not repeated.
create unique index if not exists documents_class_library_file_uniq
  on public.documents (class_id, library_file_id) where class_id is not null and library_file_id is not null;

-- Renaming a library file renames its copy on each class, so an administrator can update
-- the title (and only the title) of a class document.
drop policy if exists documents_admin_update on public.documents;
create policy documents_admin_update on public.documents
  for update to authenticated using (private.has_role('admin')) with check (private.has_role('admin'));
grant update (title) on public.documents to authenticated;
