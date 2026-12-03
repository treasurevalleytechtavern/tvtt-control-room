begin;

alter table public.venues
  add column capacity_notes text,
  add column drinks_notes text,
  add column seating_notes text,
  add column amenities_notes text,
  add column ticketing_notes text,
  add column sound_notes text,
  add column food_notes text;

-- Position 1 is the main image. Positions 2–8 are supporting images.
-- An unpositioned asset keeps its existing venue relationship and usage role.
alter table public.venue_assets
  add column image_position integer check (image_position between 1 and 8),
  add constraint venue_assets_image_position_key unique (venue_id, image_position);

create function public.save_control_room_venue_images(
  target_venue uuid, expected_images uuid[], selected_images uuid[]
) returns void language plpgsql security definer set search_path = '' as $$
declare
  current_images uuid[];
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Platform administrator access required' using errcode = '42501';
  end if;
  if cardinality(selected_images) is distinct from 8 or array_ndims(selected_images) is distinct from 1
    or exists (select 1 from unnest(selected_images) as image(id) where image.id is not null
      group by image.id having count(*) > 1) then
    raise exception 'Select one main image and up to seven different supporting images.' using errcode = '22023';
  end if;

  perform 1 from public.venues where id = target_venue for no key update;
  if not found then
    raise exception 'This venue is no longer available.' using errcode = '22023';
  end if;
  select array_agg(a.asset_id order by slot.position) into current_images
  from generate_series(1, 8) as slot(position)
  left join public.venue_assets a on a.venue_id = target_venue and a.image_position = slot.position;
  if current_images = selected_images then return; end if;
  if current_images is distinct from expected_images then
    raise exception 'Venue imagery changed in another session. Reload the images and try again.' using errcode = '40001';
  end if;
  if exists (
    select 1 from unnest(selected_images) as image(id)
    left join public.assets a on a.id = image.id
    where image.id is not null and not (image.id = any(array_remove(current_images, null)))
      and (a.id is null or a.status = 'archived' or not coalesce(nullif(a.mime_type, '') like 'image/%',
        a.asset_type in ('photo', 'logo', 'flyer', 'social_graphic', 'release_artwork', 'qr_code')))
  ) then
    raise exception 'Choose available image records from Media.' using errcode = '22023';
  end if;

  update public.venue_assets set image_position = null
    where venue_id = target_venue and image_position is not null;
  insert into public.venue_assets (venue_id, asset_id, image_position)
    select target_venue, image.id, image.position::integer
    from unnest(selected_images) with ordinality as image(id, position) where image.id is not null
    on conflict (venue_id, asset_id) do update set image_position = excluded.image_position;
end;
$$;

revoke all on function public.save_control_room_venue_images(uuid, uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.save_control_room_venue_images(uuid, uuid[], uuid[]) to authenticated;
notify pgrst, 'reload schema';
commit;
