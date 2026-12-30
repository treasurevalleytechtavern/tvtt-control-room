begin;
set local lock_timeout = '5s';

do $$
declare
  artist_type_check name;
begin
  select c.conname into strict artist_type_check
  from pg_constraint c
  join pg_attribute a on a.attrelid = c.conrelid and c.conkey = array[a.attnum]
  where c.conrelid = 'public.artists'::regclass
    and c.contype = 'c'
    and a.attname = 'artist_type';

  execute format('alter table public.artists drop constraint %I', artist_type_check);
end;
$$;

alter table public.artists
  add constraint artists_artist_type_check
  check (artist_type in ('band', 'duo', 'solo_artist', 'dj', 'collective', 'other', 'unknown'));

commit;
