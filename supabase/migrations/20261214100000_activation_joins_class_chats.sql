-- Class chats pick people up when their account becomes active.
--
-- A class conversation's members are the class's teachers and the adults of enrolled
-- children whose profile is active. Membership was recalculated when enrollments,
-- teaching assignments or household membership changed, but not when a profile's status
-- did. A family can now be added and placed in classes before being invited, so their
-- adults are pending at every one of those moments and would never be picked up.

create or replace function private.sync_class_conversations_on_activation()
returns trigger
language plpgsql security definer set search_path to ''
as $function$
declare v_class uuid;
begin
  for v_class in
    select cv.class_id from public.conversations cv
    where cv.class_id is not null and (
      exists (select 1 from public.teacher_assignments ta where ta.class_id = cv.class_id and ta.user_id = new.id)
      or exists (
        select 1 from public.enrollments e
        join public.children c on c.id = e.child_id
        join public.family_members fm on fm.family_id = c.family_id
        where e.class_id = cv.class_id and e.status = 'active' and fm.user_id = new.id))
  loop
    perform private.sync_class_conversation(v_class);
  end loop;
  return null;
end;
$function$;
revoke all on function private.sync_class_conversations_on_activation() from public, anon, authenticated;

drop trigger if exists profiles_sync_class_conversations on public.profiles;
create trigger profiles_sync_class_conversations
  after update of status on public.profiles
  for each row
  when (new.status = 'active' and old.status is distinct from 'active')
  execute function private.sync_class_conversations_on_activation();
