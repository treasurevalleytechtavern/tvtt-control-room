-- Apply after the multi-artist migration. No artist, event, website, or release rows are edited.
begin;
set local lock_timeout = '5s';

create or replace function tvtt_music.require_music_artist()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1
    from tvtt_music.sites s
    join public.websites w on w.id = s.website_id and w.organization_id = s.organization_id
    join public.website_artists wa on wa.website_id = w.id
    join public.artists a on a.id = wa.artist_id
    where s.organization_id = new.organization_id and wa.artist_id = new.artist_id
      and (a.organization_id = new.organization_id or a.organization_id is null)
  ) then
    raise exception 'Link the primary artist to a music website for this client before creating a release.';
  end if;
  return new;
end $$;
revoke all on function tvtt_music.require_music_artist() from public, anon, authenticated;

-- AFTER INSERT excludes updates through the existing INSERT ... ON CONFLICT editor.
-- A development site can have drafts. Public reads still require active, approved destinations.
create or replace trigger require_music_artist
after insert on tvtt_music.releases
for each row execute function tvtt_music.require_music_artist();

commit;
select exists (
  select from pg_trigger where tgrelid='tvtt_music.releases'::regclass
    and tgname='require_music_artist' and tgenabled='O'
) as music_artist_guard_installed;
