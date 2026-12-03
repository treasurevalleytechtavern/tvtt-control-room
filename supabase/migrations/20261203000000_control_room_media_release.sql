begin;

create function tvtt_private.control_room_media_in_review(asset_id uuid)
returns boolean language sql stable set search_path = ''
as $$
  select exists (
    select 1 from tvtt_private.control_room_event_submissions s
    cross join lateral jsonb_array_elements(coalesce(s.changes -> 'artwork', '[]')) item
    where s.state in ('draft', 'submitted') and item ->> 'id' = asset_id::text
  );
$$;

create function tvtt_private.control_room_media_copy_path(asset public.assets)
returns text language sql stable set search_path = ''
as $$
  select 'control-room/released-media/' || asset.id || '/' || o.id || '.' ||
    case asset.mime_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
      when 'image/webp' then 'webp' when 'image/gif' then 'gif' when 'application/pdf' then 'pdf' end
  from storage.objects o
  where asset.storage_bucket = 'private-media' and o.bucket_id = asset.storage_bucket
    and o.name = asset.storage_path and o.metadata ->> 'mimetype' = asset.mime_type
    and o.metadata ->> 'size' = asset.file_size_bytes::text;
$$;

create function tvtt_private.control_room_media_copy_allowed(path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select tvtt_private.is_platform_admin() and exists (
    select 1 from public.assets a
    where a.id = substring(path from '^control-room/released-media/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/')::uuid
      and a.status = 'ready' and a.publication_status <> 'published'
      and (a.announcement_at is null or a.announcement_at <= now())
      and not tvtt_private.control_room_media_in_review(a.id)
      and tvtt_private.control_room_media_copy_path(a) = path
  );
$$;

create policy control_room_release_media_copy on storage.objects for insert to authenticated
  with check (bucket_id = 'public-media' and name like 'control-room/released-media/%'
    and tvtt_private.control_room_media_copy_allowed(name));

create function public.set_control_room_media_status(target_asset uuid, expected_version timestamptz, target_status text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  asset public.assets%rowtype;
  actor uuid := auth.uid();
begin
  if actor is null or not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  select * into asset from public.assets a where a.id = target_asset for update;
  if not found or asset.updated_at is distinct from expected_version then
    raise exception 'This asset changed. Refresh Media and try again.' using errcode = '40001';
  end if;
  if tvtt_private.control_room_media_in_review(asset.id) then
    raise exception 'Manage this artwork through its open submission.' using errcode = '22023';
  end if;
  update public.assets a set status = target_status, updated_by = actor, updated_at = clock_timestamp()
    where a.id = asset.id returning * into asset;
  return jsonb_build_object('status', asset.status, 'updated_at', asset.updated_at);
end;
$$;

create function public.set_control_room_media_release(target_asset uuid, expected_version timestamptz, action text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  asset public.assets%rowtype;
  copy_path text;
  actor uuid := auth.uid();
begin
  if actor is null or not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  if action is null or action not in ('prepare', 'publish', 'unpublish') then
    raise exception 'Choose a release action.' using errcode = '22023';
  end if;
  select * into asset from public.assets a where a.id = target_asset for update;
  if not found or asset.updated_at is distinct from expected_version then
    raise exception 'This asset changed. Refresh Media and try again.' using errcode = '40001';
  end if;
  if tvtt_private.control_room_media_in_review(asset.id) then
    raise exception 'Release this artwork through its open submission.' using errcode = '22023';
  end if;

  if action = 'unpublish' then
    if asset.publication_status <> 'published' then
      raise exception 'Only published media can be unpublished.' using errcode = '22023';
    end if;
    update public.assets a set publication_status = 'unpublished', updated_by = actor, updated_at = clock_timestamp()
      where a.id = asset.id returning * into asset;
  else
    if asset.status <> 'ready' then
      raise exception 'Set the media status to Ready before publishing.' using errcode = '22023';
    end if;
    if asset.announcement_at > now() then
      raise exception 'This asset has a future announcement date.' using errcode = '22023';
    end if;
    if asset.storage_bucket = 'private-media' then
      copy_path := tvtt_private.control_room_media_copy_path(asset);
      if copy_path is null then
        raise exception 'The private upload is missing or its file type is unsupported.' using errcode = '22023';
      end if;
    elsif asset.storage_bucket = 'public-media' then
      if not exists (select 1 from storage.objects o where o.bucket_id = 'public-media' and o.name = asset.storage_path) then
        raise exception 'The public file is missing.' using errcode = '22023';
      end if;
    elsif asset.storage_bucket is not null or coalesce(asset.external_url, '') !~* '^https://[^[:space:]]+$' then
      raise exception 'Upload a file or add an HTTPS external URL before publishing.' using errcode = '22023';
    end if;
    if action = 'prepare' then
      return jsonb_build_object('private_path', asset.storage_path, 'public_path', copy_path);
    end if;
    if copy_path is not null and not exists (
      select 1 from storage.objects o where o.bucket_id = 'public-media' and o.name = copy_path
        and o.metadata ->> 'mimetype' = asset.mime_type and o.metadata ->> 'size' = asset.file_size_bytes::text
    ) then
      raise exception 'The public copy could not be verified. Retry publishing.' using errcode = '22023';
    end if;
    update public.assets a set
      storage_bucket = case when copy_path is not null then 'public-media' else a.storage_bucket end,
      storage_path = coalesce(copy_path, a.storage_path),
      publication_status = 'published', published_at = now(), updated_by = actor, updated_at = clock_timestamp()
      where a.id = asset.id returning * into asset;
  end if;

  return jsonb_build_object('status', asset.status, 'publication_status', asset.publication_status,
    'storage_bucket', asset.storage_bucket, 'storage_path', asset.storage_path, 'updated_at', asset.updated_at);
end;
$$;

revoke all on function tvtt_private.control_room_media_in_review(uuid),
  tvtt_private.control_room_media_copy_path(public.assets),
  tvtt_private.control_room_media_copy_allowed(text),
  public.set_control_room_media_status(uuid,timestamptz,text),
  public.set_control_room_media_release(uuid,timestamptz,text) from public, anon, authenticated;
grant execute on function tvtt_private.control_room_media_copy_allowed(text),
  public.set_control_room_media_status(uuid,timestamptz,text),
  public.set_control_room_media_release(uuid,timestamptz,text) to authenticated;

notify pgrst, 'reload schema';
commit;
