begin;

alter table public.artists add column profile_image_alt_text text;
alter table public.venues add column profile_image_alt_text text;
alter table public.promoters add column profile_image_alt_text text;

create or replace view tvtt_private.artist_directory_profiles as
select
  a.id, p.slug, p.included, p.published_at, a.activity_status,
  case
    when a.is_local is true
      or lower(btrim(a.region)) = 'idaho'
      or lower(btrim(a.market)) = 'treasure valley' then 'local'
    when coalesce(lower(btrim(a.region)), '') in ('', 'unknown', 'n/a', 'na', 'none', 'unclassified', 'not specified', 'tbd', '-') then 'unclassified'
    else 'touring'
  end as classification,
  coalesce(o.artist_client_publicly_approved and (o.artist_client_since is null or o.artist_client_since <= current_date), false) as part_of_the_tavern,
  o.artist_client_since,
  a.name,
  jsonb_strip_nulls(jsonb_build_object(
    'id', a.id, 'slug', p.slug, 'name', a.name, 'artist_type', a.artist_type,
    'city', nullif(btrim(a.city), ''), 'country', nullif(btrim(a.country), ''),
    'region', nullif(btrim(a.region), ''),
    'is_local', a.is_local is true,
    'short_description', nullif(btrim(a.short_description), ''),
    'biography', nullif(btrim(a.biography), ''),
    'profile_image_url', coalesce(case when media.image_position = 1 then media.url end, legacy.url, media.url),
    'profile_image_path', case when media.image_position = 1 or legacy.url is null then media.storage_path end,
    'profile_image_alt_text', coalesce(
      case when media.image_position = 1 or legacy.url is null then media.alt_text end,
      nullif(btrim(a.profile_image_alt_text), '')
    ),
    'profile_image_credit', coalesce(
      case when media.image_position = 1 or legacy.url is null then media.credit_text end,
      nullif(btrim(a.profile_image_credit), '')
    ),
    'website_url', tvtt_private.directory_url(a.website_url),
    'instagram_url', tvtt_private.directory_url(a.instagram_url),
    'facebook_url', tvtt_private.directory_url(a.facebook_url),
    'tiktok_url', tvtt_private.directory_url(a.tiktok_url),
    'youtube_url', tvtt_private.directory_url(a.youtube_url),
    'youtube_video_url', tvtt_private.directory_url(a.youtube_video_url),
    'spotify_url', tvtt_private.directory_url(a.spotify_url),
    'spotify_track_url', tvtt_private.directory_url(a.spotify_track_url),
    'apple_music_url', tvtt_private.directory_url(a.apple_music_url),
    'bandcamp_url', tvtt_private.directory_url(a.bandcamp_url),
    'soundcloud_url', tvtt_private.directory_url(a.soundcloud_url),
    'link_hub_url', tvtt_private.directory_url(a.link_hub_url),
    'genres', coalesce((
      select jsonb_agg(g.name order by ag.is_primary desc, lower(g.name), g.id)
      from public.artist_genres ag join public.genres g on g.id = ag.genre_id
      where ag.artist_id = a.id
    ), '[]'::jsonb)
  )) as profile
from public.artists a
left join tvtt_private.artist_directory_pages p on p.artist_id = a.id
left join public.organizations o on o.id = a.organization_id
  and o.organization_type = 'artist' and o.status = 'active'
  and o.management_mode in ('managed', 'collaborative')
cross join lateral (select tvtt_private.directory_url(a.profile_image_url) as url) legacy
left join lateral (
  select candidate.url, candidate.storage_path, aa.image_position, nullif(btrim(m.credit_text), '') as credit_text, nullif(btrim(m.alt_text), '') as alt_text
  from public.artist_assets aa join public.assets m on m.id = aa.asset_id
  cross join lateral (
    select coalesce(tvtt_private.directory_url(m.preview_url), tvtt_private.directory_url(m.external_url),
      tvtt_private.directory_url(m.thumbnail_url)) as url,
      case when m.storage_bucket = 'public-media' then nullif(m.storage_path, '') end as storage_path
  ) candidate
  where aa.artist_id = a.id and m.status = 'ready'
    and (aa.image_position = 1 or (aa.image_position is null and m.asset_type = 'photo'))
    and coalesce(nullif(m.mime_type, '') like 'image/%',
      m.asset_type in ('photo', 'logo', 'flyer', 'social_graphic', 'release_artwork', 'qr_code'))
    and m.publication_status = 'published' and (m.announcement_at is null or m.announcement_at <= now())
    and (m.published_at is null or m.published_at <= now())
    and (m.storage_bucket is null or m.storage_bucket = 'public-media')
    and (candidate.storage_path is not null or candidate.url is not null)
  order by aa.image_position nulls last, aa.is_primary desc, aa.display_order, m.id limit 1
) media on true;

create or replace function public.manage_tvtt_venue_directory(target_venue uuid, operation text default 'read', page_slug text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  venue public.venues%rowtype;
  settings tvtt_private.venue_directory_pages%rowtype;
  profile jsonb;
  images jsonb;
  omitted_images integer;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Platform administrator access required' using errcode = '42501';
  end if;
  if operation = 'read' then
    select * into strict venue from public.venues where id = target_venue;
  else
    select * into strict venue from public.venues where id = target_venue for no key update;
  end if;

  if operation = 'include' then
    if venue.activity_status <> 'active' then raise exception 'Set the venue status to Active before including it.'; end if;
    select * into settings from tvtt_private.venue_directory_pages where venue_id = target_venue;
    insert into tvtt_private.venue_directory_pages (venue_id, slug) values (target_venue, coalesce(settings.slug, venue.slug))
      on conflict (venue_id) do update set included = true;
  elsif operation = 'confirm' then
    if venue.activity_status <> 'active' then raise exception 'Only Active venues can be published.'; end if;
    update tvtt_private.venue_directory_pages set published_at = coalesce(published_at, now())
      where venue_id = target_venue and included and slug = page_slug;
    if not found then raise exception 'Enable the venue and verify the saved page URL first.'; end if;
  elsif operation = 'unpublish' then
    update tvtt_private.venue_directory_pages set included = false, published_at = null where venue_id = target_venue;
  elsif operation is distinct from 'read' then
    raise exception 'Unknown directory operation';
  end if;

  select * into settings from tvtt_private.venue_directory_pages where venue_id = target_venue;
  if venue.activity_status = 'active' and settings.included then
    select jsonb_object_agg(f.key, f.value) into profile
    from jsonb_each(to_jsonb(venue)) f where f.key = any(array[
      'id','name','venue_type','short_description','description','address_line_1','address_line_2','city','region','postal_code','country',
      'website_url','instagram_url','facebook_url','tiktok_url','youtube_url','ticketing_url','public_phone','public_email',
      'capacity','capacity_notes','default_age_policy','has_bar','serves_liquor','drinks_notes','seated_capacity','seating_notes',
      'has_outdoor_space','amenities_notes','ticketing_notes','sound_notes','wheelchair_accessible','accessibility_notes',
      'has_parking','parking_notes','serves_food','food_notes','page_heading_1','page_body_1','page_heading_2','page_body_2',
      'page_heading_3','page_body_3'
    ]);

    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'position', va.image_position, 'url', media.url, 'storage_path', media.storage_path,
      'alt_text', coalesce(nullif(btrim(a.alt_text), ''),
        case when va.image_position = 1 then nullif(btrim(venue.profile_image_alt_text), '') end),
      'credit_text', coalesce(nullif(btrim(a.credit_text), ''),
        case when va.image_position = 1 then nullif(btrim(venue.profile_image_credit), '') end)
    )) order by va.image_position) filter (where media.url is not null or media.storage_path is not null), '[]'::jsonb),
      count(*) filter (where media.url is null and media.storage_path is null)
    into images, omitted_images
    from public.venue_assets va join public.assets a on a.id = va.asset_id
    left join lateral (
      select coalesce(tvtt_private.directory_url(a.preview_url), tvtt_private.directory_url(a.external_url),
        tvtt_private.directory_url(a.thumbnail_url)) as url,
        case when a.storage_bucket = 'public-media' then nullif(a.storage_path, '') end as storage_path
      where (a.storage_bucket is null or a.storage_bucket = 'public-media')
        and a.status = 'ready' and a.publication_status = 'published'
        and (a.announcement_at is null or a.announcement_at <= now())
        and (a.published_at is null or a.published_at <= now())
        and coalesce(nullif(a.mime_type, '') like 'image/%', a.asset_type in ('photo','logo','flyer','social_graphic','release_artwork','qr_code'))
    ) media on true
    where va.venue_id = target_venue and va.image_position is not null;

    if not exists (select 1 from public.venue_assets where venue_id = target_venue and image_position = 1)
      and tvtt_private.directory_url(venue.profile_image_url) is not null then
      images := jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'position', 1, 'url', tvtt_private.directory_url(venue.profile_image_url),
        'alt_text', nullif(btrim(venue.profile_image_alt_text), ''),
        'credit_text', nullif(btrim(venue.profile_image_credit), '')
      ))) || images;
    end if;
    profile := jsonb_strip_nulls(profile || jsonb_build_object('slug', settings.slug, 'images', images));
  end if;

  return jsonb_build_object('eligible', venue.activity_status = 'active', 'included', coalesce(settings.included, false),
    'published', settings.published_at is not null and venue.activity_status = 'active',
    'slug', coalesce(settings.slug, venue.slug), 'slug_locked', true, 'profile', profile, 'omitted_images', coalesce(omitted_images, 0));
end;
$$;

create or replace function tvtt_private.control_room_profile_fields(registry text)
returns text[] language sql immutable set search_path = ''
as $$
  select array['name','city','region','country','short_description','website_url','instagram_url','facebook_url',
    'tiktok_url','logo_url','profile_image_url','profile_image_credit','profile_image_alt_text'] || case registry
    when 'artists' then array['biography','youtube_url','spotify_url','apple_music_url','bandcamp_url','soundcloud_url','link_hub_url']
    when 'venues' then array['description','timezone','address_line_1','address_line_2','postal_code','default_age_policy',
      'ticketing_url','public_phone','public_email','accessibility_notes','parking_notes']
    when 'promoters' then array['description','public_phone','public_email']
    else array[]::text[] end;
$$;

notify pgrst, 'reload schema';
commit;
