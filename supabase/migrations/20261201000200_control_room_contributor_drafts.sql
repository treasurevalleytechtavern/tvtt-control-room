begin;

create function public.submit_control_room_event_draft(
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
  if not tvtt_private.has_organization_role(target_organization, array['contributor']) then
    raise exception 'An active contributor membership is required.' using errcode = '42501';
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

  if saved_id is null then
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

revoke all on function public.submit_control_room_event_draft(uuid, uuid, text, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.submit_control_room_event_draft(uuid, uuid, text, date, text) to authenticated;

commit;
