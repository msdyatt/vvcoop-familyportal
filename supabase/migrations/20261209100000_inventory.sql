-- Inventory: what the co-op owns, where it is, who has it, and what gets used (issue #142, first version).
-- ---------------------------------------------------------------------------
-- Anything the co-op owns can be an item: equipment, decor, snacks, art supplies.
-- An item is tracked one of two ways:
--   single    one of a kind (a projector, "Folding table 3"): checked out to a
--             person and checked back in;
--   quantity  a count and a unit ("3 bags of candy"): people take or use some,
--             and a restock adds to it. It can have a low-stock level.
-- Every item has a current location from an editable list, plus an optional
-- shelf or bin note.
--
--   inventory_categories   editable list, seeded below
--   inventory_locations    editable list of places
--   inventory_items        the things
--   inventory_loans        one row per check-out; open while returned_at is null.
--                          borrower_user_id is the person's account, so a later
--                          "my borrowed items" screen for members only needs a
--                          select policy on this table for borrower_user_id = auth.uid().
--   inventory_events       the history: added, edited, moved, checked out, returned,
--                          used, restocked, retired, brought back. Append-only.
--
-- This version is for administrators only, day-to-day admins included (it is not
-- one of the five board-only areas). Browsers read the tables; every change is a
-- SECURITY DEFINER function that checks the caller is an active administrator who
-- has used their second factor and is not a reviewer account. Items are retired,
-- never deleted, so their history and the usage reports stay whole.
-- ---------------------------------------------------------------------------

create table public.inventory_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now()
);
create unique index inventory_categories_name_uniq on public.inventory_categories (lower(btrim(name)));

insert into public.inventory_categories (name, sort_order) values
  ('Equipment', 10), ('Decor', 20), ('Food and snacks', 30), ('Art supplies', 40),
  ('Curriculum and books', 50), ('Cleaning', 60), ('Event gear', 70), ('Other', 100);

create table public.inventory_locations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now()
);
create unique index inventory_locations_name_uniq on public.inventory_locations (lower(btrim(name)));

create table public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  category_id uuid not null references public.inventory_categories(id) on delete restrict,
  tracking text not null check (tracking in ('single', 'quantity')),
  quantity numeric(12, 2) check (quantity is null or quantity >= 0),
  unit text check (unit is null or char_length(btrim(unit)) between 1 and 30),
  low_stock_at numeric(12, 2) check (low_stock_at is null or low_stock_at >= 0),
  location_id uuid not null references public.inventory_locations(id) on delete restrict,
  location_note text check (location_note is null or char_length(location_note) <= 120),
  notes text check (notes is null or char_length(notes) <= 2000),
  -- For a quantity item this is the value of one unit.
  value_cents integer check (value_cents is null or (value_cents >= 0 and value_cents < 100000000)),
  serial_number text check (serial_number is null or char_length(serial_number) <= 120),
  photo_path text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  retired_at timestamptz,
  retired_reason text,
  constraint inventory_items_shape check (
    (tracking = 'single' and quantity is null and low_stock_at is null)
    or (tracking = 'quantity' and quantity is not null and unit is not null)),
  constraint inventory_items_retired_shape check ((retired_at is null) = (retired_reason is null)),
  constraint inventory_items_photo_path check (photo_path is null or photo_path ~ ('^inventory/' || id::text || '/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$'))
);
create index inventory_items_category_idx on public.inventory_items (category_id);
create index inventory_items_location_idx on public.inventory_items (location_id);
create index inventory_items_name_idx on public.inventory_items (lower(name));

create table public.inventory_loans (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.inventory_items(id) on delete restrict,
  borrower_user_id uuid not null references public.profiles(id) on delete restrict,
  checked_out_at timestamptz not null default now(),
  checked_out_by uuid references public.profiles(id) on delete set null,
  due_on date,
  note text check (note is null or char_length(note) <= 500),
  returned_at timestamptz,
  returned_by uuid references public.profiles(id) on delete set null,
  return_note text check (return_note is null or char_length(return_note) <= 500)
);
-- One open check-out per item.
create unique index inventory_loans_open_uniq on public.inventory_loans (item_id) where returned_at is null;
create index inventory_loans_borrower_idx on public.inventory_loans (borrower_user_id) where returned_at is null;

create table public.inventory_events (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.inventory_items(id) on delete restrict,
  action text not null check (action in ('added', 'edited', 'moved', 'checked_out', 'returned', 'used', 'restocked', 'retired', 'restored')),
  actor_user_id uuid references public.profiles(id) on delete set null,
  -- Who it was for: the borrower, or the person who took or used some.
  person_user_id uuid references public.profiles(id) on delete set null,
  amount numeric(12, 2) check (amount is null or amount > 0),
  -- The item's value (each, for a quantity item) when this happened, so later price edits do not rewrite reports.
  value_cents integer,
  from_location_id uuid references public.inventory_locations(id) on delete set null,
  to_location_id uuid references public.inventory_locations(id) on delete set null,
  loan_id uuid references public.inventory_loans(id) on delete set null,
  note text check (note is null or char_length(note) <= 500),
  detail jsonb,
  created_at timestamptz not null default now()
);
create index inventory_events_item_idx on public.inventory_events (item_id, created_at desc);
create index inventory_events_created_idx on public.inventory_events (created_at desc);
create index inventory_events_person_idx on public.inventory_events (person_user_id, created_at desc);

create or replace function private.guard_inventory_history()
returns trigger language plpgsql set search_path to ''
as $function$
begin
  raise exception 'Inventory history is never edited or deleted.' using errcode = '23000';
end;
$function$;
create trigger inventory_events_append_only before update or delete on public.inventory_events
  for each row execute function private.guard_inventory_history();

-- --- row-level security -----------------------------------------------------------------------
alter table public.inventory_categories enable row level security;
alter table public.inventory_locations enable row level security;
alter table public.inventory_items enable row level security;
alter table public.inventory_loans enable row level security;
alter table public.inventory_events enable row level security;

do $$
declare t text;
begin
  foreach t in array array['inventory_categories', 'inventory_locations', 'inventory_items', 'inventory_loans', 'inventory_events'] loop
    execute format('create policy %I on public.%I for select to authenticated using (private.has_role(''admin''))', t || '_admin_read', t);
    execute format('create policy aal2_required on public.%I as restrictive for all to authenticated using (private.aal_satisfied())', t);
    execute format('create policy no_demo_access on public.%I as restrictive for select to authenticated using (not private.is_demo_user())', t);
  end loop;
end $$;

-- Read only. Supabase's default privileges give anon and authenticated everything on a new
-- table (TRUNCATE included, which row-level security does not stop), so take it all back
-- first, then give signed-in people select. Changes go through the functions below.
revoke all on public.inventory_categories, public.inventory_locations, public.inventory_items,
  public.inventory_loans, public.inventory_events from anon, authenticated;
grant select on public.inventory_categories, public.inventory_locations, public.inventory_items,
  public.inventory_loans, public.inventory_events to authenticated;

-- --- photos -------------------------------------------------------------------------------------
-- In the private bucket under inventory/<item id>/<random id>.<ext>. Administrators only.
create policy inventory_photo_read on storage.objects for select to authenticated
  using (bucket_id = 'family-village-private' and name like 'inventory/%'
         and private.has_role('admin') and private.aal_satisfied() and not private.is_demo_user());
create policy inventory_photo_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'family-village-private' and name like 'inventory/%'
              and private.has_role('admin') and private.aal_satisfied() and not private.is_demo_user()
              and name ~ '^inventory/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$');
create policy inventory_photo_delete on storage.objects for delete to authenticated
  using (bucket_id = 'family-village-private' and name like 'inventory/%'
         and private.has_role('admin') and private.aal_satisfied() and not private.is_demo_user());
-- Restrictive twins, so no broader policy on the bucket opens inventory/ to anyone else.
create policy inventory_photo_gate_select on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'family-village-private' or name not like 'inventory/%'
         or (private.has_role('admin') and private.aal_satisfied() and not private.is_demo_user()));
create policy inventory_photo_gate_insert on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'family-village-private' or name not like 'inventory/%'
              or (private.has_role('admin') and private.aal_satisfied() and not private.is_demo_user()
                  and name ~ '^inventory/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$'));
create policy inventory_photo_gate_update on storage.objects as restrictive for update to authenticated
  using (bucket_id <> 'family-village-private' or name not like 'inventory/%');
create policy inventory_photo_gate_delete on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'family-village-private' or name not like 'inventory/%'
         or (private.has_role('admin') and private.aal_satisfied() and not private.is_demo_user()));

-- --- helpers ------------------------------------------------------------------------------------
-- Same checks and messages as the other day-to-day admin areas (expenses, grade placement).
create or replace function private.require_inventory_admin()
returns uuid language plpgsql stable security definer set search_path to ''
as $function$
declare v uuid := (select auth.uid());
begin
  if v is null or not private.is_admin_user(v) then
    raise exception 'Administrator access is required.' using errcode = '42501';
  end if;
  if not private.aal_satisfied() then
    raise exception 'Complete two-factor verification before continuing.' using errcode = '42501';
  end if;
  return v;
end;
$function$;
revoke all on function private.require_inventory_admin() from public, anon, authenticated;

-- A person things can be lent to or used by: an active account that is not a reviewer account.
create or replace function private.inventory_person_ok(p_user uuid)
returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from public.profiles p where p.id = p_user and p.status = 'active' and not coalesce(p.is_demo, false));
$function$;
revoke all on function private.inventory_person_ok(uuid) from public, anon, authenticated;

create or replace function private.inventory_clean(p text)
returns text language sql immutable set search_path to ''
as $function$
  select nullif(btrim(coalesce(p, '')), '');
$function$;
revoke all on function private.inventory_clean(text) from public, anon, authenticated;

-- --- lists --------------------------------------------------------------------------------------
create or replace function public.admin_inventory_save_category(p_id uuid, p_name text, p_active boolean default true)
returns uuid language plpgsql security definer set search_path to ''
as $function$
declare
  v_name text := private.inventory_clean(p_name);
  v_id uuid;
begin
  perform private.require_inventory_admin();
  if v_name is null then raise exception 'Give the category a name.'; end if;
  if exists (select 1 from public.inventory_categories where lower(name) = lower(v_name) and id is distinct from p_id) then
    raise exception 'There is already a category called %.', v_name;
  end if;
  if p_id is null then
    insert into public.inventory_categories (name, active) values (v_name, coalesce(p_active, true)) returning id into v_id;
  else
    update public.inventory_categories set name = v_name, active = coalesce(p_active, true) where id = p_id returning id into v_id;
    if v_id is null then raise exception 'That category does not exist.'; end if;
  end if;
  return v_id;
end;
$function$;

create or replace function public.admin_inventory_save_location(p_id uuid, p_name text, p_active boolean default true)
returns uuid language plpgsql security definer set search_path to ''
as $function$
declare
  v_name text := private.inventory_clean(p_name);
  v_id uuid;
begin
  perform private.require_inventory_admin();
  if v_name is null then raise exception 'Give the place a name.'; end if;
  if exists (select 1 from public.inventory_locations where lower(name) = lower(v_name) and id is distinct from p_id) then
    raise exception 'There is already a place called %.', v_name;
  end if;
  if p_id is null then
    insert into public.inventory_locations (name, active) values (v_name, coalesce(p_active, true)) returning id into v_id;
  else
    update public.inventory_locations set name = v_name, active = coalesce(p_active, true) where id = p_id returning id into v_id;
    if v_id is null then raise exception 'That place does not exist.'; end if;
  end if;
  return v_id;
end;
$function$;

-- --- items --------------------------------------------------------------------------------------
-- Adds an item (p_id null) or edits one. A changed place is logged as a move; a changed
-- count is logged with the edit (from and to), not as use, so it stays out of usage reports.
create or replace function public.admin_inventory_save_item(
  p_id uuid, p_name text, p_category uuid, p_tracking text, p_quantity numeric, p_unit text,
  p_low_stock_at numeric, p_location uuid, p_location_note text, p_notes text, p_value_cents integer, p_serial_number text)
returns uuid language plpgsql security definer set search_path to ''
as $function$
declare
  v_actor uuid := private.require_inventory_admin();
  v_old public.inventory_items%rowtype;
  v_new public.inventory_items%rowtype;
  v_changed jsonb := '{}'::jsonb;
  v_name text := private.inventory_clean(p_name);
begin
  if v_name is null then raise exception 'Give the item a name.'; end if;
  if p_tracking not in ('single', 'quantity') then raise exception 'Choose how it is tracked: one of a kind, or a count.'; end if;
  if not exists (select 1 from public.inventory_categories where id = p_category) then raise exception 'Choose a category.'; end if;
  if not exists (select 1 from public.inventory_locations where id = p_location) then raise exception 'Choose where it is kept.'; end if;
  if p_tracking = 'quantity' then
    if p_quantity is null or p_quantity < 0 then raise exception 'Enter how many there are (0 or more).'; end if;
    if private.inventory_clean(p_unit) is null then raise exception 'Enter the unit, for example bags, boxes or each.'; end if;
    if p_low_stock_at is not null and p_low_stock_at < 0 then raise exception 'The low-stock level cannot be below 0.'; end if;
  end if;
  if p_value_cents is not null and p_value_cents < 0 then raise exception 'The value cannot be below 0.'; end if;

  if p_id is not null then
    select * into v_old from public.inventory_items where id = p_id for update;
    if not found then raise exception 'That item does not exist.'; end if;
    if v_old.retired_at is not null then raise exception 'Bring the item back before editing it.'; end if;
    if v_old.tracking <> p_tracking and exists (select 1 from public.inventory_loans where item_id = p_id and returned_at is null) then
      raise exception 'Check the item in before changing how it is tracked.';
    end if;
  end if;

  if p_id is null then
    insert into public.inventory_items (name, category_id, tracking, quantity, unit, low_stock_at, location_id, location_note,
      notes, value_cents, serial_number, created_by)
    values (v_name, p_category, p_tracking,
      case when p_tracking = 'quantity' then p_quantity end,
      case when p_tracking = 'quantity' then private.inventory_clean(p_unit) end,
      case when p_tracking = 'quantity' then p_low_stock_at end,
      p_location, private.inventory_clean(p_location_note), private.inventory_clean(p_notes), p_value_cents,
      private.inventory_clean(p_serial_number), v_actor)
    returning * into v_new;
    insert into public.inventory_events (item_id, action, actor_user_id, amount, value_cents, to_location_id)
    values (v_new.id, 'added', v_actor, case when v_new.quantity > 0 then v_new.quantity end, v_new.value_cents, v_new.location_id);
    return v_new.id;
  end if;

  update public.inventory_items set
    name = v_name, category_id = p_category, tracking = p_tracking,
    quantity = case when p_tracking = 'quantity' then p_quantity end,
    unit = case when p_tracking = 'quantity' then private.inventory_clean(p_unit) end,
    low_stock_at = case when p_tracking = 'quantity' then p_low_stock_at end,
    location_id = p_location, location_note = private.inventory_clean(p_location_note),
    notes = private.inventory_clean(p_notes), value_cents = p_value_cents,
    serial_number = private.inventory_clean(p_serial_number), updated_at = now()
  where id = p_id
  returning * into v_new;

  if v_new.name is distinct from v_old.name then v_changed := v_changed || jsonb_build_object('name', jsonb_build_array(v_old.name, v_new.name)); end if;
  if v_new.category_id is distinct from v_old.category_id then v_changed := v_changed || jsonb_build_object('category', true); end if;
  if v_new.tracking is distinct from v_old.tracking then v_changed := v_changed || jsonb_build_object('tracking', jsonb_build_array(v_old.tracking, v_new.tracking)); end if;
  if v_new.quantity is distinct from v_old.quantity then v_changed := v_changed || jsonb_build_object('quantity', jsonb_build_array(v_old.quantity, v_new.quantity)); end if;
  if v_new.unit is distinct from v_old.unit then v_changed := v_changed || jsonb_build_object('unit', jsonb_build_array(v_old.unit, v_new.unit)); end if;
  if v_new.low_stock_at is distinct from v_old.low_stock_at then v_changed := v_changed || jsonb_build_object('low_stock_at', jsonb_build_array(v_old.low_stock_at, v_new.low_stock_at)); end if;
  if v_new.notes is distinct from v_old.notes then v_changed := v_changed || jsonb_build_object('notes', true); end if;
  if v_new.value_cents is distinct from v_old.value_cents then v_changed := v_changed || jsonb_build_object('value_cents', jsonb_build_array(v_old.value_cents, v_new.value_cents)); end if;
  if v_new.serial_number is distinct from v_old.serial_number then v_changed := v_changed || jsonb_build_object('serial_number', true); end if;

  if v_changed <> '{}'::jsonb then
    insert into public.inventory_events (item_id, action, actor_user_id, value_cents, detail)
    values (p_id, 'edited', v_actor, v_new.value_cents, v_changed);
  end if;
  if v_new.location_id is distinct from v_old.location_id or v_new.location_note is distinct from v_old.location_note then
    insert into public.inventory_events (item_id, action, actor_user_id, from_location_id, to_location_id, detail)
    values (p_id, 'moved', v_actor, v_old.location_id, v_new.location_id,
      jsonb_build_object('from_note', v_old.location_note, 'to_note', v_new.location_note));
  end if;
  return p_id;
end;
$function$;

-- The photo is uploaded first (inventory/<item id>/<random id>.<ext>), then recorded here.
-- Returns the path it replaced, so the screen can remove the old file.
create or replace function public.admin_inventory_set_photo(p_item uuid, p_path text)
returns text language plpgsql security definer set search_path to ''
as $function$
declare
  v_actor uuid := private.require_inventory_admin();
  v_old text;
begin
  select photo_path into v_old from public.inventory_items where id = p_item for update;
  if not found then raise exception 'That item does not exist.'; end if;
  if p_path is not null and p_path !~ ('^inventory/' || p_item::text || '/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$') then
    raise exception 'That is not a photo for this item.';
  end if;
  update public.inventory_items set photo_path = p_path, updated_at = now() where id = p_item;
  insert into public.inventory_events (item_id, action, actor_user_id, detail)
  values (p_item, 'edited', v_actor, jsonb_build_object('photo', case when p_path is null then 'removed' else 'changed' end));
  return v_old;
end;
$function$;

create or replace function public.admin_inventory_move(p_item uuid, p_location uuid, p_location_note text default null, p_note text default null)
returns void language plpgsql security definer set search_path to ''
as $function$
declare
  v_actor uuid := private.require_inventory_admin();
  v public.inventory_items%rowtype;
begin
  select * into v from public.inventory_items where id = p_item for update;
  if not found then raise exception 'That item does not exist.'; end if;
  if v.retired_at is not null then raise exception 'That item has been retired.'; end if;
  if not exists (select 1 from public.inventory_locations where id = p_location) then raise exception 'Choose where it is kept.'; end if;
  update public.inventory_items set location_id = p_location, location_note = private.inventory_clean(p_location_note), updated_at = now()
  where id = p_item;
  insert into public.inventory_events (item_id, action, actor_user_id, from_location_id, to_location_id, note, detail)
  values (p_item, 'moved', v_actor, v.location_id, p_location, private.inventory_clean(p_note),
    jsonb_build_object('from_note', v.location_note, 'to_note', private.inventory_clean(p_location_note)));
end;
$function$;

-- Retire (p_retire true, with a reason) or bring back. Retired items drop out of the lists
-- but keep their history; nothing is ever deleted.
create or replace function public.admin_inventory_retire(p_item uuid, p_retire boolean, p_reason text default null)
returns void language plpgsql security definer set search_path to ''
as $function$
declare
  v_actor uuid := private.require_inventory_admin();
  v public.inventory_items%rowtype;
begin
  select * into v from public.inventory_items where id = p_item for update;
  if not found then raise exception 'That item does not exist.'; end if;
  if p_retire then
    if v.retired_at is not null then raise exception 'It is already retired.'; end if;
    if private.inventory_clean(p_reason) is null then raise exception 'Say why it is being retired, for example "broken" or "given away".'; end if;
    if exists (select 1 from public.inventory_loans where item_id = p_item and returned_at is null) then
      raise exception 'Check the item in before retiring it.';
    end if;
    update public.inventory_items set retired_at = now(), retired_reason = private.inventory_clean(p_reason), updated_at = now() where id = p_item;
    insert into public.inventory_events (item_id, action, actor_user_id, note) values (p_item, 'retired', v_actor, private.inventory_clean(p_reason));
  else
    if v.retired_at is null then raise exception 'It is not retired.'; end if;
    update public.inventory_items set retired_at = null, retired_reason = null, updated_at = now() where id = p_item;
    insert into public.inventory_events (item_id, action, actor_user_id, note) values (p_item, 'restored', v_actor, private.inventory_clean(p_reason));
  end if;
end;
$function$;

-- --- check out and in ---------------------------------------------------------------------------
create or replace function public.admin_inventory_check_out(p_item uuid, p_person uuid, p_due_on date default null, p_note text default null)
returns uuid language plpgsql security definer set search_path to ''
as $function$
declare
  v_actor uuid := private.require_inventory_admin();
  v public.inventory_items%rowtype;
  v_loan uuid;
begin
  select * into v from public.inventory_items where id = p_item for update;
  if not found then raise exception 'That item does not exist.'; end if;
  if v.retired_at is not null then raise exception 'That item has been retired.'; end if;
  if v.tracking <> 'single' then raise exception 'Items kept as a count are taken or used, not checked out.'; end if;
  if not private.inventory_person_ok(p_person) then raise exception 'Choose a person in the co-op.'; end if;
  if exists (select 1 from public.inventory_loans where item_id = p_item and returned_at is null) then
    raise exception 'It is already checked out. Check it in first.';
  end if;
  insert into public.inventory_loans (item_id, borrower_user_id, checked_out_by, due_on, note)
  values (p_item, p_person, v_actor, p_due_on, private.inventory_clean(p_note))
  returning id into v_loan;
  insert into public.inventory_events (item_id, action, actor_user_id, person_user_id, value_cents, loan_id, note, detail)
  values (p_item, 'checked_out', v_actor, p_person, v.value_cents, v_loan, private.inventory_clean(p_note),
    case when p_due_on is not null then jsonb_build_object('due_on', p_due_on) end);
  return v_loan;
end;
$function$;

-- Check in, optionally to a new place (p_location null keeps the current place).
create or replace function public.admin_inventory_check_in(p_item uuid, p_location uuid default null, p_location_note text default null, p_note text default null)
returns void language plpgsql security definer set search_path to ''
as $function$
declare
  v_actor uuid := private.require_inventory_admin();
  v public.inventory_items%rowtype;
  l public.inventory_loans%rowtype;
begin
  select * into v from public.inventory_items where id = p_item for update;
  if not found then raise exception 'That item does not exist.'; end if;
  select * into l from public.inventory_loans where item_id = p_item and returned_at is null for update;
  if not found then raise exception 'It is not checked out.'; end if;
  if p_location is not null and not exists (select 1 from public.inventory_locations where id = p_location) then
    raise exception 'Choose where it is kept.';
  end if;
  update public.inventory_loans set returned_at = now(), returned_by = v_actor, return_note = private.inventory_clean(p_note) where id = l.id;
  insert into public.inventory_events (item_id, action, actor_user_id, person_user_id, loan_id, note)
  values (p_item, 'returned', v_actor, l.borrower_user_id, l.id, private.inventory_clean(p_note));
  if p_location is not null and (p_location is distinct from v.location_id or private.inventory_clean(p_location_note) is distinct from v.location_note) then
    update public.inventory_items set location_id = p_location, location_note = private.inventory_clean(p_location_note), updated_at = now() where id = p_item;
    insert into public.inventory_events (item_id, action, actor_user_id, from_location_id, to_location_id, detail)
    values (p_item, 'moved', v_actor, v.location_id, p_location,
      jsonb_build_object('from_note', v.location_note, 'to_note', private.inventory_clean(p_location_note)));
  end if;
end;
$function$;

-- --- use and restock ----------------------------------------------------------------------------
-- Someone took or used some of a quantity item. The person is optional ("used at the fall party").
create or replace function public.admin_inventory_use(p_item uuid, p_amount numeric, p_person uuid default null, p_note text default null)
returns numeric language plpgsql security definer set search_path to ''
as $function$
declare
  v_actor uuid := private.require_inventory_admin();
  v public.inventory_items%rowtype;
begin
  select * into v from public.inventory_items where id = p_item for update;
  if not found then raise exception 'That item does not exist.'; end if;
  if v.retired_at is not null then raise exception 'That item has been retired.'; end if;
  if v.tracking <> 'quantity' then raise exception 'One-of-a-kind items are checked out, not used up.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter how many were taken or used.'; end if;
  if p_amount > v.quantity then raise exception 'There are only % %. Fix the count first if that is wrong.', trim_scale(v.quantity), v.unit; end if;
  if p_person is not null and not private.inventory_person_ok(p_person) then raise exception 'Choose a person in the co-op.'; end if;
  update public.inventory_items set quantity = quantity - p_amount, updated_at = now() where id = p_item;
  insert into public.inventory_events (item_id, action, actor_user_id, person_user_id, amount, value_cents, note)
  values (p_item, 'used', v_actor, p_person, p_amount, v.value_cents, private.inventory_clean(p_note));
  return v.quantity - p_amount;
end;
$function$;

create or replace function public.admin_inventory_restock(p_item uuid, p_amount numeric, p_note text default null)
returns numeric language plpgsql security definer set search_path to ''
as $function$
declare
  v_actor uuid := private.require_inventory_admin();
  v public.inventory_items%rowtype;
begin
  select * into v from public.inventory_items where id = p_item for update;
  if not found then raise exception 'That item does not exist.'; end if;
  if v.retired_at is not null then raise exception 'That item has been retired.'; end if;
  if v.tracking <> 'quantity' then raise exception 'Only items kept as a count can be restocked.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter how many were added.'; end if;
  update public.inventory_items set quantity = quantity + p_amount, updated_at = now() where id = p_item;
  insert into public.inventory_events (item_id, action, actor_user_id, amount, value_cents, note)
  values (p_item, 'restocked', v_actor, p_amount, v.value_cents, private.inventory_clean(p_note));
  return v.quantity + p_amount;
end;
$function$;

-- --- people and reports -------------------------------------------------------------------------
-- Everyone things can be lent to: active, non-reviewer accounts (adults; children have no account).
create or replace function public.admin_inventory_people()
returns table (id uuid, name text, email text, household text)
language plpgsql stable security definer set search_path to ''
as $function$
begin
  perform private.require_inventory_admin();
  return query
    select p.id, coalesce(nullif(btrim(p.display_name), ''), p.email)::text, p.email::text,
      (select string_agg(f.display_name, ', ' order by f.display_name) from public.family_members fm
        join public.families f on f.id = fm.family_id where fm.user_id = p.id)::text
    from public.profiles p
    where p.status = 'active' and not coalesce(p.is_demo, false)
    order by 2;
end;
$function$;

-- Usage between two dates (inclusive, co-op time): check-outs and amounts used, by person,
-- by person and item, by item and by category. Value is what was used (amount x value each)
-- plus the value of each item checked out, using the value recorded at the time.
create or replace function public.admin_inventory_usage(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_result jsonb;
begin
  perform private.require_inventory_admin();
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a start date on or before the end date.'; end if;
  v_start := (p_from::timestamp) at time zone 'America/Chicago';
  v_end := ((p_to + 1)::timestamp) at time zone 'America/Chicago';

  with ev as (
    select e.item_id, e.person_user_id, e.action,
      case when e.action = 'used' then e.amount else 0 end as amount,
      case when e.value_cents is null then null
           when e.action = 'used' then round(e.amount * e.value_cents)::bigint
           else e.value_cents::bigint end as value_cents,
      i.name as item_name, i.unit, i.tracking, c.id as category_id, c.name as category_name
    from public.inventory_events e
    join public.inventory_items i on i.id = e.item_id
    join public.inventory_categories c on c.id = i.category_id
    where e.action in ('checked_out', 'used') and e.created_at >= v_start and e.created_at < v_end
  ), named as (
    select ev.*, coalesce(nullif(btrim(p.display_name), ''), p.email) as person_name
    from ev left join public.profiles p on p.id = ev.person_user_id
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'by_person', coalesce((select jsonb_agg(r order by r->>'name') from (
      select jsonb_build_object('person_id', person_user_id, 'name', coalesce(person_name, ''),
        'checkouts', count(*) filter (where action = 'checked_out'), 'uses', count(*) filter (where action = 'used'),
        'items', count(distinct item_id), 'value_cents', sum(value_cents)) as r
      from named group by person_user_id, person_name) s), '[]'::jsonb),
    'by_person_item', coalesce((select jsonb_agg(r order by r->>'name', r->>'item') from (
      select jsonb_build_object('person_id', person_user_id, 'name', coalesce(person_name, ''), 'item_id', item_id, 'item', item_name,
        'unit', unit, 'checkouts', count(*) filter (where action = 'checked_out'), 'uses', count(*) filter (where action = 'used'),
        'amount', sum(amount), 'value_cents', sum(value_cents)) as r
      from named group by person_user_id, person_name, item_id, item_name, unit) s), '[]'::jsonb),
    'by_item', coalesce((select jsonb_agg(r order by (r->>'checkouts')::int + (r->>'uses')::int desc, r->>'item') from (
      select jsonb_build_object('item_id', item_id, 'item', item_name, 'category', category_name, 'tracking', tracking, 'unit', unit,
        'checkouts', count(*) filter (where action = 'checked_out'), 'uses', count(*) filter (where action = 'used'),
        'amount', sum(amount), 'people', count(distinct person_user_id), 'value_cents', sum(value_cents)) as r
      from named group by item_id, item_name, category_name, tracking, unit) s), '[]'::jsonb),
    'by_category', coalesce((select jsonb_agg(r order by r->>'category') from (
      select jsonb_build_object('category_id', category_id, 'category', category_name,
        'checkouts', count(*) filter (where action = 'checked_out'), 'uses', count(*) filter (where action = 'used'),
        'items', count(distinct item_id), 'value_cents', sum(value_cents)) as r
      from named group by category_id, category_name) s), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$function$;

-- --- grants -------------------------------------------------------------------------------------
revoke all on function public.admin_inventory_save_category(uuid, text, boolean),
  public.admin_inventory_save_location(uuid, text, boolean),
  public.admin_inventory_save_item(uuid, text, uuid, text, numeric, text, numeric, uuid, text, text, integer, text),
  public.admin_inventory_set_photo(uuid, text),
  public.admin_inventory_move(uuid, uuid, text, text),
  public.admin_inventory_retire(uuid, boolean, text),
  public.admin_inventory_check_out(uuid, uuid, date, text),
  public.admin_inventory_check_in(uuid, uuid, text, text),
  public.admin_inventory_use(uuid, numeric, uuid, text),
  public.admin_inventory_restock(uuid, numeric, text),
  public.admin_inventory_people(),
  public.admin_inventory_usage(date, date)
from public, anon;
grant execute on function public.admin_inventory_save_category(uuid, text, boolean),
  public.admin_inventory_save_location(uuid, text, boolean),
  public.admin_inventory_save_item(uuid, text, uuid, text, numeric, text, numeric, uuid, text, text, integer, text),
  public.admin_inventory_set_photo(uuid, text),
  public.admin_inventory_move(uuid, uuid, text, text),
  public.admin_inventory_retire(uuid, boolean, text),
  public.admin_inventory_check_out(uuid, uuid, date, text),
  public.admin_inventory_check_in(uuid, uuid, text, text),
  public.admin_inventory_use(uuid, numeric, uuid, text),
  public.admin_inventory_restock(uuid, numeric, text),
  public.admin_inventory_people(),
  public.admin_inventory_usage(date, date)
to authenticated;
revoke all on function private.guard_inventory_history() from public, anon, authenticated;
