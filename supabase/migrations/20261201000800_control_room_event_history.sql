begin;

create function tvtt_private.control_room_event_day(event_timezone text)
returns date language plpgsql stable set search_path = ''
as $$
begin
  return (statement_timestamp() at time zone coalesce(nullif(event_timezone, ''), 'America/Denver'))::date;
exception when invalid_parameter_value then
  return (statement_timestamp() at time zone 'America/Denver')::date;
end;
$$;

create function public.read_control_room_client_event_page(target_organization uuid, page_offset integer default 0)
returns table (id uuid, name text, event_date date, short_description text, status text,
  publication_status text, updated_at timestamptz, has_ended boolean)
language plpgsql security definer stable set search_path = ''
as $$
declare
  can_edit boolean := tvtt_private.has_organization_role(target_organization, array['owner', 'admin', 'editor']);
  can_contribute boolean := tvtt_private.has_organization_role(target_organization, array['contributor']);
begin
  if not (can_edit or can_contribute or tvtt_private.has_organization_role(target_organization, array['viewer'])) then
    raise exception 'Active organization membership is required.' using errcode = '42501';
  end if;
  if page_offset is null or page_offset < 0 then
    raise exception 'Choose a valid page.' using errcode = '22023';
  end if;

  return query
    with visible as (
      select e.id, e.name, e.event_date, e.short_description, e.status, e.publication_status, e.updated_at,
        coalesce(coalesce(e.end_date, e.event_date) < tvtt_private.control_room_event_day(e.timezone), false) as has_ended
      from public.events e
      where e.organization_id = target_organization and e.status <> 'archived'
        and (e.publication_status = 'approved' or (e.publication_status = 'private' and (
          (can_edit and e.status in ('pending', 'active'))
          or (can_contribute and e.status = 'pending' and e.created_by = auth.uid())
        )))
    )
    select * from visible v
    order by v.has_ended, v.event_date is null,
      case when not v.has_ended then v.event_date end asc,
      case when v.has_ended then v.event_date end desc, v.id
    limit 10 offset page_offset;
end;
$$;

create function tvtt_private.protect_control_room_event_history()
returns trigger language plpgsql set search_path = ''
as $$
declare
  has_ended boolean := coalesce(old.end_date, old.event_date) < tvtt_private.control_room_event_day(old.timezone);
begin
  if auth.uid() is null or tvtt_private.is_platform_admin() then return new; end if;
  if has_ended and new.status = 'archived' and old.status <> 'archived'
    and (to_jsonb(new) - array['status', 'updated_at', 'updated_by']) = (to_jsonb(old) - array['status', 'updated_at', 'updated_by']) then
    return new;
  end if;
  if old.event_date is null or has_ended or old.status = 'archived' then
    raise exception 'Only scheduled shows that have not ended can be edited. Past shows can be archived.' using errcode = '42501';
  end if;
  if new.event_date is distinct from old.event_date and new.event_date < tvtt_private.control_room_event_day(new.timezone) then
    raise exception 'Choose today or a future date.' using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger tvtt_protect_control_room_event_history before update on public.events
  for each row execute function tvtt_private.protect_control_room_event_history();

create function tvtt_private.protect_control_room_past_publication()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if auth.uid() is null or tvtt_private.is_platform_admin() then return new; end if;
  if exists (select 1 from public.events e where e.id = new.event_id
    and (e.status = 'archived' or e.event_date is null
      or coalesce(e.end_date, e.event_date) < tvtt_private.control_room_event_day(e.timezone))) then
    raise exception 'Only scheduled shows that have not ended can be published.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger tvtt_protect_control_room_past_publication before insert or update on public.event_publications
  for each row execute function tvtt_private.protect_control_room_past_publication();

create function public.archive_control_room_client_event(target_organization uuid, target_event uuid, expected_updated_at timestamptz)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  archived_id uuid;
begin
  if not tvtt_private.has_organization_role(target_organization, array['owner', 'admin', 'editor']) then
    raise exception 'An authorized organization editor is required.' using errcode = '42501';
  end if;
  update public.events e set status = 'archived', updated_by = auth.uid()
  where e.id = target_event and e.organization_id = target_organization and e.updated_at = expected_updated_at
    and e.status <> 'archived' and coalesce(e.end_date, e.event_date) < tvtt_private.control_room_event_day(e.timezone)
  returning e.id into archived_id;
  if archived_id is null then
    raise exception 'This show changed or has not ended. Refresh events and try again.' using errcode = '40001';
  end if;
  return archived_id;
end;
$$;

revoke all on function public.read_control_room_client_event_page(uuid, integer),
  public.archive_control_room_client_event(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.read_control_room_client_event_page(uuid, integer),
  public.archive_control_room_client_event(uuid, uuid, timestamptz) to authenticated;
revoke all on function tvtt_private.protect_control_room_event_history(),
  tvtt_private.protect_control_room_past_publication() from public, anon, authenticated, service_role;

commit;
