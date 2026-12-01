begin;

create function public.read_control_room_editor_work(target_organization uuid)
returns jsonb
language plpgsql security definer stable set search_path = ''
as $$
begin
  if not tvtt_private.has_organization_role(target_organization, array['owner', 'admin', 'editor']) then
    raise exception 'An authorized organization editor is required.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'websites', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'status', w.status) order by w.name)
      from public.websites w where w.organization_id = target_organization), '[]'::jsonb),
    'publications', coalesce((select jsonb_agg(jsonb_build_object('event_id', p.event_id, 'website_id', p.website_id))
      from public.published_events p join public.events e on e.id = p.event_id join public.websites w on w.id = p.website_id
      where e.organization_id = target_organization and w.organization_id = target_organization), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(to_jsonb(review) order by review.event_date nulls first, review.name)
      from (
        select e.id, e.name, e.event_date, e.status = 'pending' or e.confirmed_at is null as needs_confirmation,
          array_remove(array[
            case when e.status = 'pending' or e.confirmed_at is null then 'Confirm the booking' end,
            case when e.event_date is null then 'Add an event date' end,
            case when e.venue_id is null then 'Check the venue' end,
            case when e.show_time is null then 'Check the show time' end,
            case when e.admission_type = 'unknown' then 'Check admission and ticket details' end,
            case when e.event_type in ('concert', 'festival') and not exists (
              select 1 from public.event_artists a where a.event_id = e.id and a.appearance_status = 'confirmed'
            ) then 'Check the lineup' end,
            case when coalesce(nullif(btrim(e.short_description), ''), nullif(btrim(e.description), '')) is null then 'Add a description' end
          ], null) as checks,
          coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'type', t.task_type, 'status', t.status) order by t.id)
            from public.tasks t where t.event_id = e.id and t.organization_id = target_organization
              and t.task_type in ('booking_confirmation', 'publication_review')
              and t.status not in ('completed', 'cancelled')), '[]'::jsonb) as tasks
        from public.events e where e.organization_id = target_organization and e.status in ('pending', 'active')
          and (e.event_date is null or coalesce(e.end_date, e.event_date) >= (now() at time zone 'America/Denver')::date)
      ) review where cardinality(review.checks) > 0 or jsonb_array_length(review.tasks) > 0), '[]'::jsonb)
  );
end;
$$;

create function public.confirm_control_room_client_show(target_organization uuid, target_event uuid, expected_updated_at timestamptz)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  saved_id uuid;
begin
  if not tvtt_private.has_organization_role(target_organization, array['owner', 'admin', 'editor']) then
    raise exception 'An authorized organization editor is required.' using errcode = '42501';
  end if;
  update public.events e set status = 'active', confirmed_at = coalesce(e.confirmed_at, statement_timestamp()), updated_by = auth.uid()
  where e.id = target_event and e.organization_id = target_organization and e.updated_at = expected_updated_at
    and (e.status = 'pending' or (e.status = 'active' and e.confirmed_at is null)) and e.event_date is not null
    and not (e.status = 'pending' and e.publication_status = 'approved' and exists (
      select 1 from public.event_publications p where p.event_id = e.id and p.status = 'approved'
    ))
  returning e.id into saved_id;
  if saved_id is null then
    raise exception 'The show needs a date, has existing publication approvals, or changed. Refresh the list before confirming.' using errcode = '40001';
  end if;
  update public.tasks t set status = 'completed', completed_at = statement_timestamp(), updated_by = auth.uid()
  where t.event_id = saved_id and t.organization_id = target_organization
    and t.task_type = 'booking_confirmation' and t.status not in ('completed', 'cancelled');
  return saved_id;
end;
$$;

create function public.publish_control_room_client_show(target_organization uuid, target_event uuid,
  target_website uuid, expected_updated_at timestamptz)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  published_at timestamptz := statement_timestamp();
  show_record public.events%rowtype;
  publication_id uuid;
begin
  if not tvtt_private.has_organization_role(target_organization, array['owner', 'admin', 'editor']) then
    raise exception 'An authorized organization editor is required.' using errcode = '42501';
  end if;
  select * into show_record from public.events e
  where e.id = target_event and e.organization_id = target_organization for update;
  if not found or show_record.updated_at is distinct from expected_updated_at then
    raise exception 'The show changed or is no longer available. Refresh the events list.' using errcode = '40001';
  end if;
  if show_record.status <> 'active' or show_record.confirmed_at is null or show_record.event_date is null then
    raise exception 'Confirm the show before publishing it.' using errcode = '22023';
  end if;
  if show_record.publication_status = 'unpublished' then
    raise exception 'TVTT withdrew this show from publication. Ask TVTT to review it before republishing.' using errcode = '22023';
  end if;
  if show_record.announcement_at > published_at then
    raise exception 'This show has a future announcement time. Ask TVTT to update that schedule before publishing now.' using errcode = '22023';
  end if;
  perform 1 from public.websites w where w.id = target_website and w.organization_id = target_organization
    and w.status = 'active' for share;
  if not found then
    raise exception 'Choose an active website owned by this organization.' using errcode = '22023';
  end if;

  perform 1 from public.event_publications p where p.event_id = target_event order by p.id for update;
  select p.publication_id into publication_id from public.published_events p
  where p.event_id = target_event and p.website_id = target_website;
  if publication_id is not null then return publication_id; end if;
  if show_record.publication_status <> 'approved' and exists (
    select 1 from public.event_publications p where p.event_id = target_event
      and p.website_id <> target_website and p.status = 'approved'
  ) then
    raise exception 'Approval would also release this show to another website. Ask TVTT to review the existing destinations.' using errcode = '22023';
  end if;
  if exists (select 1 from public.event_publications p where p.event_id = target_event
    and p.website_id = target_website and (p.unpublish_at <= published_at or p.status = 'rejected')) then
    raise exception 'This destination was rejected or has an expired publish window. Ask TVTT to review it.' using errcode = '22023';
  end if;

  update public.events set publication_status = 'approved', updated_by = actor_id
  where id = target_event and publication_status <> 'approved';
  insert into public.event_publications as p (event_id, website_id, status, source, publish_at, approved_at, approved_by,
    first_published_at, last_published_at, created_by, updated_by)
  values (target_event, target_website, 'approved', 'client_submission', published_at, published_at, actor_id,
    published_at, published_at, actor_id, actor_id)
  on conflict (event_id, website_id) do update set status = 'approved', publish_at = excluded.publish_at,
    approved_at = excluded.approved_at, approved_by = excluded.approved_by,
    first_published_at = coalesce(p.first_published_at, excluded.first_published_at), last_published_at = excluded.last_published_at,
    updated_by = excluded.updated_by
  returning p.id into publication_id;

  update public.tasks t set status = 'completed', completed_at = published_at, updated_by = actor_id
  where t.event_id = target_event and t.organization_id = target_organization and t.task_type = 'publication_review'
    and t.title like 'Review event draft:%' and t.status not in ('completed', 'cancelled');
  return publication_id;
end;
$$;

revoke all on function public.read_control_room_editor_work(uuid),
  public.confirm_control_room_client_show(uuid, uuid, timestamptz),
  public.publish_control_room_client_show(uuid, uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.read_control_room_editor_work(uuid),
  public.confirm_control_room_client_show(uuid, uuid, timestamptz),
  public.publish_control_room_client_show(uuid, uuid, uuid, timestamptz) to authenticated;

commit;
