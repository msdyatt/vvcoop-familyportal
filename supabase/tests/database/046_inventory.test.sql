-- Inventory: administrators (day-to-day ones included) add items, check them out and in,
-- record use and restocks, and read usage reports. Nobody else sees or changes anything,
-- the history cannot be rewritten, and photos are admin-only.
begin;
select plan(63);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000a001', 'board.inv@example.com', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000a002', 'helper.inv@example.com', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000a003', 'teacher.inv@example.com', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000a004', 'parent.inv@example.com', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000a005', 'demo.inv@example.com', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000a006', 'mfa.inv@example.com', 'authenticated', 'authenticated');
update public.profiles set status = 'active', display_name = initcap(split_part(split_part(email, '@', 1), '.', 1)) || ' Example'
  where email like '%.inv@example.com';
update public.profiles set is_demo = true where id = '00000000-0000-0000-0000-00000000a005';
insert into public.user_roles (user_id, role) values
  ('00000000-0000-0000-0000-00000000a001', 'admin'), ('00000000-0000-0000-0000-00000000a002', 'admin'),
  ('00000000-0000-0000-0000-00000000a003', 'teacher'), ('00000000-0000-0000-0000-00000000a004', 'parent'),
  ('00000000-0000-0000-0000-00000000a005', 'admin'), ('00000000-0000-0000-0000-00000000a006', 'admin');
insert into public.admin_tiers (user_id, tier) values ('00000000-0000-0000-0000-00000000a001', 'board')
  on conflict (user_id) do update set tier = excluded.tier;
insert into public.admin_tiers (user_id, tier) values ('00000000-0000-0000-0000-00000000a002', 'admin')
  on conflict (user_id) do update set tier = excluded.tier;
-- This admin has a second factor but has not used it in this session.
insert into auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
  values ('00000000-0000-0000-0000-00000000f006', '00000000-0000-0000-0000-00000000a006', 'totp', 'verified', now(), now());

select is((select count(*)::int from public.inventory_categories), 8, 'eight starting categories');

-- ---- a day-to-day admin sets up and adds things ---------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a002","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;

select is((select count(*)::int from public.inventory_categories), 8, 'a day-to-day admin reads the categories');
select lives_ok($$select public.admin_inventory_save_location(null, 'Church storage closet')$$, 'a day-to-day admin adds a place');
select throws_ok($$select public.admin_inventory_save_location(null, '  church STORAGE closet ')$$, 'P0001', 'There is already a place called church STORAGE closet.', 'the same place twice is refused');
select lives_ok($$select public.admin_inventory_save_location(null, 'Example garage')$$, 'and another');
select lives_ok($$select public.admin_inventory_save_category(null, 'Science kits')$$, 'and a category');

create temp table ids (k text primary key, id uuid) on commit drop;
grant all on ids to authenticated;
insert into ids select 'closet', id from public.inventory_locations where name = 'Church storage closet';
insert into ids select 'garage', id from public.inventory_locations where name = 'Example garage';

select lives_ok($$insert into ids select 'projector', public.admin_inventory_save_item(null, 'Projector', (select id from public.inventory_categories where name = 'Equipment'),
  'single', null, null, null, (select id from ids where k = 'closet'), 'Top shelf', 'Has a remote', 25000, 'SN-0001')$$, 'adds a one-of-a-kind item');
select lives_ok($$insert into ids select 'candy', public.admin_inventory_save_item(null, 'Candy', (select id from public.inventory_categories where name = 'Food and snacks'),
  'quantity', 3, 'bags', 2, (select id from ids where k = 'closet'), 'Bin 4', null, 400, null)$$, 'adds a quantity item');
select throws_ok($$select public.admin_inventory_save_item(null, 'Glue', (select id from public.inventory_categories where name = 'Art supplies'),
  'quantity', 5, '', null, (select id from ids where k = 'closet'), null, null, null, null)$$, 'P0001', null, 'a quantity item needs a unit');
select throws_ok($$select public.admin_inventory_save_item(null, '  ', (select id from public.inventory_categories where name = 'Art supplies'),
  'single', null, null, null, (select id from ids where k = 'closet'), null, null, null, null)$$, 'P0001', 'Give the item a name.', 'an item needs a name');
select is((select quantity from public.inventory_items where name = 'Projector'), null, 'a one-of-a-kind item has no count');
select is((select count(*)::int from public.inventory_events where action = 'added'), 2, 'both additions are in the history');

-- ---- direct writes are refused --------------------------------------------------------------------
select throws_ok($$insert into public.inventory_items (name, category_id, tracking, location_id)
  values ('Sneaky', (select id from public.inventory_categories limit 1), 'single', (select id from ids where k = 'closet'))$$, '42501', null, 'no direct insert into items');
select throws_ok($$update public.inventory_items set quantity = 99$$, '42501', null, 'no direct update of items');
select throws_ok($$truncate public.inventory_events$$, '42501', null, 'no emptying the history');
select throws_ok($$insert into public.inventory_events (item_id, action) values ((select id from ids where k = 'candy'), 'used')$$, '42501', null, 'no direct insert into the history');
select throws_ok($$insert into public.inventory_loans (item_id, borrower_user_id) values ((select id from ids where k = 'projector'), '00000000-0000-0000-0000-00000000a004')$$, '42501', null, 'no direct insert into check-outs');

-- ---- check out and in -----------------------------------------------------------------------------
select lives_ok($$select public.admin_inventory_check_out((select id from ids where k = 'projector'), '00000000-0000-0000-0000-00000000a004', current_date - 3, 'For the science fair')$$,
  'checks the projector out to a parent with a due date');
select is((select borrower_user_id from public.inventory_loans where returned_at is null), '00000000-0000-0000-0000-00000000a004'::uuid, 'the item shows who has it');
select throws_ok($$select public.admin_inventory_check_out((select id from ids where k = 'projector'), '00000000-0000-0000-0000-00000000a003')$$, 'P0001', 'It is already checked out. Check it in first.', 'cannot be checked out twice');
select throws_ok($$select public.admin_inventory_check_out((select id from ids where k = 'candy'), '00000000-0000-0000-0000-00000000a004')$$, 'P0001', null, 'a quantity item is not checked out');
select throws_ok($$select public.admin_inventory_retire((select id from ids where k = 'projector'), true, 'Broken')$$, 'P0001', 'Check the item in before retiring it.', 'a checked-out item cannot be retired');
select lives_ok($$select public.admin_inventory_check_in((select id from ids where k = 'projector'), (select id from ids where k = 'garage'), 'By the door', 'Returned after the fair')$$,
  'checks it back in to a new place');
select is((select location_id from public.inventory_items where name = 'Projector'), (select id from ids where k = 'garage'), 'and it is now at the new place');
select is((select count(*)::int from public.inventory_loans where returned_at is null), 0, 'nothing is out');
select throws_ok($$select public.admin_inventory_check_in((select id from ids where k = 'projector'))$$, 'P0001', 'It is not checked out.', 'cannot check in twice');
select is((select count(*)::int from public.inventory_events where action = 'moved'), 1, 'the change of place was logged as a move');

-- ---- reviewer accounts are never borrowers ----------------------------------------------------------
select throws_ok($$select public.admin_inventory_check_out((select id from ids where k = 'projector'), '00000000-0000-0000-0000-00000000a005')$$, 'P0001', 'Choose a person in the co-op.', 'a reviewer account cannot borrow');
select is((select count(*)::int from public.admin_inventory_people() where id = '00000000-0000-0000-0000-00000000a005'), 0, 'and is not in the people list');
select is((select count(*)::int from public.admin_inventory_people() where email like '%.inv@example.com'), 5, 'everyone else is');

-- ---- use and restock --------------------------------------------------------------------------------
select is(public.admin_inventory_use((select id from ids where k = 'candy'), 2, '00000000-0000-0000-0000-00000000a003', 'Class party'), 1.00::numeric, 'a teacher took 2 bags; 1 left');
select throws_ok($$select public.admin_inventory_use((select id from ids where k = 'candy'), 5)$$, 'P0001', 'There are only 1 bags. Fix the count first if that is wrong.', 'cannot use more than there is');
select throws_ok($$select public.admin_inventory_use((select id from ids where k = 'candy'), 0)$$, 'P0001', null, 'the amount must be more than 0');
select throws_ok($$select public.admin_inventory_use((select id from ids where k = 'projector'), 1)$$, 'P0001', null, 'a one-of-a-kind item is not used up');
select is(public.admin_inventory_use((select id from ids where k = 'candy'), 0.5, null, 'Fall party'), 0.50::numeric, 'use without naming a person');
select is(public.admin_inventory_restock((select id from ids where k = 'candy'), 6, 'Bought more'), 6.50::numeric, 'a restock adds to the count');

-- ---- edits and the history ----------------------------------------------------------------------------
select lives_ok($$select public.admin_inventory_save_item((select id from ids where k = 'candy'), 'Candy (mixed)', (select id from public.inventory_categories where name = 'Food and snacks'),
  'quantity', 7, 'bags', 2, (select id from ids where k = 'closet'), 'Bin 4', null, 450, null)$$, 'an edit can fix the count and the price');
select is((select (detail->'quantity'->>1)::numeric from public.inventory_events where action = 'edited' and item_id = (select id from ids where k = 'candy')), 7::numeric,
  'the count correction is in the history');
select throws_ok($$select public.admin_inventory_set_photo((select id from ids where k = 'candy'), 'inventory/' || (select id from ids where k = 'projector') || '/00000000-0000-0000-0000-000000000001.jpg')$$,
  'P0001', 'That is not a photo for this item.', 'a photo path must belong to the item');
select lives_ok($$select public.admin_inventory_set_photo((select id from ids where k = 'candy'), 'inventory/' || (select id from ids where k = 'candy') || '/00000000-0000-0000-0000-000000000001.jpg')$$,
  'a photo is recorded');
reset role;
select throws_ok($$update public.inventory_events set note = 'changed'$$, '23000', null, 'the history cannot be edited, even by the database owner');
select throws_ok($$delete from public.inventory_events$$, '23000', null, 'or deleted');

-- ---- usage report -------------------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a001","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
create temp table rep on commit drop as select public.admin_inventory_usage(current_date - 1, current_date + 1) as r;
select is((select (x->>'checkouts')::int from rep, jsonb_array_elements(r->'by_person') x where x->>'name' = 'Parent Example'), 1, 'report: the parent checked out one thing');
select is((select (x->>'value_cents')::int from rep, jsonb_array_elements(r->'by_person') x where x->>'name' = 'Parent Example'), 25000, 'worth the projector''s value');
select is((select (x->>'amount')::numeric from rep, jsonb_array_elements(r->'by_person_item') x where x->>'name' = 'Teacher Example'), 2::numeric, 'report: the teacher used 2 bags');
select is((select (x->>'value_cents')::int from rep, jsonb_array_elements(r->'by_person_item') x where x->>'name' = 'Teacher Example'), 800, 'valued at the price when it was used');
select is((select (x->>'uses')::int from rep, jsonb_array_elements(r->'by_item') x where x->>'item' = 'Candy (mixed)'), 2, 'report by item counts both uses');
select is((select (x->>'amount')::numeric from rep, jsonb_array_elements(r->'by_item') x where x->>'item' = 'Candy (mixed)'), 2.5::numeric, 'and the total amount');
select is((select count(*)::int from rep, jsonb_array_elements(r->'by_category') x), 2, 'report by category has the two categories used');
select is((select jsonb_array_length(public.admin_inventory_usage(current_date - 30, current_date - 20)->'by_item')), 0, 'an earlier range is empty');
select throws_ok($$select public.admin_inventory_usage(current_date, current_date - 1)$$, 'P0001', null, 'an upside-down range is refused');
reset role;

-- ---- photos ----------------------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a002","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select lives_ok($$insert into storage.objects (bucket_id, name, owner_id) values ('family-village-private',
  'inventory/00000000-0000-0000-0000-0000000000e1/00000000-0000-0000-0000-000000000002.jpg', '00000000-0000-0000-0000-00000000a002')$$, 'an admin can upload an item photo');
select throws_ok($$insert into storage.objects (bucket_id, name, owner_id) values ('family-village-private',
  'inventory/notes.txt', '00000000-0000-0000-0000-00000000a002')$$, '42501', null, 'but only a photo at the right kind of path');
select is((select count(*)::int from storage.objects where name like 'inventory/%'), 1, 'and can see it');
reset role;

-- ---- nobody else -------------------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a003","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select is((select count(*)::int from public.inventory_items) + (select count(*)::int from public.inventory_events)
  + (select count(*)::int from public.inventory_loans), 0, 'a teacher sees no items, history or check-outs, even their own');
select throws_ok($$select public.admin_inventory_use((select id from public.inventory_items limit 1), 1)$$, '42501', null, 'a teacher cannot record use');
select throws_ok($$select public.admin_inventory_people()$$, '42501', null, 'or list people');
select is((select count(*)::int from storage.objects where name like 'inventory/%'), 0, 'or see item photos');
select throws_ok($$insert into storage.objects (bucket_id, name, owner_id) values ('family-village-private',
  'inventory/00000000-0000-0000-0000-0000000000e1/00000000-0000-0000-0000-000000000003.jpg', '00000000-0000-0000-0000-00000000a003')$$, '42501', null, 'or upload one');
reset role;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a005","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select is((select count(*)::int from public.inventory_items), 0, 'a reviewer account with the admin role sees nothing');
select throws_ok($$select public.admin_inventory_save_location(null, 'Demo shed')$$, '42501', null, 'and cannot change anything');
reset role;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a006","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select throws_ok($$select public.admin_inventory_save_location(null, 'Unverified shed')$$, '42501', 'Complete two-factor verification before continuing.', 'an admin who has not used their second factor is refused');
reset role;

select set_config('request.jwt.claims', '', true);
set local role anon;
select throws_ok($$select public.admin_inventory_usage(current_date, current_date)$$, '42501', null, 'signed-out callers cannot run the report');
reset role;

select * from finish();
rollback;
