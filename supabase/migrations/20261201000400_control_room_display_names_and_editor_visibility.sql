begin;

create function public.save_control_room_display_name(target_user uuid, new_display_name text, expected_display_name text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  cleaned_name text := nullif(btrim(new_display_name), '');
  previous_name text;
  profile_exists boolean;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Platform administrator access is required.' using errcode = '42501';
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
    raise exception 'The display name changed. Refresh Access Management before editing it again.' using errcode = '40001';
  end if;

  if profile_exists then
    update public.profiles p set display_name = cleaned_name where p.id = target_user;
  else
    insert into public.profiles (id, display_name) values (target_user, cleaned_name) on conflict (id) do nothing;
    if not found then
      raise exception 'The profile changed. Refresh Access Management before editing it again.' using errcode = '40001';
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

create or replace function public.read_control_room_client_events(target_organization uuid)
returns table (id uuid, name text, event_date date, short_description text, status text,
  publication_status text, updated_at timestamptz)
language plpgsql security definer stable set search_path = ''
as $$
declare
  can_edit boolean := tvtt_private.has_organization_role(target_organization, array['owner', 'admin', 'editor']);
  can_contribute boolean := tvtt_private.has_organization_role(target_organization, array['contributor']);
begin
  if not (can_edit or can_contribute or tvtt_private.has_organization_role(target_organization, array['viewer'])) then
    raise exception 'Active organization membership is required.' using errcode = '42501';
  end if;

  return query select e.id, e.name, e.event_date, e.short_description, e.status, e.publication_status, e.updated_at
  from public.events e
  where e.organization_id = target_organization
    and (e.publication_status = 'approved' or (e.publication_status = 'private' and (
      (can_edit and e.status in ('pending', 'active'))
      or (can_contribute and e.status = 'pending' and e.created_by = auth.uid())
    )))
  order by e.event_date desc nulls last, e.id
  limit 100;
end;
$$;

commit;
