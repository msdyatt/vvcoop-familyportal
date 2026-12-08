-- The document library: administrators hold it, class uploads join it by themselves,
-- and removing a file from a class is not deleting it from the library.
begin;
select plan(13);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@t.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000a2', 'teacher@t.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000b1', 'p1@t.test', 'authenticated', 'authenticated');
update public.profiles set status = 'active', display_name = split_part(email, '@', 1) where email like '%@t.test';
insert into public.user_roles (user_id, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin'), ('00000000-0000-0000-0000-0000000000a2', 'teacher'),
  ('00000000-0000-0000-0000-0000000000b1', 'parent');
insert into public.families (id, display_name) values ('00000000-0000-0000-0000-0000000000f1', 'One');
insert into public.family_members (family_id, user_id, relationship) values
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'Parent');
insert into public.children (id, family_id, first_name) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', 'K1');
insert into public.classes (id, title, grades, active) values
  ('00000000-0000-0000-0000-0000000000d1', 'Class One', '{}', true), ('00000000-0000-0000-0000-0000000000d2', 'Class Two', '{}', true);
insert into public.teacher_assignments (class_id, user_id, assignment_role) values
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a2', 'lead');
insert into public.enrollments (class_id, child_id, status) values
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'active');

-- A file that was on a class before the library existed is gone through by the migration's
-- backfill logic; here the same shape is checked through the trigger.

-- ---- a lead teacher adds a file to their class: it appears in the library --------------------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$insert into public.documents (class_id, kind, title, storage_path, uploaded_by_user_id)
  values ('00000000-0000-0000-0000-0000000000d1', 'curriculum', 'Spelling plan', 'handouts/aaa-spelling.pdf', '00000000-0000-0000-0000-0000000000a2')$$,
  'a lead teacher can still add a file to their class');
select is((select count(*)::int from public.library_files), 0, 'but a teacher cannot read the library itself');
select throws_ok($$insert into public.library_files (title, storage_path) values ('Sneaky', 'handouts/sneaky.pdf')$$, '42501', null, 'or write to it directly');
reset role;

select is((select count(*)::int from public.library_files where storage_path = 'handouts/aaa-spelling.pdf' and source_class_id = '00000000-0000-0000-0000-0000000000d1'), 1, 'the file joined the library, remembering which class it came from');
select isnt((select library_file_id from public.documents where storage_path = 'handouts/aaa-spelling.pdf'), null, 'and the class row points at it');

-- ---- an administrator assigns it to a second class ---------------------------------------------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.library_files), 1, 'an administrator sees the library');
select lives_ok($$insert into public.documents (class_id, kind, title, storage_path, uploaded_by_user_id, library_file_id)
  select '00000000-0000-0000-0000-0000000000d2', 'handout', title, storage_path, '00000000-0000-0000-0000-0000000000a1', id from public.library_files$$,
  'an administrator can put a library file on another class');
select throws_ok($$insert into public.documents (class_id, kind, title, storage_path, uploaded_by_user_id, library_file_id)
  select '00000000-0000-0000-0000-0000000000d2', 'handout', title, storage_path, '00000000-0000-0000-0000-0000000000a1', id from public.library_files$$,
  '23505', null, 'but not the same one twice');
select is((select count(*)::int from public.library_files), 1, 'assigning does not make a second library entry');
reset role;

-- ---- removing from a class keeps it in the library ---------------------------------------------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
set local role authenticated;
delete from public.documents where class_id = '00000000-0000-0000-0000-0000000000d2';
select is((select count(*)::int from public.library_files), 1, 'removing a file from a class leaves it in the library');
select is((select count(*)::int from public.documents where storage_path = 'handouts/aaa-spelling.pdf'), 1, 'and on the other class');

-- ---- a parent cannot read the library (while it still holds a file)
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.library_files), 0, 'a parent cannot read the library');
reset role;

-- ---- deleting from the library removes it everywhere -------------------------------------------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
set local role authenticated;
delete from public.library_files where storage_path = 'handouts/aaa-spelling.pdf';
select is((select count(*)::int from public.documents where storage_path = 'handouts/aaa-spelling.pdf'), 0, 'deleting a library file removes it from every class');
reset role;

select * from finish();
rollback;
