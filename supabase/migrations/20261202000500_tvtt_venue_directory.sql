begin;

create table tvtt_private.venue_directory_pages (
  venue_id uuid primary key references public.venues(id) on delete cascade,
  slug text not null unique check (length(slug) <= 100 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    and slug not in ('assets', 'scripts', 'tests', 'docs')),
  included boolean not null default true,
  published_at timestamptz,
  check (included or published_at is null)
);
alter table tvtt_private.venue_directory_pages enable row level security;
revoke all on tvtt_private.venue_directory_pages from public, anon, authenticated;

create function tvtt_private.venue_directory_clear_on_deactivation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update tvtt_private.venue_directory_pages set published_at = null where venue_id = new.id;
  return new;
end;
$$;
revoke all on function tvtt_private.venue_directory_clear_on_deactivation() from public, anon, authenticated;
create trigger venue_directory_clear_on_deactivation
after update of activity_status on public.venues for each row
when (old.activity_status = 'active' and new.activity_status is distinct from 'active')
execute function tvtt_private.venue_directory_clear_on_deactivation();

-- The existing public event and ticket feeds apply the approval, timing, and visibility rules.
create function tvtt_private.venue_directory_upcoming(target_venue uuid)
returns jsonb language sql stable set search_path = '' as $$
  with upcoming as (
    select distinct on (pe.event_id) pe.event_id,
      (pe.event_date + coalesce(pe.show_time, pe.doors_time, time '00:00')) at time zone coalesce(zone.name, 'UTC') as starts_at,
      jsonb_strip_nulls(jsonb_build_object(
        'name', pe.event_name, 'event_date', pe.event_date, 'doors_time', pe.doors_time,
        'show_time', pe.show_time, 'timezone', coalesce(zone.name, 'UTC'), 'status', pe.status,
        'admission_type', pe.admission_type, 'ticket_status', pe.ticket_status, 'ticket_url', ticket.url,
        'info_url', coalesce(tvtt_private.directory_url(e.info_url), tvtt_private.directory_url(e.facebook_event_url))
      )) as item
    from public.published_events pe
    join public.websites w on w.id = pe.website_id
    join public.events e on e.id = pe.event_id
    left join pg_catalog.pg_timezone_names zone on zone.name = pe.timezone
    left join lateral (
      select tvtt_private.directory_url(t.ticket_url) as url
      from public.published_ticket_links t
      where t.publication_id = pe.publication_id and tvtt_private.directory_url(t.ticket_url) is not null
        and pe.ticket_status not in ('sold_out', 'sales_ended', 'door_only', 'not_required')
      order by t.is_primary desc, t.display_order, t.ticket_link_id limit 1
    ) ticket on true
    where pe.venue_id = target_venue and pe.status = 'active' and pe.event_type <> 'private_event'
      and (lower(btrim(w.canonical_domain)) in ('treasurevalleytechtavern.com', 'www.treasurevalleytechtavern.com')
        or btrim(w.website_url) ~* '^https?://(www[.])?treasurevalleytechtavern[.]com([/?#]|$)')
      and (case when pe.end_time is null then (coalesce(pe.end_date, pe.event_date) + 1)::timestamp
        else coalesce(pe.end_date, pe.event_date + case when pe.end_time < coalesce(pe.show_time, pe.doors_time) then 1 else 0 end)
          + pe.end_time end) at time zone coalesce(zone.name, 'UTC') > now()
    order by pe.event_id, (ticket.url is not null) desc, pe.publication_id
  )
  select coalesce(jsonb_agg(item order by starts_at, event_id), '[]'::jsonb) from upcoming
$$;
revoke all on function tvtt_private.venue_directory_upcoming(uuid) from public, anon, authenticated;

create function public.read_tvtt_venue_directory(target_venue uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  with published as (
    select v.id, v.name, p.slug, p.published_at
    from tvtt_private.venue_directory_pages p join public.venues v on v.id = p.venue_id
    where p.included and p.published_at is not null and v.activity_status = 'active'
      and (target_venue is null or v.id = target_venue)
  )
  select case when target_venue is null then (
    select coalesce(jsonb_agg(to_jsonb(p) order by lower(p.name), p.slug), '[]'::jsonb) from published p
  ) else (
    select to_jsonb(p) || jsonb_build_object('upcoming', tvtt_private.venue_directory_upcoming(p.id)) from published p
  ) end
$$;
revoke all on function public.read_tvtt_venue_directory(uuid) from public, anon, authenticated;
grant execute on function public.read_tvtt_venue_directory(uuid) to anon, authenticated;

create function public.manage_tvtt_venue_directory(target_venue uuid, operation text default 'read', page_slug text default null)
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
      'alt_text', a.alt_text, 'credit_text', a.credit_text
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
      images := jsonb_build_array(jsonb_build_object('position', 1, 'url', tvtt_private.directory_url(venue.profile_image_url))) || images;
    end if;
    profile := jsonb_strip_nulls(profile || jsonb_build_object('slug', settings.slug, 'images', images));
  end if;

  return jsonb_build_object('eligible', venue.activity_status = 'active', 'included', coalesce(settings.included, false),
    'published', settings.published_at is not null and venue.activity_status = 'active',
    'slug', coalesce(settings.slug, venue.slug), 'slug_locked', true, 'profile', profile, 'omitted_images', coalesce(omitted_images, 0));
end;
$$;
revoke all on function public.manage_tvtt_venue_directory(uuid, text, text) from public, anon, authenticated;
grant execute on function public.manage_tvtt_venue_directory(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
commit;
