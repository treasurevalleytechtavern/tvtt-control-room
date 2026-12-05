begin;

create function public.read_control_room_scene_publications(registry text, after_record uuid default null)
returns table (record_id uuid, slug text, published boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not tvtt_private.is_platform_admin() then
    raise exception 'Platform administrator access required.' using errcode = '42501';
  end if;

  if registry = 'artists' then
    return query select p.artist_id, p.slug, p.published_at is not null and a.activity_status = 'active'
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

revoke all on function public.read_control_room_scene_publications(text,uuid) from public, anon, authenticated;
grant execute on function public.read_control_room_scene_publications(text,uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
