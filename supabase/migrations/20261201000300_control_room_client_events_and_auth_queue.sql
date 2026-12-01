begin;

create or replace function public.submit_control_room_event_draft(
  target_organization uuid, request_id uuid, event_name text, show_date date, event_description text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  draft_name text := btrim(event_name);
  draft_description text := nullif(btrim(event_description), '');
  draft_slug text;
  saved_id uuid;
begin
  if not tvtt_private.has_organization_role(target_organization, array['contributor', 'editor', 'admin', 'owner']) then
    raise exception 'Your organization membership does not allow draft submission.' using errcode = '42501';
  end if;

  if request_id is null or draft_name is null or char_length(draft_name) not between 1 and 150
    or show_date is null or not isfinite(show_date) or char_length(draft_description) > 2000 then
    raise exception 'Enter an event name, a valid date, and a description of up to 2,000 characters.' using errcode = '22023';
  end if;

  draft_slug := coalesce(nullif(trim(both '-' from regexp_replace(lower(draft_name), '[^a-z0-9]+', '-', 'g')), ''), 'event')
    || '-' || replace(request_id::text, '-', '');

  insert into public.events (id, organization_id, name, slug, event_date, short_description,
    status, publication_status, created_by, updated_by)
  values (request_id, target_organization, draft_name, draft_slug, show_date, draft_description,
    'pending', 'private', actor_id, actor_id)
  on conflict (id) do nothing returning id into saved_id;

  if saved_id is not null then
    insert into public.tasks (organization_id, event_id, title, task_type, status, visibility, created_by, updated_by)
    values (target_organization, saved_id, 'Review event draft: ' || draft_name,
      'publication_review', 'open', 'tvtt_only', actor_id, actor_id);
  else
    select e.id into saved_id from public.events e
    where e.id = request_id and e.created_by = actor_id and e.organization_id = target_organization
      and e.name = draft_name and e.event_date = show_date and e.short_description is not distinct from draft_description;
    if saved_id is null then
      raise exception 'This submission could not be confirmed.' using errcode = '40001';
    end if;
  end if;
  return saved_id;
end;
$$;

create function public.read_control_room_client_events(target_organization uuid)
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
    and (e.publication_status = 'approved' or (e.publication_status = 'private' and e.status = 'pending'
      and (can_edit or (can_contribute and e.created_by = auth.uid()))))
  order by e.event_date desc nulls last, e.id
  limit 100;
end;
$$;

create function public.edit_control_room_client_draft(target_organization uuid, target_event uuid,
  expected_updated_at timestamptz, event_name text, show_date date, event_description text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  saved_id uuid;
  draft_name text := btrim(event_name);
  draft_description text := nullif(btrim(event_description), '');
begin
  if not tvtt_private.has_organization_role(target_organization, array['owner', 'admin', 'editor']) then
    raise exception 'An authorized organization editor is required.' using errcode = '42501';
  end if;
  if draft_name is null or char_length(draft_name) not between 1 and 150 or show_date is null
    or not isfinite(show_date) or char_length(draft_description) > 2000 then
    raise exception 'Check the event name, date, and description.' using errcode = '22023';
  end if;

  update public.events e set name = draft_name, event_date = show_date, short_description = draft_description,
    updated_by = auth.uid()
  where e.id = target_event and e.organization_id = target_organization and e.updated_at = expected_updated_at
    and e.status = 'pending' and e.publication_status = 'private'
    and not exists (select 1 from public.event_publications p where p.event_id = e.id and p.status = 'published')
  returning e.id into saved_id;
  if saved_id is null then
    raise exception 'Draft changed or is no longer available to edit. Refresh the events list.' using errcode = '40001';
  end if;
  return saved_id;
end;
$$;

create function public.list_control_room_auth_accounts()
returns table (id uuid, email text, account_status text)
language plpgsql security definer stable set search_path = ''
as $$
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Platform administrator access is required.' using errcode = '42501';
  end if;
  return query select u.id, u.email::text,
    case when u.banned_until > now() then 'Suspended'
      when u.email_confirmed_at is null then 'Unconfirmed' else 'Confirmed' end
  from auth.users u
  where u.deleted_at is null and not u.is_anonymous
  order by u.id;
end;
$$;

revoke all on function public.submit_control_room_event_draft(uuid, uuid, text, date, text),
  public.read_control_room_client_events(uuid),
  public.edit_control_room_client_draft(uuid, uuid, timestamptz, text, date, text),
  public.list_control_room_auth_accounts() from public, anon, authenticated, service_role;
grant execute on function public.submit_control_room_event_draft(uuid, uuid, text, date, text),
  public.read_control_room_client_events(uuid),
  public.edit_control_room_client_draft(uuid, uuid, timestamptz, text, date, text),
  public.list_control_room_auth_accounts() to authenticated;

commit;
