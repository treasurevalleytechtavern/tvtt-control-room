begin;

-- Use positioned public Main images before legacy artist photo links.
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
  select candidate.url, candidate.storage_path, aa.image_position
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

notify pgrst, 'reload schema';
commit;
