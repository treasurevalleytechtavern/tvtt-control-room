begin;

-- Position 1 is the main image, 2–8 are supporting images, and 9 is the logo.
alter table public.artist_assets
  add column image_position integer check (image_position between 1 and 9),
  add constraint artist_assets_image_position_key unique (artist_id, image_position);

create function public.save_control_room_artist_images(
  target_artist uuid, expected_images uuid[], selected_images uuid[]
) returns void language plpgsql security definer set search_path = '' as $$
declare
  current_images uuid[];
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Platform administrator access required.' using errcode = '42501';
  end if;
  if cardinality(selected_images) is distinct from 9 or array_ndims(selected_images) is distinct from 1
    or array_lower(selected_images, 1) is distinct from 1
    or exists (select 1 from unnest(selected_images) as image(id) where image.id is not null
      group by image.id having count(*) > 1) then
    raise exception 'Choose different images for the logo, main image, and up to seven supporting images.' using errcode = '22023';
  end if;

  perform 1 from public.artists where id = target_artist for no key update;
  if not found then
    raise exception 'This artist is no longer available.' using errcode = '22023';
  end if;
  select array_agg(a.asset_id order by slot.position) into current_images
  from generate_series(1, 9) as slot(position)
  left join public.artist_assets a on a.artist_id = target_artist and a.image_position = slot.position;
  if current_images = selected_images then return; end if;
  if current_images is distinct from expected_images then
    raise exception 'Artist imagery changed in another session. Reload the images and try again.' using errcode = '40001';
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

  update public.artist_assets set image_position = null
    where artist_id = target_artist and image_position is not null;
  insert into public.artist_assets (artist_id, asset_id, image_position)
    select target_artist, image.id, image.position::integer
    from unnest(selected_images) with ordinality as image(id, position) where image.id is not null
    on conflict (artist_id, asset_id) do update set image_position = excluded.image_position;
end;
$$;

revoke all on function public.save_control_room_artist_images(uuid, uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.save_control_room_artist_images(uuid, uuid[], uuid[]) to authenticated;
notify pgrst, 'reload schema';
commit;
