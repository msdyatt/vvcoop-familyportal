-- A parent added before being invited is pending while their child is placed in classes;
-- they join the class chats at the moment they become active.
begin;
select plan(5);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000000a2', 'teacher@t.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000b1', 'p1@t.test', 'authenticated', 'authenticated');
update public.profiles set status = 'active' where email = 'teacher@t.test';
insert into public.user_roles (user_id, role) values
  ('00000000-0000-0000-0000-0000000000a2', 'teacher'), ('00000000-0000-0000-0000-0000000000b1', 'parent');
insert into public.families (id, display_name, last_name) values ('00000000-0000-0000-0000-0000000000f1', 'One', 'One');
insert into public.family_members (family_id, user_id, relationship) values
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'Family administrator');
insert into public.children (id, family_id, first_name) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', 'K1');
insert into public.classes (id, title, grades, active) values ('00000000-0000-0000-0000-0000000000d1', 'Class One', '{}', true);
insert into public.teacher_assignments (class_id, user_id, assignment_role) values
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a2', 'lead');
insert into public.conversations (kind, class_id) values ('class', '00000000-0000-0000-0000-0000000000d1');
insert into public.enrollments (class_id, child_id, status) values
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'active');

select is((select status::text from public.profiles where email = 'p1@t.test'), 'pending', 'an account that has not been invited is pending');
select is((select count(*)::int from public.conversation_members where user_id = '00000000-0000-0000-0000-0000000000b1'), 0, 'and is in no chats');

update public.profiles set status = 'active' where id = '00000000-0000-0000-0000-0000000000b1';
select is((select count(*)::int from public.conversation_members m join public.conversations c on c.id = m.conversation_id
  where c.kind = 'class' and m.user_id = '00000000-0000-0000-0000-0000000000b1'), 1, 'becoming active adds them to their child''s class chat');
select ok(exists (select 1 from public.conversation_members m join public.conversations c on c.id = m.conversation_id
  where c.kind = 'class' and m.user_id = '00000000-0000-0000-0000-0000000000a2'), 'the teacher is in it too');
select lives_ok($$update public.profiles set status = 'active' where id = '00000000-0000-0000-0000-0000000000b1'$$, 'saving an already active account again is harmless');

select * from finish();
rollback;
