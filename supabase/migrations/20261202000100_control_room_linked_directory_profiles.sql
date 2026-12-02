begin;

create function public.read_control_room_event_links(target_organization uuid, target_event uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  e public.events%rowtype;
begin
  select * into e from public.events r where r.id = target_event and r.organization_id = target_organization;
  if not found or not (tvtt_private.control_room_can(target_organization, 'edit')
    or (tvtt_private.is_organization_member(target_organization) and e.publication_status = 'approved')
    or (tvtt_private.control_room_can(target_organization, 'contribute') and e.created_by = auth.uid()
      and e.publication_status = 'private')) then
    raise exception 'You do not have access to this event.' using errcode = '42501';
  end if;
  return jsonb_build_object('name', e.name, 'date', e.event_date, 'status', e.status, 'timezone', e.timezone,
    'venue', (select jsonb_build_object('id', v.id, 'name', v.name) from public.venues v where v.id = e.venue_id),
    'artists', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'role', r.role)
      order by r.billing_order nulls last, r.artist_id) from public.event_artists r
      join public.artists a on a.id = r.artist_id where r.event_id = target_event
      and (tvtt_private.control_room_can(target_organization,'edit')
        or (r.appearance_status = 'confirmed' and coalesce(r.announcement_at <= now(), true)))), '[]'),
    'promoters', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'role', r.role)
      order by r.display_order nulls last, p.id) from public.event_promoters r
      join public.promoters p on p.id = r.promoter_id where r.event_id = target_event), '[]'));
end;
$$;

create function tvtt_private.control_room_profile_fields(registry text)
returns text[] language sql immutable set search_path = ''
as $$
  select array['name','city','region','country','short_description','website_url','instagram_url','facebook_url',
    'tiktok_url','logo_url','profile_image_url'] || case registry
    when 'artists' then array['biography','youtube_url','spotify_url','apple_music_url','bandcamp_url','soundcloud_url','link_hub_url']
    when 'venues' then array['description','timezone','address_line_1','address_line_2','postal_code','default_age_policy',
      'ticketing_url','public_phone','public_email','accessibility_notes','parking_notes']
    when 'promoters' then array['description','public_phone','public_email']
    else array[]::text[] end;
$$;

create function public.read_control_room_directory_profile(registry text, target_record uuid,
  context_organization uuid default null, context_event uuid default null)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  record_data jsonb;
  field_data jsonb;
  owner_org uuid;
  referenced boolean := false;
  has_scope boolean;
  links jsonb;
begin
  if auth.uid() is null or registry is null or registry not in ('artists','venues','promoters') then
    raise exception 'This directory profile is unavailable.' using errcode = '42501';
  end if;
  execute format('select to_jsonb(r) from public.%I r where r.id = $1', registry) into record_data using target_record;
  owner_org := (record_data ->> 'organization_id')::uuid;
  has_scope := tvtt_private.is_organization_member(context_organization);
  if has_scope and context_event is not null then
    links := public.read_control_room_event_links(context_organization, context_event);
    referenced := case registry when 'venues' then (links #>> '{venue,id}')::uuid = target_record
      else (links -> registry) @> jsonb_build_array(jsonb_build_object('id',target_record)) end;
  end if;
  if record_data is null or not (
    tvtt_private.is_platform_admin() or tvtt_private.is_organization_member(owner_org)
    or (has_scope and (coalesce(referenced,false) or record_data ->> 'directory_status' = 'listed'
      or (owner_org is null and (registry = 'promoters' or record_data ->> 'activity_status' in ('active','unknown')))))
  ) then raise exception 'This directory profile is unavailable.' using errcode = '42501'; end if;
  select jsonb_object_agg(k,v) into field_data from jsonb_each(record_data) as f(k,v)
    where f.k = any(tvtt_private.control_room_profile_fields(registry));
  return jsonb_build_object('fields', field_data, 'can_edit', tvtt_private.control_room_can(owner_org, 'own'),
    'revision', record_data ->> 'updated_at');
end;
$$;

create function public.save_control_room_directory_profile(registry text, target_record uuid,
  expected_revision timestamptz, changes jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  record_data jsonb;
  assignments text;
  owner_org uuid;
begin
  if registry is null or registry not in ('artists','venues','promoters')
    or jsonb_typeof(changes) is distinct from 'object' or octet_length(changes::text) > 16000
    or exists(select 1 from jsonb_each(changes) f(k,v)
      where f.k <> all(tvtt_private.control_room_profile_fields(registry)) or jsonb_typeof(f.v) not in ('string','null'))
  then raise exception 'Check the directory profile fields.' using errcode = '22023'; end if;
  execute format('select to_jsonb(r) from public.%I r where r.id = $1 for update', registry)
    into record_data using target_record;
  owner_org := (record_data ->> 'organization_id')::uuid;
  if record_data is null or not tvtt_private.control_room_can(owner_org, 'own') then
    raise exception 'Only the organization that owns this directory entry or a TVTT administrator can edit it.' using errcode = '42501';
  end if;
  if (record_data ->> 'updated_at')::timestamptz is distinct from expected_revision then
    raise exception 'The profile changed. Reopen it before saving.' using errcode = '40001';
  end if;
  if (changes ? 'name' and nullif(btrim(changes ->> 'name'), '') is null)
    or exists(select 1 from jsonb_each_text(changes) f(k,v)
      where (right(f.k,4) = '_url' and f.v !~* '^https?://[^[:space:]]+$')
        or (f.k = 'timezone' and f.v is not null and not exists(select 1 from pg_timezone_names t where t.name = f.v))
        or (f.k = 'name' and char_length(f.v) > 150))
  then raise exception 'Check the name, links, and timezone.' using errcode = '22023'; end if;
  select string_agg(format('%I = submitted.%I', k, k), ', ' order by k) into assignments from jsonb_object_keys(changes) k;
  if assignments is not null then
    execute format('update public.%I r set %s, updated_by = $3, updated_at = clock_timestamp()
      from jsonb_populate_record(null::public.%I, $1) submitted where r.id = $2', registry, assignments, registry)
      using changes, target_record, (select id from public.profiles where id = auth.uid());
  end if;
end;
$$;

revoke all on function tvtt_private.control_room_profile_fields(text) from public,anon,authenticated,service_role;
revoke all on function public.read_control_room_event_links(uuid,uuid),
  public.read_control_room_directory_profile(text,uuid,uuid,uuid),
  public.save_control_room_directory_profile(text,uuid,timestamptz,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.read_control_room_event_links(uuid,uuid),
  public.read_control_room_directory_profile(text,uuid,uuid,uuid),
  public.save_control_room_directory_profile(text,uuid,timestamptz,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
