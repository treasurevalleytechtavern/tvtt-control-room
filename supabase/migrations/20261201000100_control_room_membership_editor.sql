begin;

create function public.save_control_room_membership(
  target_organization uuid,
  target_user uuid,
  membership_role text,
  membership_status text,
  expected_updated_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  organization_status text;
  previous public.organization_memberships%rowtype;
  saved public.organization_memberships%rowtype;
begin
  if not tvtt_private.is_platform_admin() or target_user = actor_id then
    raise exception 'Platform administrator access is required, and you cannot edit your own membership.' using errcode = '42501';
  end if;

  if target_organization is null or target_user is null
    or membership_role is null or membership_role not in ('owner', 'admin', 'editor', 'contributor', 'viewer')
    or membership_status is null or membership_status not in ('active', 'inactive') then
    raise exception 'Choose a valid organization, user, role and status.' using errcode = '22023';
  end if;

  -- Lock in user, organization, membership order, including during first assignment.
  perform 1 from auth.users u
  where u.id = target_user and not u.is_anonymous
    and (membership_status = 'inactive' or (u.email_confirmed_at is not null
      and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())))
  for share;
  if not found then
    raise exception 'No eligible Supabase Auth account found for this user ID.' using errcode = '22023';
  end if;

  select o.status into organization_status from public.organizations o
  where o.id = target_organization for share;
  if not found or (membership_status = 'active' and organization_status <> 'active') then
    raise exception 'Choose an existing organization that is active before granting access.' using errcode = '22023';
  end if;

  select * into previous from public.organization_memberships m
  where m.organization_id = target_organization and m.user_id = target_user for update;
  if previous.updated_at is distinct from expected_updated_at then
    raise exception 'Membership changed. Look up the membership again before saving.' using errcode = '40001';
  end if;

  if previous.id is null then
    insert into public.profiles (id) values (target_user) on conflict (id) do nothing;
    insert into public.organization_memberships (organization_id, user_id, role, status)
    values (target_organization, target_user, membership_role, membership_status)
    on conflict (organization_id, user_id) do nothing returning * into saved;
    if not found then
      raise exception 'Membership changed. Look up the membership again before saving.' using errcode = '40001';
    end if;
  elsif previous.role <> membership_role or previous.status <> membership_status then
    update public.organization_memberships m set role = membership_role, status = membership_status
    where m.id = previous.id returning * into saved;
  else
    return;
  end if;

  insert into public.audit_log (organization_id, table_name, record_id, action, old_values, new_values, record_key, performed_by)
  values (target_organization, 'organization_memberships', saved.id,
    case when previous.id is null then 'INSERT' else 'UPDATE' end,
    case when previous.id is not null then to_jsonb(previous) end,
    to_jsonb(saved), jsonb_build_object('id', saved.id), actor_id);
end;
$$;

revoke all on function public.save_control_room_membership(uuid, uuid, text, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.save_control_room_membership(uuid, uuid, text, text, timestamptz) to authenticated;

commit;
