begin;

create function public.read_my_control_room_account()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', u.id,
    'display_name', p.display_name,
    'memberships', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', o.name, 'role', m.role, 'status', m.status, 'organization_status', o.status
      ) order by o.name, o.id)
      from public.organization_memberships m
      join public.organizations o on o.id = m.organization_id
      where m.user_id = u.id
    ), '[]'::jsonb)
  )
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id = (select auth.uid()) and u.deleted_at is null and not u.is_anonymous;
$$;

revoke all on function public.read_my_control_room_account() from public, anon, authenticated, service_role;
grant execute on function public.read_my_control_room_account() to authenticated;

create or replace function public.save_control_room_display_name(target_user uuid, new_display_name text, expected_display_name text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  cleaned_name text := nullif(btrim(new_display_name), '');
  previous_name text;
  profile_exists boolean;
begin
  if actor_id is null or (target_user is distinct from actor_id and not coalesce(tvtt_private.is_platform_admin(), false)) then
    raise exception 'Platform administrator access is required to edit another account.' using errcode = '42501';
  end if;
  if char_length(cleaned_name) > 100 then
    raise exception 'A display name can have up to 100 characters.' using errcode = '22023';
  end if;

  perform 1 from auth.users u where u.id = target_user and u.deleted_at is null and not u.is_anonymous for share;
  if not found then
    raise exception 'This Supabase Auth account is no longer available.' using errcode = '22023';
  end if;

  select p.display_name into previous_name from public.profiles p where p.id = target_user for update;
  profile_exists := found;
  if previous_name is not distinct from cleaned_name then
    return previous_name;
  end if;
  if previous_name is distinct from expected_display_name then
    raise exception 'The display name changed. Reload it before editing again.' using errcode = '40001';
  end if;

  if profile_exists then
    update public.profiles p set display_name = cleaned_name where p.id = target_user;
  else
    insert into public.profiles (id, display_name) values (target_user, cleaned_name) on conflict (id) do nothing;
    if not found then
      raise exception 'The profile changed. Reload it before editing again.' using errcode = '40001';
    end if;
  end if;

  insert into public.audit_log (table_name, record_id, action, old_values, new_values, record_key, performed_by)
  values ('profiles', target_user, case when profile_exists then 'UPDATE' else 'INSERT' end,
    case when profile_exists then jsonb_build_object('display_name', previous_name) end,
    jsonb_build_object('display_name', cleaned_name), jsonb_build_object('id', target_user), actor_id);
  return cleaned_name;
end;
$$;

revoke all on function public.save_control_room_display_name(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.save_control_room_display_name(uuid, text, text) to authenticated;

commit;
