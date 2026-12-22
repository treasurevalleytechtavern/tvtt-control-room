-- Run once as project owner AFTER the Oathbound music and campaign migrations.
-- Rerunnable. Existing releases, schedules, tracks and tour records stay intact.
begin;
set local lock_timeout='5s';
do $$
begin
  if not exists(select from public.organizations where slug='oathbound' and status='active')
     or to_regprocedure('public.oathbound_music_v1(text)') is null
     or to_regprocedure('tvtt_private.is_platform_admin()') is null then
    raise exception 'Check the active Oathbound organization and install the existing music and TVTT Core migrations first.';
  end if;
end $$;

create table if not exists oathbound_music.site_preferences (
  singleton boolean primary key default true check(singleton),
  settings jsonb not null default '{}'::jsonb check(jsonb_typeof(settings)='object')
);
alter table oathbound_music.site_preferences enable row level security;
revoke all on oathbound_music.site_preferences from public,anon,authenticated;
insert into oathbound_music.site_preferences(singleton) values(true) on conflict do nothing;

-- Only published site design, never release data, is returned here.
create or replace function public.oathbound_sites_v1()
returns jsonb language sql stable security definer set search_path='' as $$
 select settings from oathbound_music.site_preferences where singleton
 and exists(select from public.organizations where slug='oathbound' and status='active');
$$;
revoke all on function public.oathbound_sites_v1() from public;
grant execute on function public.oathbound_sites_v1() to anon,authenticated;

create or replace function oathbound_music.editor_snapshot()
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('sites',public.oathbound_sites_v1(),
 'releases',coalesce((select jsonb_agg(to_jsonb(r) || jsonb_build_object('tracks',
   coalesce((select jsonb_agg(to_jsonb(t)-'code'-'position' order by t.position)
     from oathbound_music.tracks t where t.code=r.code),'[]'::jsonb)) order by r.code desc)
   from oathbound_music.releases r),'[]'::jsonb));
$$;
revoke all on function oathbound_music.editor_snapshot() from public,anon,authenticated;

-- Full compare-and-save for a single release (including track order) or both site menus.
create or replace function public.oathbound_editor_v1(
  client_id uuid, operation text default 'read', draft jsonb default null, previous jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  old_value jsonb;
  r oathbound_music.releases;
  item jsonb;
  site text;
  section text;
  target text;
begin
  if tvtt_private.is_platform_admin() is not true or not exists(
    select from public.organizations where id=client_id and slug='oathbound' and status='active'
  ) then raise insufficient_privilege using message='Oathbound platform administrator required.'; end if;
  if operation='read' then return oathbound_music.editor_snapshot(); end if;
  if jsonb_typeof(draft) is distinct from 'object' then raise exception 'Missing editor fields.'; end if;
  perform 1 from oathbound_music.site_preferences where singleton for update;
  if operation='sites' then
    if public.oathbound_sites_v1() is distinct from previous then
      raise exception 'Website settings changed. Reopen the editor before saving.';
    end if;
    if pg_column_size(draft)>131072 or draft - array['tour','music','tagline','copyright','credit','creditUrl'] <> '{}'::jsonb
       or coalesce(draft->>'creditUrl','') !~ '^(https://[^[:space:]]+)?$' then
      raise exception 'Invalid shared website settings.';
    end if;
    foreach site in array array['tour','music'] loop
      if jsonb_typeof(draft->site) is distinct from 'object'
         or (draft->site) - array['header','footer','accent','logo','background','backgroundType'] <> '{}'::jsonb
         or coalesce(draft->site->>'accent','') !~ '^(#[0-9A-Fa-f]{6})?$' then
        raise exception 'Invalid site branding.';
      end if;
      foreach section in array array['logo','background'] loop
        if coalesce(draft->site->>section,'') !~ '^(https://[^[:space:]]+)?$' then raise exception 'Use HTTPS for branding.'; end if;
      end loop;
      foreach section in array array['header','footer'] loop
        if jsonb_typeof(draft->site->section) is distinct from 'array'
           or jsonb_array_length(draft->site->section) not between 1 and 8 then
          raise exception 'Each menu needs 1 to 8 links.';
        end if;
        for item in select value from jsonb_array_elements(draft->site->section) loop
          if coalesce(length(trim(item->>'label')),0) not between 1 and 40
             or coalesce(item->>'url','') !~ '^https://[^[:space:]]+$'
             or item - array['label','url'] <> '{}'::jsonb then raise exception 'Check menu labels and HTTPS links.'; end if;
        end loop;
      end loop;
    end loop;
    update oathbound_music.site_preferences set settings=draft where singleton;
  elsif operation='release' then
    select * into r from jsonb_populate_record(null::oathbound_music.releases,draft);
    if r.code is null or r.code !~ '^[0-9]{3}$' or nullif(trim(r.kind),'') is null
       or r.slug in ('public','index','assets') or jsonb_typeof(draft->'tracks') is distinct from 'array'
       or jsonb_typeof(r.links) is distinct from 'object' then raise exception 'Check code, format, slug, links and tracks.'; end if;
    if r.enabled and r.release_at is null and nullif(trim(r.teaser),'') is null then
      raise exception 'Provide a teaser or a release date before enabling publication.';
    end if;
    select value into old_value from jsonb_array_elements(oathbound_music.editor_snapshot()->'releases')
      where value->>'code'=r.code;
    if old_value is distinct from previous then
      raise exception 'This code already exists or the release changed. Reopen Music before saving.';
    end if;
    if r.cover is not null and r.cover !~ '^(https://[^[:space:]]+|/assets/[a-zA-Z0-9_.-]+)$' then
      raise exception 'Invalid cover address.';
    end if;
    for target in select value from jsonb_each_text(r.links) union all
      select r.presave where r.presave is not null union all
      select value->>'listen' from jsonb_array_elements(draft->'tracks') where value->>'listen' is not null loop
      if coalesce(target,'') !~ '^https://[^[:space:]]+$' then raise exception 'Listening and pre-save links must use HTTPS.'; end if;
    end loop;
    insert into oathbound_music.releases select r.*
    on conflict (code) do update set slug=excluded.slug,title=excluded.title,kind=excluded.kind,
      enabled=excluded.enabled,teaser=excluded.teaser,announce_at=excluded.announce_at,
      announcement=excluded.announcement,release_at=excluded.release_at,cover=excluded.cover,
      presave=excluded.presave,description=excluded.description,credits=excluded.credits,links=excluded.links;
    delete from oathbound_music.tracks where code=r.code;
    insert into oathbound_music.tracks(code,position,title,duration,lyrics,meaning,listen,youtube,video_type,video_at)
    select r.code,n,nullif(trim(t->>'title'),''),t->>'duration',t->>'lyrics',t->>'meaning',
      t->>'listen',t->>'youtube',t->>'video_type',(t->>'video_at')::timestamptz
      from jsonb_array_elements(draft->'tracks') with ordinality as x(t,n);
  else raise exception 'Unknown editor action.';
  end if;
  return oathbound_music.editor_snapshot();
end $$;
revoke all on function public.oathbound_editor_v1(uuid,text,jsonb,jsonb) from public,anon;
grant execute on function public.oathbound_editor_v1(uuid,text,jsonb,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;

-- Expected result: true, true, true. Does not return draft content.
select has_function_privilege('authenticated','public.oathbound_editor_v1(uuid,text,jsonb,jsonb)','EXECUTE') as admin_rpc_installed,
 not has_function_privilege('anon','public.oathbound_editor_v1(uuid,text,jsonb,jsonb)','EXECUTE') as anonymous_editor_blocked,
 public.oathbound_sites_v1() is not null as sites_ready;
