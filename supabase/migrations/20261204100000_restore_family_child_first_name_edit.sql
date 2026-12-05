-- Families can change "Goes by" on their own children again.
--
-- 20260823070148 opened first_name to family self-editing (a nickname or a
-- fixed typo should not need an administrator). Two later rewrites of
-- private.restrict_family_child_update() (20260828023602 and 20260828050408)
-- put first_name back on the blocked list while adding the service-role
-- exemption, so the Goes by box on a child's page has been failing with
-- "Families may update a child's photo, birthdate, and grade only."
--
-- last_name, last_initial, last_name_override, active and family_id stay
-- administrator-only, and the service-role / direct-database exemption stays.
create or replace function private.restrict_family_child_update()
returns trigger
language plpgsql security definer set search_path to ''
as $$
begin
  if private.has_role('admin') or auth.role() = 'service_role' or auth.role() is null then return new; end if;

  if new.last_name is distinct from old.last_name
    or new.last_initial is distinct from old.last_initial
    or new.last_name_override is distinct from old.last_name_override
    or new.active is distinct from old.active
    or new.family_id is distinct from old.family_id
  then
    raise exception 'Families may update a child''s name, photo, birthdate, and grade only.';
  end if;

  return new;
end;
$$;
