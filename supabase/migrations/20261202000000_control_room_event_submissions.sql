begin;

-- Reuse the existing normalized editor snapshot and its field-whitelisted row writer.
create function tvtt_private.client_event_snapshot(event_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'event', to_jsonb(e),
    'lineup', coalesce((select jsonb_agg(to_jsonb(r) order by r.artist_id) from public.event_artists r where r.event_id = e.id), '[]'),
    'tickets', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from public.ticket_links r where r.event_id = e.id), '[]'),
    'promoters', coalesce((select jsonb_agg(to_jsonb(r) order by r.promoter_id) from public.event_promoters r where r.event_id = e.id), '[]'),
    'tours', coalesce((select jsonb_agg(to_jsonb(r) order by r.tour_id) from public.event_tours r where r.event_id = e.id), '[]'),
    'genres', coalesce((select jsonb_agg(to_jsonb(r) order by r.genre_id) from public.event_genres r where r.event_id = e.id), '[]'),
    'media', coalesce((select jsonb_agg(to_jsonb(r) order by r.asset_id) from public.event_assets r where r.event_id = e.id), '[]'),
    'publications', coalesce((select jsonb_agg(to_jsonb(r) order by r.website_id) from public.event_publications r where r.event_id = e.id), '[]')
  ) from public.events e where e.id = client_event_snapshot.event_id;
$$;

create table tvtt_private.control_room_event_submissions (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  event_id uuid references public.events(id) on delete set null,
  author_id uuid not null,
  revision uuid not null,
  base jsonb,
  changes jsonb not null,
  state text not null default 'draft' check (state in ('draft', 'submitted', 'applied', 'declined')),
  changed_at timestamptz not null default now(),
  release_plan jsonb,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text
);
alter table tvtt_private.control_room_event_submissions enable row level security;
revoke all on table tvtt_private.control_room_event_submissions from public, anon, authenticated, service_role;
create index control_room_submissions_queue on tvtt_private.control_room_event_submissions (organization_id, state, changed_at desc);
create unique index control_room_submissions_active_event on tvtt_private.control_room_event_submissions (event_id)
  where event_id is not null and state in ('draft', 'submitted');

create function tvtt_private.control_room_can(target_org uuid, capability text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null and (tvtt_private.is_platform_admin() or
    tvtt_private.has_organization_role(target_org, case capability
      when 'own' then array['owner', 'admin']
      when 'edit' then array['owner', 'admin', 'editor']
      when 'contribute' then array['owner', 'admin', 'editor', 'contributor']
      else array[]::text[] end));
$$;

create function tvtt_private.control_room_shared_destination(target_org uuid, target_event uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists(select 1 from public.event_publications p join public.websites w on w.id = p.website_id
    where p.event_id = target_event and p.status = 'approved' and w.organization_id is distinct from target_org);
$$;

create function public.read_control_room_submissions(target_organization uuid default null, page_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if not tvtt_private.control_room_can(target_organization, 'contribute') then
    raise exception 'An active organization membership is required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(entry)) from (
    select s.id, s.organization_id, o.name as organization, s.event_id, s.revision, s.state, s.review_note,
      coalesce(s.changes #>> '{event,name}', s.base #>> '{event,name}', 'Untitled event') as name,
      case when (s.changes -> 'event') ? 'event_date' then s.changes #>> '{event,event_date}'
        else s.base #>> '{event,event_date}' end as event_date,
      s.changed_at, e.publication_status, s.author_id = auth.uid() as is_author,
      (select count(*) from public.published_events feed join public.websites w on w.id = feed.website_id
        where feed.event_id = s.event_id and (w.organization_id = s.organization_id or tvtt_private.is_platform_admin())) as live_sites,
      coalesce(e.publication_status = 'approved' or exists(select 1 from public.event_publications p
        where p.event_id = s.event_id and p.status = 'approved'), false) as needs_owner,
      s.changes ? 'directory_request' as has_directory_request,
      s.state = 'submitted' and s.release_plan is not null as releasing,
      array_remove(array[
        case when (coalesce(s.base -> 'event','{}') || (s.changes -> 'event')) ->> 'name' is null then 'Event name' end,
        case when (coalesce(s.base -> 'event','{}') || (s.changes -> 'event')) ->> 'event_date' is null then 'Show date' end,
        case when (coalesce(s.base -> 'event','{}') || (s.changes -> 'event')) ->> 'venue_id' is null then 'Venue' end,
        case when (coalesce(s.base -> 'event','{}') || (s.changes -> 'event')) ->> 'short_description' is null then 'Short description' end,
        case when coalesce(jsonb_array_length(s.changes -> 'media'), 0) + coalesce(jsonb_array_length(s.base -> 'media'), 0) = 0 then 'Artwork' end
      ], null) as missing
    from tvtt_private.control_room_event_submissions s
    join public.organizations o on o.id = s.organization_id
    left join public.events e on e.id = s.event_id
    where (target_organization is null or target_organization = s.organization_id)
      and ((s.author_id = auth.uid() and (s.base is null or tvtt_private.control_room_can(s.organization_id,'edit')))
        or (s.state <> 'draft' and tvtt_private.control_room_can(s.organization_id, 'edit'))
        or tvtt_private.is_platform_admin())
    order by case s.state when 'submitted' then 0 when 'draft' then 1 else 2 end, s.changed_at desc, s.id
    limit 30 offset greatest(page_offset, 0)
  ) entry), '[]');
end;
$$;

create function public.read_control_room_submission(target_organization uuid, target_submission uuid default null, target_event uuid default null)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  entry tvtt_private.control_room_event_submissions%rowtype;
  snapshot jsonb;
  org uuid := target_organization;
  event_id uuid := target_event;
  directory jsonb := '{}'::jsonb;
  group_info record;
  rows jsonb;
begin
  if not tvtt_private.control_room_can(org, 'contribute') then
    raise exception 'An active organization membership is required.' using errcode = '42501';
  end if;
  if target_submission is not null then
    select * into entry from tvtt_private.control_room_event_submissions s
      where s.id = target_submission and s.organization_id = org
        and ((s.author_id = auth.uid() and (s.base is null or tvtt_private.control_room_can(org,'edit')))
          or (s.state <> 'draft' and tvtt_private.control_room_can(org, 'edit'))
          or tvtt_private.is_platform_admin());
    if not found then raise exception 'This submission is unavailable.' using errcode = '42501'; end if;
    event_id := entry.event_id;
    snapshot := entry.base;
  elsif event_id is not null then
    if not tvtt_private.control_room_can(org, 'edit') or not exists (
      select 1 from public.events e where e.id = event_id and e.organization_id = org and e.status <> 'archived'
    ) then raise exception 'This event is unavailable for editing.' using errcode = '42501'; end if;
    snapshot := tvtt_private.client_event_snapshot(event_id);
  end if;
  for group_info in select * from (values
    ('organizations','id,name,status','r.id = $1'),
    ('venues','id,name,city,region,organization_id,activity_status,timezone,default_age_policy,market',
      'r.directory_status = ''listed'' or r.organization_id = $1 or r.id = ($2 #>> ''{event,venue_id}'')::uuid or (r.organization_id is null and r.activity_status in (''active'', ''unknown''))'),
    ('artists','id,name,city,region,organization_id,activity_status',
      'r.directory_status = ''listed'' or r.organization_id = $1 or exists(select 1 from public.event_artists x where x.event_id = $3 and x.artist_id = r.id) or (r.organization_id is null and r.activity_status in (''active'', ''unknown''))'),
    ('promoters','id,name,organization_id','r.directory_status = ''listed'' or r.organization_id = $1 or r.organization_id is null or exists(select 1 from public.event_promoters x where x.event_id = $3 and x.promoter_id = r.id)'),
    ('genres','id,name','true'),
    ('tours','id,name,organization_id','r.organization_id = $1 or (r.publication_status = ''approved'' and r.status = ''active'') or exists(select 1 from public.event_tours x where x.event_id = $3 and x.tour_id = r.id)'),
    ('assets','id,title,asset_type,status,storage_bucket,storage_path,mime_type,external_url,alt_text,credit_text',
      'r.organization_id = $1 and r.status in (''received'', ''ready'') and (r.storage_path is null or r.storage_path not like ''control-room/submissions/%'' or exists(select 1 from public.event_assets x where x.asset_id = r.id)) or exists(select 1 from public.event_assets x where x.event_id = $3 and x.asset_id = r.id) or r.id::text in (select a ->> ''id'' from jsonb_array_elements(coalesce($4 -> ''artwork'',''[]'')) a)'),
    ('websites','id,name,organization_id,status','r.organization_id = $1'),
    ('website_venues','website_id,venue_id','exists (select 1 from public.websites w where w.id = r.website_id and w.organization_id = $1)'),
    ('website_artists','website_id,artist_id','exists (select 1 from public.websites w where w.id = r.website_id and w.organization_id = $1)'),
    ('website_promoters','website_id,promoter_id','exists (select 1 from public.websites w where w.id = r.website_id and w.organization_id = $1)')
  ) groups(table_name, fields, predicate) loop
    execute format('select coalesce(jsonb_agg(to_jsonb(choice)), ''[]'') from (select %s from public.%I r where %s) choice',
      group_info.fields, group_info.table_name, group_info.predicate)
      into rows using org, snapshot, event_id, entry.changes;
    directory := directory || jsonb_build_object(group_info.table_name, rows);
  end loop;
  directory := directory || jsonb_build_object('sources', '[]'::jsonb, 'artist_genres', coalesce((
    select jsonb_agg(jsonb_build_object('artist_id', g.artist_id, 'genre_id', g.genre_id))
    from public.artist_genres g where g.artist_id::text in (select a ->> 'id' from jsonb_array_elements(directory -> 'artists') a)
  ), '[]'));
  return jsonb_build_object('directory', directory, 'snapshot', snapshot,
    'base_revision', md5(snapshot::text), 'changes', entry.changes, 'revision', entry.revision, 'state', entry.state,
    'event_id', event_id, 'editable', entry.release_plan is null and (entry.id is null or (entry.state = 'draft' and (entry.author_id = auth.uid() or tvtt_private.is_platform_admin()))
      or (entry.state = 'submitted' and tvtt_private.control_room_can(org, 'edit'))));
end;
$$;

create function public.match_control_room_events(target_organization uuid, event_name text, show_date date, target_venue uuid default null)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if not tvtt_private.control_room_can(target_organization, 'contribute') then
    raise exception 'Organization access is required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(candidate)) from (
    select e.id, e.name, e.event_date, v.name as venue, e.organization_id = target_organization as owned
    from public.events e left join public.venues v on v.id = e.venue_id
    where e.event_date = show_date and e.status <> 'archived'
      and (e.organization_id = target_organization and (tvtt_private.control_room_can(target_organization, 'edit') or e.created_by = auth.uid())
        or exists (select 1 from public.published_events p where p.event_id = e.id))
      and (lower(btrim(e.name)) = lower(btrim(event_name)) or (target_venue is not null and e.venue_id = target_venue))
    order by e.name limit 12
  ) candidate), '[]');
end;
$$;
create function public.save_control_room_submission(target_organization uuid, target_submission uuid,
  target_event uuid, expected_revision uuid, base_revision text, request_id uuid, draft jsonb)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  entry tvtt_private.control_room_event_submissions%rowtype;
  snapshot jsonb;
  artwork jsonb;
  asset public.assets%rowtype;
  extension text;
  allowed_event_keys constant text[] := string_to_array('venue_id name event_type event_date doors_time show_time end_date end_time timezone age_restriction age_restriction_notes status cancellation_message short_description description admission_type ticket_status tickets_on_sale_at advance_price door_price currency_code ticket_price_notes info_url facebook_event_url announcement_at', ' ');
begin
  if not tvtt_private.control_room_can(target_organization, 'contribute') then
    raise exception 'Organization access is required.' using errcode = '42501';
  end if;
  if target_submission is null or request_id is null or jsonb_typeof(draft -> 'event') is distinct from 'object'
    or octet_length(draft::text) > 200000
    or exists (select 1 from jsonb_object_keys(draft) k where k not in
      ('event','lineup','tickets','promoters','tours','genres','media','detach','artwork','submission_note','directory_request','time_parts'))
    or exists (select 1 from jsonb_object_keys(draft -> 'event') k where k <> all(allowed_event_keys))
    or coalesce(draft #>> '{event,status}', 'pending') not in ('pending','active','cancelled')
    or (draft ? 'time_parts' and jsonb_typeof(draft -> 'time_parts') <> 'object')
    or char_length(draft ->> 'submission_note') > 4000 or char_length(draft ->> 'directory_request') > 4000
  then raise exception 'Check the submission fields and try again.' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended(target_submission::text, 1));
  select * into entry from tvtt_private.control_room_event_submissions s where s.id = target_submission for update;
  if found then
    if entry.release_plan is not null or entry.organization_id <> target_organization or entry.event_id is distinct from target_event
      or (entry.base is not null and not tvtt_private.control_room_can(target_organization,'edit'))
      or not ((entry.author_id = auth.uid() and entry.state = 'draft')
        or (entry.state = 'submitted' and tvtt_private.control_room_can(target_organization, 'edit'))
        or (entry.state = 'draft' and tvtt_private.is_platform_admin()))
    then raise exception 'This submission is unavailable for editing.' using errcode = '42501'; end if;
    if entry.revision = request_id and entry.changes = draft then return request_id; end if;
    if entry.revision is distinct from expected_revision then
      raise exception 'This submission changed. Reopen it before saving.' using errcode = '40001';
    end if;
    snapshot := entry.base;
  else
    if expected_revision is not null then raise exception 'Reopen the submission.' using errcode = '40001'; end if;
    if target_event is not null then
      if not tvtt_private.control_room_can(target_organization, 'edit') or not exists (
        select 1 from public.events e where e.id = target_event and e.organization_id = target_organization and e.status <> 'archived'
      ) then raise exception 'This event is unavailable for editing.' using errcode = '42501'; end if;
      snapshot := tvtt_private.client_event_snapshot(target_event);
      if md5(snapshot::text) is distinct from base_revision then
        raise exception 'This event changed. Reopen it before saving.' using errcode = '40001';
      end if;
      perform pg_advisory_xact_lock(hashtextextended(target_event::text, 0));
      if exists (select 1 from tvtt_private.control_room_event_submissions s
        where s.event_id = target_event and s.state in ('draft','submitted')) then
        raise exception 'An open proposal already exists for this event. Check the submissions queue.' using errcode = '23505';
      end if;
    end if;
  end if;

  for artwork in select value from jsonb_array_elements(coalesce(draft -> 'artwork', '[]')) loop
    if not exists (select 1 from jsonb_array_elements(coalesce(draft -> 'media','[]')) a where a ->> 'asset_id' = artwork ->> 'id')
      or jsonb_typeof(artwork) <> 'object' or exists (select 1 from jsonb_object_keys(artwork) k where k not in
        ('id','title','asset_type','file_name','mime_type','file_size_bytes','external_url','alt_text','credit_text'))
      or nullif(btrim(artwork ->> 'title'), '') is null or char_length(artwork ->> 'title') > 255
      or char_length(artwork ->> 'alt_text') > 1000 or char_length(artwork ->> 'credit_text') > 500
      or coalesce(artwork ->> 'asset_type', '') not in ('flyer','social_graphic','photo','logo','document','other')
    then raise exception 'Check the artwork details.' using errcode = '22023'; end if;

    extension := case artwork ->> 'mime_type' when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
      when 'image/webp' then 'webp' when 'image/gif' then 'gif' when 'application/pdf' then 'pdf' end;
    if artwork ->> 'external_url' is not null then
      if artwork ->> 'external_url' !~* '^https?://[^[:space:]]+$' or char_length(artwork ->> 'external_url') > 2048
        or artwork ? 'mime_type' then raise exception 'Enter an HTTP or HTTPS image URL.' using errcode = '22023'; end if;
    elsif extension is null or coalesce((artwork ->> 'file_size_bytes')::bigint, 0) not between 1 and 20971520 then
      raise exception 'Choose a supported file up to 20 MB.' using errcode = '22023';
    end if;

    select * into asset from public.assets a where a.id = (artwork ->> 'id')::uuid for update;
    if found then
      if not exists (select 1 from jsonb_array_elements(coalesce(entry.changes -> 'artwork','[]')) a where a ->> 'id' = artwork ->> 'id')
        or asset.organization_id is distinct from target_organization or asset.publication_status <> 'private'
        or asset.external_url is distinct from artwork ->> 'external_url'
        or asset.mime_type is distinct from artwork ->> 'mime_type'
        or asset.file_size_bytes is distinct from (artwork ->> 'file_size_bytes')::bigint
        or asset.file_name is distinct from artwork ->> 'file_name'
      then raise exception 'Add a new artwork item to replace an existing file or URL.' using errcode = '22023'; end if;
      update public.assets a set title = artwork ->> 'title', asset_type = artwork ->> 'asset_type',
        alt_text = artwork ->> 'alt_text', credit_text = artwork ->> 'credit_text' where a.id = asset.id;
    else
      insert into public.assets (id, organization_id, title, asset_type, file_name, mime_type, file_size_bytes,
        storage_bucket, storage_path, external_url, alt_text, credit_text, status, created_by)
      values ((artwork ->> 'id')::uuid, target_organization, artwork ->> 'title', artwork ->> 'asset_type',
        artwork ->> 'file_name', artwork ->> 'mime_type', (artwork ->> 'file_size_bytes')::bigint,
        case when extension is not null then 'private-media' end,
        case when extension is not null then format('control-room/submissions/%s/%s.%s', target_submission, (artwork ->> 'id')::uuid, extension) end,
        artwork ->> 'external_url', artwork ->> 'alt_text', artwork ->> 'credit_text',
        case when extension is not null then 'needed' else 'received' end,
        (select id from public.profiles where id = auth.uid()));
    end if;
  end loop;

  insert into tvtt_private.control_room_event_submissions as s (id, organization_id, event_id, author_id, revision, base, changes)
    values (target_submission, target_organization, target_event, auth.uid(), request_id, snapshot, draft)
  on conflict (id) do update set changes = excluded.changes, revision = excluded.revision, changed_at = clock_timestamp();
  return request_id;
end;
$$;

create function tvtt_private.control_room_submission_file(path text, writing boolean)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists(select 1 from public.assets a where a.storage_bucket = 'private-media' and a.storage_path = path
    and tvtt_private.control_room_can(a.organization_id, 'contribute') and (
      exists (
        select 1 from tvtt_private.control_room_event_submissions s
        where s.id::text = split_part(path, '/', 3) and s.organization_id = a.organization_id
          and s.changes -> 'artwork' @> jsonb_build_array(jsonb_build_object('id', a.id))
          and (s.state = 'draft' and (s.author_id = auth.uid() or tvtt_private.is_platform_admin())
            or s.state = 'submitted' and (not writing and s.author_id = auth.uid() or tvtt_private.control_room_can(s.organization_id, 'edit'))
            or not writing and s.state in ('applied','declined') and (s.author_id = auth.uid() or tvtt_private.control_room_can(s.organization_id, 'edit')))
      ) or not writing and exists (select 1 from public.event_assets ea join public.events e on e.id = ea.event_id
        where ea.asset_id = a.id and e.organization_id = a.organization_id)
    ) and (not writing or a.status = 'needed'));
$$;

create policy control_room_submission_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'private-media' and name like 'control-room/submissions/%'
    and tvtt_private.control_room_submission_file(name, true));
create policy control_room_submission_preview on storage.objects for select to authenticated
  using (bucket_id = 'private-media' and (name like 'control-room/submissions/%'
    and tvtt_private.control_room_submission_file(name, false)));

create function tvtt_private.control_room_owned_artwork(path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.assets a where a.storage_bucket = 'private-media' and a.storage_path = path
    and a.status in ('received','ready') and tvtt_private.control_room_can(a.organization_id,'contribute')
    and a.storage_path not like 'control-room/submissions/%');
$$;

create function tvtt_private.control_room_original_artwork(path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from tvtt_private.control_room_event_submissions s
    cross join lateral jsonb_array_elements(coalesce(s.release_plan -> 'files','[]')) f
    join public.assets a on a.id = (f ->> 'id')::uuid and a.organization_id = s.organization_id
    where s.state = 'applied'
      and tvtt_private.control_room_can(s.organization_id,'own')
      and f ->> 'private_path' = path
  );
$$;

create policy control_room_owned_artwork_preview on storage.objects for select to authenticated
  using (bucket_id = 'private-media' and (tvtt_private.control_room_owned_artwork(name)
    or tvtt_private.control_room_original_artwork(name)));

create function public.read_control_room_artwork_library(target_organization uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if not tvtt_private.control_room_can(target_organization,'own') then
    raise exception 'Owner access is required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(entry)) from (
    select a.id, a.title, a.asset_type, a.storage_bucket, a.storage_path, a.external_url, a.publication_status,
      original.path as original_path
    from public.assets a
    left join lateral (
      select f ->> 'private_path' as path
      from tvtt_private.control_room_event_submissions s
      cross join lateral jsonb_array_elements(coalesce(s.release_plan -> 'files','[]')) f
      where s.organization_id = target_organization and s.state = 'applied' and f ->> 'id' = a.id::text
      limit 1
    ) original on a.storage_bucket = 'public-media'
    where a.organization_id = target_organization and a.status in ('received','ready')
      and (a.storage_path is null or a.storage_path not like 'control-room/submissions/%'
        or exists(select 1 from public.event_assets ea where ea.asset_id = a.id))
    order by a.updated_at desc, a.id limit 100
  ) entry), '[]');
end;
$$;

create function public.finish_control_room_artwork(target_organization uuid, target_asset uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare asset public.assets%rowtype;
begin
  select * into asset from public.assets where id = target_asset and organization_id = target_organization for update;
  if not found or not tvtt_private.control_room_submission_file(asset.storage_path, false)
    or asset.status not in ('needed','received') then raise exception 'This upload is unavailable.' using errcode = '42501'; end if;
  if asset.status = 'received' then return; end if;
  if not tvtt_private.control_room_submission_file(asset.storage_path, true) then
    raise exception 'This upload is no longer editable.' using errcode = '42501';
  end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'private-media' and o.name = asset.storage_path
    and o.metadata ->> 'size' = asset.file_size_bytes::text and o.metadata ->> 'mimetype' = asset.mime_type)
  then raise exception 'The original artwork has not finished uploading.' using errcode = '22023'; end if;
  update public.assets set status = 'received' where id = target_asset;
end;
$$;

create function tvtt_private.validate_control_room_event(target_org uuid, target_event uuid, event_data jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  title text := nullif(btrim(event_data ->> 'name'), '');
  show_day date := (event_data ->> 'event_date')::date;
  venue uuid := (event_data ->> 'venue_id')::uuid;
  zone text := event_data ->> 'timezone';
begin
  if title is null or char_length(title) > 150 or show_day is null or not isfinite(show_day) then
    raise exception 'Add an event name and show date before submitting.' using errcode = '22023';
  end if;
  if zone is not null and not exists (select 1 from pg_timezone_names z where z.name = zone) then
    raise exception 'Choose a valid event timezone.' using errcode = '22023';
  end if;
  if (event_data ->> 'end_date')::date < show_day then
    raise exception 'The end date must be on or after the show date.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(show_day::text || ':' || lower(title), 2));
  if exists(select 1 from public.events e where e.id is distinct from target_event and e.status <> 'archived'
    and e.event_date = show_day and lower(btrim(e.name)) = lower(title)
    and (e.venue_id = venue or e.venue_id is null or venue is null))
  then raise exception 'A matching event already exists. Open it if your organization manages it or ask TVTT to review the match.' using errcode = '23505'; end if;
end;
$$;

create function tvtt_private.apply_control_room_submission(org uuid, event_id uuid, previous jsonb, draft jsonb, author uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  scalar jsonb := draft -> 'event';
  prior jsonb := previous -> 'event';
  row_data jsonb;
  group_info record;
  linked_id uuid;
  actor uuid := (select id from public.profiles where id = auth.uid());
  allowed boolean;
  merged jsonb := coalesce(prior, '{}'::jsonb) || scalar;
  directory_venue uuid := (merged ->> 'venue_id')::uuid;
begin
  if directory_venue is not null and (prior ->> 'venue_id') is distinct from merged ->> 'venue_id'
    and not exists (select 1 from public.venues v where v.id = directory_venue and
      (v.organization_id = org or v.directory_status = 'listed' or (v.organization_id is null and v.activity_status in ('active','unknown'))))
  then raise exception 'The selected venue is unavailable.' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_each_text(scalar) u(key,value)
    where u.key in ('info_url','facebook_event_url') and u.value !~* '^https?://[^[:space:]]+$')
  then raise exception 'Use HTTP or HTTPS event links.' using errcode = '22023'; end if;

  scalar := scalar || jsonb_build_object('id', event_id, 'updated_by', actor);
  if prior is null then
    scalar := scalar || jsonb_build_object('organization_id', org, 'publication_status', 'private',
      'slug', coalesce(nullif(trim(both '-' from regexp_replace(lower(scalar ->> 'name'), '[^a-z0-9]+', '-', 'g')), ''), 'event')
        || '-' || replace(event_id::text, '-', ''));
  end if;
  if merged ->> 'status' = 'active' and prior ->> 'confirmed_at' is null then
    scalar := scalar || jsonb_build_object('confirmed_at', statement_timestamp());
  end if;
  if prior ->> 'event_date' is not null and scalar ->> 'event_date' is not null and
    (prior ->> 'event_date') is distinct from (scalar ->> 'event_date') then
    scalar := scalar || jsonb_build_object('is_rescheduled', true, 'original_event_date',
      coalesce(prior ->> 'original_event_date', prior ->> 'event_date'));
  end if;
  perform tvtt_private.write_event_workspace_row('events', event_id, scalar);
  if prior is null then
    update public.events e set created_by = author where e.id = apply_control_room_submission.event_id;
  end if;

  for group_info in select * from (values
    ('lineup','event_artists','artist_id','artists','r.organization_id = $2 or r.directory_status = ''listed'' or (r.organization_id is null and r.activity_status in (''active'',''unknown''))'),
    ('promoters','event_promoters','promoter_id','promoters','r.organization_id = $2 or r.organization_id is null or r.directory_status = ''listed'''),
    ('tours','event_tours','tour_id','tours','r.organization_id = $2 or (r.publication_status = ''approved'' and r.status = ''active'')'),
    ('genres','event_genres','genre_id','genres','true'),
    ('media','event_assets','asset_id','assets','r.organization_id = $2 and r.status in (''received'',''ready'') and (r.storage_path is null or r.storage_path not like ''control-room/submissions/%'' or exists (select 1 from public.event_assets ea where ea.asset_id = r.id) or ($3 -> ''artwork'') @> jsonb_build_array(jsonb_build_object(''id'',r.id)))'),
    ('tickets','ticket_links','id',null,null)
  ) groups(section, table_name, key, registry, predicate) loop
    if group_info.registry is not null then
      for linked_id in select value::uuid from jsonb_array_elements_text(coalesce(draft -> 'detach' -> group_info.section,'[]')) loop
        execute format('delete from public.%I where event_id = $1 and %I = $2', group_info.table_name, group_info.key)
          using event_id, linked_id;
      end loop;
    end if;
    if group_info.section in ('tickets','tours') and exists (
      select 1 from jsonb_array_elements(coalesce(draft -> group_info.section,'[]')) a where a ->> 'is_primary' = 'true'
    ) then
      execute format('update public.%I set is_primary = false where event_id = $1 and is_primary', group_info.table_name)
        using event_id;
    end if;
    for row_data in select value from jsonb_array_elements(coalesce(draft -> group_info.section, '[]')) loop
      linked_id := (row_data ->> group_info.key)::uuid;
      if not exists (select 1 from jsonb_array_elements(coalesce(previous -> group_info.section,'[]')) a
        where a ->> group_info.key = linked_id::text) then
        if group_info.registry is not null then
          execute format('select exists(select 1 from public.%I r where r.id = $1 and (%s))', group_info.registry, group_info.predicate)
            into allowed using linked_id, org, draft;
          if not allowed then raise exception 'A selected directory or artwork item is unavailable.' using errcode = '22023'; end if;
        end if;
      end if;
      if group_info.section = 'tickets' and row_data ? 'url' and coalesce(row_data ->> 'url', '') !~* '^https?://[^[:space:]]+$' then
        raise exception 'Enter a valid ticket link.' using errcode = '22023';
      end if;
      if group_info.section = 'media' and row_data ->> 'is_primary' = 'true' then
        update public.event_assets a set is_primary = false where a.event_id = apply_control_room_submission.event_id
          and a.is_primary and a.usage_role = coalesce(row_data ->> 'usage_role', 'general');
      end if;
      perform tvtt_private.write_event_workspace_row(group_info.table_name, event_id, row_data);
    end loop;
  end loop;
  if nullif(btrim(draft ->> 'submission_note'), '') is not null then
    insert into public.internal_notes (organization_id, event_id, title, body, visibility, created_by, updated_by)
    values (org, event_id, 'Client submission', draft ->> 'submission_note', 'organization', author, actor);
  end if;
end;
$$;
create function tvtt_private.control_room_release_path(asset public.assets)
returns text language sql immutable set search_path = ''
as $$
  select 'control-room/approved-artwork/' || asset.id || case asset.mime_type
    when 'image/jpeg' then '.webp' when 'image/png' then '.webp' when 'image/webp' then '.webp'
    when 'image/gif' then '.gif' when 'application/pdf' then '.pdf' end;
$$;

create function tvtt_private.control_room_approved_file(path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from tvtt_private.control_room_event_submissions s
    cross join lateral jsonb_array_elements(coalesce(s.release_plan -> 'files','[]')) f
    where s.state = 'submitted' and f ->> 'public_path' = path
      and tvtt_private.control_room_can(s.organization_id, 'own')
  );
$$;
create policy control_room_approved_artwork on storage.objects for insert to authenticated
  with check (bucket_id = 'public-media' and name like 'control-room/approved-artwork/%'
    and tvtt_private.control_room_approved_file(name));

create function public.review_control_room_submission(target_organization uuid, target_submission uuid,
  expected_revision uuid, action text, target_website uuid default null,
  website_publish_at timestamptz default null, message text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
<<review_context>>
declare
  entry tvtt_private.control_room_event_submissions%rowtype;
  scope uuid := target_organization;
  can_approve boolean := tvtt_private.control_room_can(scope, 'own');
  can_edit boolean := tvtt_private.control_room_can(scope, 'edit');
  event_id uuid;
  current_snapshot jsonb;
  merged jsonb;
  approved_website uuid;
  publish_on timestamptz;
  releasing boolean;
  files jsonb;
  artwork_ids uuid[];
  actor uuid := (select id from public.profiles where id = auth.uid());
begin
  if not tvtt_private.control_room_can(scope, 'contribute') then
    raise exception 'Organization access is required.' using errcode = '42501';
  end if;
  select * into entry from tvtt_private.control_room_event_submissions s
    where s.id = target_submission and s.organization_id = scope for update;
  if not found then raise exception 'This submission is unavailable.' using errcode = '42501'; end if;
  if entry.revision is distinct from expected_revision then
    raise exception 'This submission changed. Refresh the queue and try again.' using errcode = '40001';
  end if;
  if entry.state = 'applied' and ((action = 'apply' and can_edit)
    or (action in ('prepare','approve') and can_approve)) then
    if action = 'prepare' then
      return jsonb_build_object('files','[]'::jsonb, 'website',entry.release_plan -> 'website',
        'publish_at',entry.release_plan -> 'publish_at');
    end if;
    return jsonb_build_object('state','applied','event_id',entry.event_id);
  end if;

  if action = 'decline' then
    if (entry.release_plan is not null and not tvtt_private.is_platform_admin()) or not
      ((entry.state = 'draft' and (entry.author_id = auth.uid() or tvtt_private.is_platform_admin()))
        or (entry.state = 'submitted' and can_edit)) then
      raise exception 'This submission cannot be closed by your account.' using errcode = '42501';
    end if;
    update tvtt_private.control_room_event_submissions set state = 'declined', reviewed_by = auth.uid(),
      reviewed_at = now(), review_note = left(nullif(btrim(message), ''), 2000), changed_at = clock_timestamp()
      where id = entry.id;
    return jsonb_build_object('state','declined');
  end if;

  merged := coalesce(entry.base -> 'event', '{}'::jsonb) || (entry.changes -> 'event');
  if action = 'submit' then
    if entry.state = 'submitted' and entry.author_id = auth.uid() then return jsonb_build_object('state','submitted'); end if;
    if entry.state <> 'draft' or (entry.author_id <> auth.uid() and not tvtt_private.is_platform_admin())
      or (entry.base is not null and not can_edit) then
      raise exception 'Only the draft author can submit it.' using errcode = '42501';
    end if;
  elsif not (entry.state = 'submitted' and (
      (action = 'apply' and can_edit) or (action in ('prepare', 'approve') and can_approve))) then
    raise exception 'This action requires a submitted event and the appropriate role.' using errcode = '42501';
  end if;
  if coalesce(entry.changes -> 'time_parts','{}') <> '{}'::jsonb then
    raise exception 'Complete or clear the partial dates and times before submitting.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(entry.changes -> 'tickets','[]')) t
    where (t ? 'url' or not exists (select 1 from jsonb_array_elements(coalesce(entry.base -> 'tickets','[]')) b where b ->> 'id' = t ->> 'id'))
      and coalesce(t ->> 'url','') !~* '^https?://[^[:space:]]+$')
  then raise exception 'Add a valid URL to each new ticket link, or remove the unfinished link.' using errcode = '22023'; end if;
  perform tvtt_private.validate_control_room_event(scope, entry.event_id, merged);
  if exists (
    select 1 from jsonb_array_elements(coalesce(entry.changes -> 'artwork','[]')) f
    join public.assets a on a.id = (f ->> 'id')::uuid where a.status = 'needed'
  ) then raise exception 'Finish uploading the attached artwork before continuing.' using errcode = '22023'; end if;
  if action = 'submit' then
    if nullif(btrim(entry.changes ->> 'directory_request'), '') is not null then
      insert into public.tasks (organization_id, event_id, title, description, task_type, created_by, updated_by)
      values (scope, entry.event_id, 'Directory request for ' || (merged ->> 'name'),
        entry.changes ->> 'directory_request', 'research', actor, actor);
    end if;
    update tvtt_private.control_room_event_submissions set state = 'submitted', changed_at = clock_timestamp() where id = entry.id;
    return jsonb_build_object('state','submitted');
  end if;

  event_id := coalesce(entry.event_id, entry.id);
  perform pg_advisory_xact_lock(hashtextextended(event_id::text, 0));
  perform 1 from public.events e where e.id = event_id for update;
  if (entry.base is null and found) or (entry.base is not null and not exists (
    select 1 from public.events e where e.id = event_id and e.organization_id = scope and e.status <> 'archived'
  )) then raise exception 'This event is no longer available in this organization.' using errcode = '40001'; end if;
  current_snapshot := tvtt_private.client_event_snapshot(event_id);
  if current_snapshot is distinct from entry.base
  then raise exception 'The event changed. Close this proposal and reopen the current event to make a fresh proposal. Contact TVTT if an artwork release is in progress.' using errcode = '40001'; end if;
  if not tvtt_private.is_platform_admin() and coalesce((merged ->> 'end_date')::date, (merged ->> 'event_date')::date)
        < tvtt_private.control_room_event_day(merged ->> 'timezone')
  then raise exception 'Past shows are managed by TVTT.' using errcode = '42501'; end if;

  if not tvtt_private.is_platform_admin() and tvtt_private.control_room_shared_destination(scope, event_id) then
    raise exception 'This event also feeds another organization’s website. TVTT must review the update.' using errcode = '42501';
  end if;
  if action = 'apply' and (entry.release_plan is not null or target_website is not null
    or merged ->> 'publication_status' in ('approved','unpublished')
    or exists (select 1 from public.event_publications p where p.event_id = review_context.event_id and p.status = 'approved'))
  then raise exception 'This event requires Owner approval before it can change.' using errcode = '42501'; end if;
  if target_website is not null and (merged ->> 'status' is distinct from 'active'
    or merged ->> 'publication_status' = 'unpublished') then
    raise exception 'Confirm the booking before publishing. TVTT reviews withdrawn events.' using errcode = '22023';
  end if;
  if target_website is not null and not exists (
    select 1 from public.websites w where w.id = target_website and w.organization_id = scope and w.status = 'active'
  ) then raise exception 'Choose an active website for this organization.' using errcode = '42501'; end if;
  if target_website is not null and exists (
    select 1 from public.event_publications p where p.event_id = review_context.event_id and p.website_id = target_website
      and (p.status = 'rejected' or p.unpublish_at <= greatest(now(), website_publish_at))
  ) then raise exception 'TVTT must review that website’s rejected or expired publication.' using errcode = '22023'; end if;

  releasing := action in ('prepare','approve') and (target_website is not null or coalesce(merged ->> 'publication_status' = 'approved', false));
  if releasing then
    artwork_ids := array(
      select distinct (r ->> 'asset_id')::uuid from jsonb_array_elements(
        coalesce(entry.base -> 'media','[]') || coalesce(entry.changes -> 'media','[]')) r
      where not (coalesce(entry.changes #> '{detach,media}','[]') ? (r ->> 'asset_id'))
        or exists(select 1 from jsonb_array_elements(coalesce(entry.changes -> 'media','[]')) a where a ->> 'asset_id' = r ->> 'asset_id')
    );
    if not tvtt_private.is_platform_admin() and exists (
      select 1 from public.assets a join public.event_assets ea on ea.asset_id = a.id
      where a.id = any(artwork_ids) and a.publication_status = 'private'
        and tvtt_private.control_room_shared_destination(scope, ea.event_id)
    ) then raise exception 'TVTT must approve artwork also used by another organization’s website.' using errcode = '42501'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'private_path', a.storage_path,
      'public_path', tvtt_private.control_room_release_path(a), 'mime_type', a.mime_type) order by a.id), '[]')
      into files from public.assets a where a.id = any(artwork_ids) and a.organization_id = scope
        and a.storage_bucket = 'private-media'
        and a.mime_type in ('image/jpeg','image/png','image/webp','image/gif','application/pdf')
        and a.status in ('received','ready') and a.publication_status = 'private';
  else
    files := '[]'::jsonb;
  end if;
  if action = 'prepare' then
    if entry.release_plan is not null then
      return entry.release_plan;
    end if;
    if jsonb_array_length(files) > 0 then
      update tvtt_private.control_room_event_submissions set reviewed_by = auth.uid(), reviewed_at = now(),
        release_plan = jsonb_build_object(
        'files', files, 'website', target_website, 'publish_at', website_publish_at)
        where id = entry.id;
    end if;
    return jsonb_build_object('files', files, 'website', target_website, 'publish_at', website_publish_at);
  end if;

  if entry.release_plan is not null then
    if action <> 'approve' or (entry.release_plan ->> 'website')::uuid is distinct from target_website
      or (entry.release_plan ->> 'publish_at')::timestamptz is distinct from website_publish_at
      or not ((entry.release_plan -> 'files') @> files)
      or exists (select 1 from jsonb_array_elements(entry.release_plan -> 'files') f where not exists (
        select 1 from public.assets a where a.id = (f ->> 'id')::uuid and a.organization_id = scope
          and ((a.storage_bucket = 'private-media' and a.storage_path = f ->> 'private_path' and a.publication_status = 'private')
            or (a.storage_bucket = 'public-media' and a.storage_path = f ->> 'public_path' and a.publication_status = 'published'))
      ))
    then raise exception 'Resume the selected artwork release before approving.' using errcode = '40001'; end if;
    files := entry.release_plan -> 'files';
  end if;
  if jsonb_array_length(files) > 0 and (entry.release_plan is null or exists (
    select 1 from jsonb_array_elements(files) f where not exists (
      select 1 from storage.objects o where o.bucket_id = 'public-media' and o.name = f ->> 'public_path'
        and o.metadata ->> 'mimetype' = case when f ->> 'public_path' like '%.webp' then 'image/webp' else f ->> 'mime_type' end
    ))) then raise exception 'Finish preparing the approved website artwork first.' using errcode = '22023'; end if;

  -- A scheduled event may already have appeared through the view. Preserve that
  -- fact before a cancellation so destinations that show cancellations can display it.
  if entry.base #>> '{event,status}' = 'active' and merged ->> 'status' = 'cancelled' then
    update public.event_publications p set first_published_at = greatest(p.publish_at,
      (entry.base #>> '{event,announcement_at}')::timestamptz, p.approved_at)
    where p.event_id = review_context.event_id and p.first_published_at is null
      and exists(select 1 from public.published_events feed where feed.publication_id = p.id);
  end if;
  perform tvtt_private.apply_control_room_submission(scope, event_id, entry.base, entry.changes,
    (select id from public.profiles where id = entry.author_id));
  if releasing then
    update public.assets a set storage_bucket = 'public-media', storage_path = f ->> 'public_path',
      mime_type = o.metadata ->> 'mimetype', file_size_bytes = (o.metadata ->> 'size')::bigint,
      file_name = case when f ->> 'public_path' like '%.webp' and a.file_name is not null
        then regexp_replace(a.file_name, '\.[^.]+$', '') || '.webp' else a.file_name end,
      status = 'ready', publication_status = 'published', published_at = now(), updated_by = actor
    from jsonb_array_elements(files) f
    join storage.objects o on o.bucket_id = 'public-media' and o.name = f ->> 'public_path'
    where a.id = (f ->> 'id')::uuid and a.organization_id = scope
      and a.storage_bucket = 'private-media' and a.storage_path = f ->> 'private_path' and a.publication_status = 'private';
    update public.assets a set status = 'ready', publication_status = 'published', published_at = now(), updated_by = actor
    where a.id = any(artwork_ids) and a.organization_id = scope and a.external_url is not null
      and a.storage_bucket is null and a.status = 'received' and a.publication_status = 'private';
  end if;
  if target_website is not null then
    approved_website := target_website;
    publish_on := coalesce(website_publish_at, statement_timestamp());
    update public.events e set publication_status = 'approved', updated_by = actor where e.id = review_context.event_id;
    insert into public.event_publications as p (event_id, website_id, status, source, publish_at, approved_at, approved_by,
      first_published_at, last_published_at, created_by, updated_by)
    values (event_id, approved_website, 'approved', 'client_submission', publish_on, now(), actor,
      case when greatest(publish_on, (merged ->> 'announcement_at')::timestamptz) <= now() then now() end,
      case when greatest(publish_on, (merged ->> 'announcement_at')::timestamptz) <= now() then now() end, actor, actor)
    on conflict on constraint event_publications_event_id_website_id_key do update
      set status = 'approved', publish_at = case when p.status = 'approved' and website_publish_at is null then p.publish_at else excluded.publish_at end,
      approved_at = now(), approved_by = actor, first_published_at = coalesce(p.first_published_at, excluded.first_published_at),
      last_published_at = coalesce(excluded.last_published_at, p.last_published_at), updated_by = actor;
  end if;
  update public.tasks t set status = 'completed', completed_at = now(), updated_by = actor
  where t.event_id = review_context.event_id and t.organization_id = scope
    and t.task_type = 'publication_review' and t.title like 'Review event draft:%' and t.status not in ('cancelled','completed');
  update tvtt_private.control_room_event_submissions set state = 'applied',
    event_id = review_context.event_id, reviewed_by = auth.uid(), reviewed_at = now(),
    changed_at = clock_timestamp() where id = entry.id;
  return jsonb_build_object('state','applied', 'event_id', event_id);
end;
$$;

-- Owners can manage existing organization members. Initial auth account provisioning and
-- granting owner/legacy organization-admin access remain platform administrator operations.
create function public.read_control_room_members(target_organization uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if not tvtt_private.control_room_can(target_organization, 'own') then
    raise exception 'Owner access is required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', p.display_name,
    'role', m.role, 'status', m.status, 'updated_at', m.updated_at, 'self', m.user_id = auth.uid()) order by p.display_name,m.user_id)
    from public.organization_memberships m join public.profiles p on p.id = m.user_id
    where m.organization_id = target_organization), '[]');
end;
$$;

create function public.update_control_room_member(target_organization uuid, target_user uuid, member_role text,
  member_status text, expected_updated_at timestamptz)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  prior public.organization_memberships%rowtype;
  actual public.organization_memberships%rowtype;
begin
  if not tvtt_private.control_room_can(target_organization, 'own') or target_user = auth.uid()
    or member_role is null or member_role not in ('editor','contributor','viewer')
    or member_status is null or member_status not in ('active','inactive')
  then raise exception 'Choose a valid member, role and status.' using errcode = '42501'; end if;
  select * into prior from public.organization_memberships m where m.organization_id = target_organization and m.user_id = target_user for update;
  if prior.id is not null and prior.role not in ('editor','contributor','viewer') then
    raise exception 'TVTT manages this membership.' using errcode = '42501';
  end if;
  if prior.updated_at is distinct from expected_updated_at then
    raise exception 'The membership changed. Refresh before saving.' using errcode = '40001';
  end if;
  if member_status = 'active' and not exists (select 1 from auth.users u where u.id = target_user and not u.is_anonymous
    and u.email_confirmed_at is not null and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now()))
  then raise exception 'This account is no longer eligible.' using errcode = '22023'; end if;
  if prior.id is null then
    if member_status <> 'active' then raise exception 'New members must start with active access.' using errcode = '22023'; end if;
    insert into public.profiles (id) values (target_user) on conflict (id) do nothing;
    insert into public.organization_memberships (organization_id,user_id,role,status)
      values (target_organization,target_user,member_role,member_status)
      on conflict (organization_id,user_id) do nothing returning * into actual;
    if not found then raise exception 'The membership changed. Refresh before saving.' using errcode = '40001'; end if;
  else
    if (prior.role, prior.status) is not distinct from (member_role, member_status) then return; end if;
    update public.organization_memberships m set role = member_role, status = member_status
      where m.id = prior.id returning * into actual;
  end if;
  insert into public.audit_log (organization_id, table_name, record_id, action, old_values, new_values, record_key, performed_by)
    values (target_organization, 'organization_memberships', actual.id, case when prior.id is null then 'INSERT' else 'UPDATE' end,
      case when prior.id is not null then to_jsonb(prior) end, to_jsonb(actual),
      jsonb_build_object('id', actual.id), auth.uid());
end;
$$;

create or replace function public.event_workspace_snapshot(target_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $function$
declare snapshot jsonb;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  snapshot := tvtt_private.client_event_snapshot(target_event_id);
  if snapshot is null then return null; end if;
  snapshot := snapshot || jsonb_build_object(
    'notes', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from public.internal_notes r where r.event_id = target_event_id), '[]'),
    'research', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from public.verification_records r where r.event_id = target_event_id), '[]')
  );
  return snapshot || jsonb_build_object('revision', md5(snapshot::text));
end;
$function$;
create or replace function tvtt_private.protect_control_room_event_history()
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
  if has_ended or old.status = 'archived' then
    raise exception 'Only scheduled shows that have not ended can be edited. Past shows can be archived.' using errcode = '42501';
  end if;
  if new.event_date is distinct from old.event_date and new.event_date < tvtt_private.control_room_event_day(new.timezone) then
    raise exception 'Choose today or a future date.' using errcode = '22023';
  end if;
  return new;
end;
$$;

create or replace function public.archive_control_room_client_event(target_organization uuid, target_event uuid, expected_updated_at timestamptz)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  archived_id uuid;
begin
  if not tvtt_private.control_room_can(target_organization, 'own') or
    (not tvtt_private.is_platform_admin() and tvtt_private.control_room_shared_destination(target_organization, target_event)) then
    raise exception 'This show requires approval from its organization Owner or TVTT.' using errcode = '42501';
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


-- Retire the direct-write APIs so previously loaded clients cannot bypass review.
revoke execute on function public.submit_control_room_event_draft(uuid,uuid,text,date,text),
  public.edit_control_room_client_draft(uuid,uuid,timestamptz,text,date,text),
  public.confirm_control_room_client_show(uuid,uuid,timestamptz),
  public.publish_control_room_client_show(uuid,uuid,uuid,timestamptz) from public, anon, authenticated, service_role;

revoke all on function tvtt_private.client_event_snapshot(uuid), tvtt_private.control_room_can(uuid,text),
  tvtt_private.control_room_shared_destination(uuid,uuid), tvtt_private.validate_control_room_event(uuid,uuid,jsonb),
  tvtt_private.apply_control_room_submission(uuid,uuid,jsonb,jsonb,uuid), tvtt_private.control_room_release_path(public.assets)
  from public, anon, authenticated, service_role;
revoke all on function tvtt_private.control_room_submission_file(text,boolean), tvtt_private.control_room_approved_file(text)
  from public, anon, authenticated, service_role;
revoke all on function tvtt_private.control_room_owned_artwork(text), tvtt_private.control_room_original_artwork(text)
  from public, anon, authenticated, service_role;
grant execute on function tvtt_private.control_room_submission_file(text,boolean), tvtt_private.control_room_approved_file(text),
  tvtt_private.control_room_owned_artwork(text), tvtt_private.control_room_original_artwork(text)
  to authenticated;

revoke all on function public.read_control_room_submissions(uuid,integer), public.read_control_room_submission(uuid,uuid,uuid),
  public.match_control_room_events(uuid,text,date,uuid), public.save_control_room_submission(uuid,uuid,uuid,uuid,text,uuid,jsonb),
  public.finish_control_room_artwork(uuid,uuid), public.review_control_room_submission(uuid,uuid,uuid,text,uuid,timestamptz,text),
  public.read_control_room_members(uuid), public.update_control_room_member(uuid,uuid,text,text,timestamptz),
  public.read_control_room_artwork_library(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_control_room_submissions(uuid,integer), public.read_control_room_submission(uuid,uuid,uuid),
  public.match_control_room_events(uuid,text,date,uuid), public.save_control_room_submission(uuid,uuid,uuid,uuid,text,uuid,jsonb),
  public.finish_control_room_artwork(uuid,uuid), public.review_control_room_submission(uuid,uuid,uuid,text,uuid,timestamptz,text),
  public.read_control_room_members(uuid), public.update_control_room_member(uuid,uuid,text,text,timestamptz),
  public.read_control_room_artwork_library(uuid)
  to authenticated;

-- Existing website clients keep their storage fields. Clients can also render approved external images.
create or replace view public.published_event_assets as
 SELECT pe.publication_id,
    pe.website_id,
    pe.website_slug,
    pe.event_id,
    pe.event_slug,
    a.id AS asset_id,
    a.title,
    a.asset_type,
    a.file_name,
    a.mime_type,
    a.file_size_bytes,
    a.width_px,
    a.height_px,
    a.storage_bucket,
    a.storage_path,
    a.alt_text,
    a.credit_text,
    ea.usage_role,
    ea.is_primary,
    ea.display_order,
    COALESCE((ep.primary_asset_id = a.id), false) AS is_website_override,
    a.include_in_street_team_downloads,
    a.download_title,
    a.download_type,
    GREATEST(a.updated_at, pe.updated_at) AS updated_at,
    a.external_url
   FROM (((public.published_events pe
     JOIN public.event_assets ea ON ((ea.event_id = pe.event_id)))
     JOIN public.assets a ON ((a.id = ea.asset_id)))
     JOIN public.event_publications ep ON ((ep.id = pe.publication_id)))
  WHERE ((a.status = 'ready'::text) AND (a.publication_status = 'published'::text) AND ((a.announcement_at IS NULL) OR (a.announcement_at <= now())) AND ((a.storage_bucket = 'public-media'::text AND a.storage_path IS NOT NULL)
      OR (a.storage_bucket IS NULL AND a.external_url ~* '^https?://[^[:space:]]+$')));

notify pgrst, 'reload schema';
commit;
