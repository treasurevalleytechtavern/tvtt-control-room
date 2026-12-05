begin;

create function tvtt_private.artist_directory_eligible(status text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(status in ('active', 'inactive', 'hiatus', 'disbanded'), false)
$$;
revoke all on function tvtt_private.artist_directory_eligible(text) from public, anon, authenticated;

-- Keep the confirmed URL when an artist moves between eligible activity statuses.
-- Unknown status clears confirmation. Previously cleared pages still require confirmation.
create or replace function tvtt_private.artist_directory_clear_on_deactivation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not tvtt_private.artist_directory_eligible(new.activity_status) then
    update tvtt_private.artist_directory_pages set published_at = null where artist_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger artist_directory_clear_on_deactivation on public.artists;
create trigger artist_directory_clear_on_deactivation
after update of activity_status on public.artists for each row
when (old.activity_status is distinct from new.activity_status)
execute function tvtt_private.artist_directory_clear_on_deactivation();

create or replace function public.read_tvtt_artist_directory(target_artist uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  with profiles as (
    select p.*, p.profile || jsonb_build_object(
      'classification', p.classification, 'part_of_the_tavern', p.part_of_the_tavern, 'published_at', p.published_at, 'activity_status', p.activity_status
    ) as payload
    from tvtt_private.artist_directory_profiles p
    where tvtt_private.artist_directory_eligible(p.activity_status) and p.included and p.published_at is not null
      and (target_artist is null or p.id = target_artist)
  ), ranked_profiles as (
    select p.*, dense_rank() over (
      partition by p.activity_status = 'active'
      order by case when p.part_of_the_tavern and p.classification = 'local' then 1
                    when p.part_of_the_tavern then 2 when p.classification = 'local' then 3
                    when p.classification = 'touring' then 4 else 5 end,
        case when p.part_of_the_tavern then p.artist_client_since end nulls last
    ) as recommended_rank
    from profiles p
  )
  select case when target_artist is null then (
    select coalesce(jsonb_agg(
      (p.payload - array['biography', 'short_description', 'spotify_track_url']) ||
      jsonb_build_object('recommended_rank', p.recommended_rank, 'next_show', (
        select jsonb_strip_nulls(jsonb_build_object(
          'name', s.item->'name', 'event_date', s.item->'event_date',
          'sort_at', s.item->'sort_at', 'venue_name', s.item->'venue_name',
          'status', s.item->'status', 'admission_type', s.item->'admission_type',
          'ticket_status', s.item->'ticket_status', 'ticket_url', s.item->'ticket_url'
        ))
        from tvtt_private.artist_directory_shows s where s.artist_id = p.id and s.upcoming and p.activity_status = 'active'
        order by s.sort_at, s.event_id limit 1
      ))
      order by (p.activity_status = 'active') desc, p.recommended_rank, lower(p.name), p.slug
    ), '[]'::jsonb) from ranked_profiles p
  ) else (
    select p.payload || jsonb_build_object(
      'upcoming', coalesce(jsonb_agg(s.item order by s.sort_at, s.event_id) filter (where s.upcoming and p.activity_status = 'active'), '[]'::jsonb),
      'past', coalesce(jsonb_agg(s.item order by s.sort_at desc, s.event_id) filter (where not s.upcoming), '[]'::jsonb)
    )
    from profiles p left join tvtt_private.artist_directory_shows s on s.artist_id = p.id
    group by p.payload, p.activity_status
  ) end
$$;

create or replace function public.manage_tvtt_artist_directory(
  target_artist uuid, operation text default 'read', page_slug text default null,
  client_approved boolean default null, relationship_since date default null
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  artist public.artists%rowtype;
  client public.organizations%rowtype;
  settings tvtt_private.artist_directory_pages%rowtype;
  profile record;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Platform administrator access required' using errcode = '42501';
  end if;
  if operation = 'read' then
    select * into strict artist from public.artists where id = target_artist;
  else
    select * into strict artist from public.artists where id = target_artist for update;
  end if;

  if operation = 'include' then
    if not tvtt_private.artist_directory_eligible(artist.activity_status) then raise exception 'Set the artist status to Active, Inactive, Hiatus, or Disbanded before including them.'; end if;
    select * into settings from tvtt_private.artist_directory_pages where artist_id = target_artist;
    insert into tvtt_private.artist_directory_pages (artist_id, slug) values (target_artist, coalesce(settings.slug, page_slug))
      on conflict (artist_id) do update set included = true;
  elsif operation = 'confirm' then
    if not tvtt_private.artist_directory_eligible(artist.activity_status) then raise exception 'Set the artist status to Active, Inactive, Hiatus, or Disbanded before publishing.'; end if;
    update tvtt_private.artist_directory_pages set published_at = coalesce(published_at, now())
      where artist_id = target_artist and included and slug = page_slug;
    if not found then raise exception 'Enable the artist and verify the saved page URL first.'; end if;
  elsif operation = 'unpublish' then
    update tvtt_private.artist_directory_pages set published_at = null, included = false where artist_id = target_artist;
  elsif operation = 'client' then
    update public.organizations set artist_client_publicly_approved = coalesce(client_approved, false),
      artist_client_since = relationship_since
    where id = artist.organization_id and organization_type = 'artist' and status = 'active'
      and management_mode in ('managed', 'collaborative');
    if not found then raise exception 'Link an active managed artist organization before approving the designation.'; end if;
  elsif operation <> 'read' or operation is null then
    raise exception 'Unknown directory operation';
  end if;

  select * into client from public.organizations where id = artist.organization_id
    and organization_type = 'artist' and status = 'active' and management_mode in ('managed', 'collaborative');
  select * into strict profile from tvtt_private.artist_directory_profiles where id = target_artist;
  return jsonb_build_object(
    'eligible', tvtt_private.artist_directory_eligible(artist.activity_status),
    'included', coalesce(profile.included, false),
    'published', profile.published_at is not null and profile.included and tvtt_private.artist_directory_eligible(artist.activity_status),
    'slug', coalesce(profile.slug, artist.slug), 'slug_locked', profile.slug is not null,
    'profile', case when tvtt_private.artist_directory_eligible(artist.activity_status) and profile.included then
      profile.profile || jsonb_build_object('classification', profile.classification, 'part_of_the_tavern', profile.part_of_the_tavern,
        'activity_status', profile.activity_status)
    end,
    'client', case when client.id is not null then jsonb_build_object('name', client.name,
      'approved', client.artist_client_publicly_approved, 'since', client.artist_client_since) end
  );
end;
$$;

create or replace function public.read_control_room_scene_publications(registry text, after_record uuid default null)
returns table (record_id uuid, slug text, published boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not tvtt_private.is_platform_admin() then
    raise exception 'Platform administrator access required.' using errcode = '42501';
  end if;

  if registry = 'artists' then
    return query select p.artist_id, p.slug, p.published_at is not null and tvtt_private.artist_directory_eligible(a.activity_status)
      from tvtt_private.artist_directory_pages p join public.artists a on a.id = p.artist_id
      where p.included and (after_record is null or p.artist_id > after_record)
      order by p.artist_id limit 250;
  elsif registry = 'venues' then
    return query select p.venue_id, p.slug, p.published_at is not null and v.activity_status = 'active'
      from tvtt_private.venue_directory_pages p join public.venues v on v.id = p.venue_id
      where p.included and (after_record is null or p.venue_id > after_record)
      order by p.venue_id limit 250;
  else
    raise exception 'Choose the artist or venue directory.' using errcode = '22023';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
