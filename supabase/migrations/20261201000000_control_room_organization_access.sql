begin;

create function public.my_control_room_organizations()
returns table (id uuid, name text, role text)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id, o.name, m.role
  from public.organization_memberships as m
  join public.organizations as o on o.id = m.organization_id
  where m.user_id = (select auth.uid())
    and m.status = 'active'
    and o.status = 'active'
  order by o.name, o.id;
$$;

revoke all on function public.my_control_room_organizations()
  from public, anon, authenticated, service_role;
grant execute on function public.my_control_room_organizations() to authenticated;

comment on function public.my_control_room_organizations() is
  'Returns the signed-in caller''s active Control Room memberships in active organizations.';

commit;
