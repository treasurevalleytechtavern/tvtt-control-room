-- Review in staging before applying to production. Existing taxonomy values are preserved.
begin;

alter table public.genres add column if not exists is_root boolean not null default false;
alter table public.genres add constraint genres_root_has_no_parent
  check (not is_root or parent_genre_id is null);

create function public.save_control_room_genre_review(target_artist uuid, expected_links jsonb, changes jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  item jsonb;
  role_name text;
  genre public.genres%rowtype;
  resolved_id uuid;
  parent_id uuid;
  label_name text;
  label_slug text;
  summary text;
  is_root_choice boolean;
  current_links jsonb;
  primary_id uuid;
  seen uuid[] := array[]::uuid[];
  assignments jsonb := '[]'::jsonb;
begin
  if auth.uid() is null or not coalesce(tvtt_private.is_platform_admin(), false) then
    raise exception 'Platform administrator access is required.' using errcode = '42501';
  end if;
  if jsonb_typeof(changes) is distinct from 'array' then
    raise exception 'Invalid genre review.' using errcode = '22023';
  end if;
  if jsonb_array_length(changes) not between 1 and 24
    or (target_artist is null and jsonb_array_length(changes) <> 1) then
    raise exception 'Choose the genres to save.' using errcode = '22023';
  end if;

  if target_artist is not null then
    perform 1 from public.artists where id = target_artist for update;
    if not found then raise exception 'The artist is no longer available.' using errcode = '40001'; end if;
    perform 1 from public.artist_genres where artist_id = target_artist for update;
    select coalesce(jsonb_agg(jsonb_build_object('genre_id', ag.genre_id, 'is_primary', ag.is_primary) order by ag.genre_id), '[]'::jsonb)
      into current_links from public.artist_genres ag where ag.artist_id = target_artist;
    if current_links is distinct from expected_links then
      raise exception 'Artist genres changed. Reload and review the current links.' using errcode = '40001';
    end if;
  end if;

  -- Serialize taxonomy writes with existing editors so parent checks cannot race another taxonomy change.
  lock table public.genres in share row exclusive mode;
  for item in select value from jsonb_array_elements(changes) loop
    resolved_id := (item ->> 'id')::uuid;
    role_name := item ->> 'role';
    if (target_artist is not null and coalesce(role_name, '') not in ('primary', 'secondary'))
      or (target_artist is null and (role_name is not null or resolved_id is null)) then
      raise exception 'Invalid genre role.' using errcode = '22023';
    end if;

    if resolved_id is not null then
      select * into genre from public.genres where id = resolved_id;
      if not found then raise exception 'A selected genre no longer exists.' using errcode = '40001'; end if;
    else
      label_name := nullif(btrim(item ->> 'name'), '');
      label_slug := item ->> 'slug';
      if label_name is null or char_length(label_name) > 150 or coalesce(label_slug, '') !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
        raise exception 'Enter a valid name for the new genre.' using errcode = '22023';
      end if;
      if exists (select 1 from public.genres g where g.slug = label_slug or lower(btrim(g.name)) = lower(label_name)) then
        raise exception 'This genre now exists. Reload the genre list and use the existing record.' using errcode = '40001';
      end if;
    end if;

    if item -> 'metadata' is not null then
      if jsonb_typeof(item -> 'metadata') is distinct from 'object'
        or jsonb_typeof(item -> 'metadata' -> 'is_root') is distinct from 'boolean' then
        raise exception 'Confirm the genre hierarchy before saving.' using errcode = '22023';
      end if;
      summary := nullif(btrim(item -> 'metadata' ->> 'description'), '');
      parent_id := (item -> 'metadata' ->> 'parent_genre_id')::uuid;
      is_root_choice := (item -> 'metadata' ->> 'is_root')::boolean;
      if summary is null or char_length(summary) > 2000 or is_root_choice = (parent_id is not null) then
        raise exception 'Approve a description and choose a parent or explicitly confirm a root.' using errcode = '22023';
      end if;
      if parent_id is not null then
        if not exists (select 1 from public.genres where id = parent_id) then
          raise exception 'The selected parent genre is unavailable.' using errcode = '40001';
        end if;
        if exists (
          with recursive ancestors as (
            select g.id, g.parent_genre_id from public.genres g where g.id = parent_id
            union
            select g.id, g.parent_genre_id from public.genres g join ancestors a on g.id = a.parent_genre_id
          )
          select 1 from ancestors where id = resolved_id
        ) then
          raise exception 'This parent would create a genre cycle.' using errcode = '22023';
        end if;
      end if;
      if resolved_id is null then
        insert into public.genres (name, slug, description, parent_genre_id, is_root)
          values (label_name, label_slug, summary, parent_id, is_root_choice)
          returning id into resolved_id;
      else
        if genre.updated_at is distinct from (item ->> 'expected_updated_at')::timestamptz then
          raise exception 'Genre details changed. Reload before saving.' using errcode = '40001';
        end if;
        update public.genres set description = summary, parent_genre_id = parent_id, is_root = is_root_choice, updated_at = clock_timestamp()
          where id = resolved_id;
      end if;
    elsif resolved_id is null or nullif(btrim(genre.description), '') is null
      or (not genre.is_root and genre.parent_genre_id is null) then
      raise exception 'Approve the missing genre description and hierarchy before saving.' using errcode = '22023';
    end if;

    if resolved_id = any(seen) then raise exception 'Select each genre once.' using errcode = '22023'; end if;
    seen := array_append(seen, resolved_id);
    if role_name = 'primary' then
      if primary_id is not null then raise exception 'Select exactly one primary genre.' using errcode = '22023'; end if;
      primary_id := resolved_id;
    end if;
    assignments := assignments || jsonb_build_array(jsonb_build_object('genre_id', resolved_id, 'role', role_name));
  end loop;

  if target_artist is not null then
    if primary_id is null then
      select genre_id into primary_id from public.artist_genres where artist_id = target_artist and is_primary;
    end if;
    if primary_id is null then raise exception 'Approve a primary genre first.' using errcode = '22023'; end if;

    update public.artist_genres set is_primary = false
      where artist_id = target_artist and is_primary and genre_id <> primary_id;
    insert into public.artist_genres (artist_id, genre_id, is_primary)
      select target_artist, id, id = primary_id from unnest(seen) as chosen(id)
      on conflict (artist_id, genre_id) do update set is_primary = excluded.is_primary;
  end if;
  return assignments;
end;
$$;

revoke all on function public.save_control_room_genre_review(uuid,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.save_control_room_genre_review(uuid,jsonb,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
