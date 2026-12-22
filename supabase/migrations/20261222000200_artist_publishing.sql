-- TVTT multi-artist music. Run in the same project after Oathbound publishing.
-- No original music rows, artwork, event destinations or tour settings are removed.
begin;
set local lock_timeout='5s';
lock table oathbound_music.releases, oathbound_music.tracks in share mode;
create schema if not exists tvtt_music;
revoke all on schema tvtt_music from public,anon,authenticated;
create table if not exists tvtt_music.sites(
 website_id uuid primary key references public.websites(id),
 organization_id uuid not null references public.organizations(id),
 hostname text not null unique check(length(hostname)<=253 and hostname ~ '^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,63}$'),
 settings jsonb not null default '{}' check(jsonb_typeof(settings)='object'),
 unique(organization_id,website_id)
);
create table if not exists tvtt_music.releases(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id),
 artist_id uuid not null references public.artists(id),
 code text not null check(code ~ '^[0-9]{3}$'),
 slug text check(slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and slug ~ '[a-z]' and slug not in ('public','assets','index')),
 content jsonb not null check(jsonb_typeof(content)='object'),
 revision uuid not null default gen_random_uuid(),
 unique(artist_id,code), unique(artist_id,slug), unique(organization_id,id)
);
create table if not exists tvtt_music.destinations(
 organization_id uuid not null,
 release_id uuid not null,
 website_id uuid not null,
 status text not null check(status in ('draft','pending','approved','rejected')),
 announce_at timestamptz, release_at timestamptz,
 inherit boolean not null default true,
 primary key(release_id,website_id),
 foreign key(organization_id,website_id) references tvtt_music.sites(organization_id,website_id),
 foreign key(organization_id,release_id) references tvtt_music.releases(organization_id,id),
 check(announce_at is null or (release_at is not null and announce_at<=release_at))
);
alter table tvtt_music.sites enable row level security;
alter table tvtt_music.releases enable row level security;
alter table tvtt_music.destinations enable row level security;
revoke all on all tables in schema tvtt_music from public,anon,authenticated;

-- Capture the exact old public output inside this transaction, including hidden numbered pages.
create temp table before_music on commit drop as
 select key, public.oathbound_music_v1(key) as payload from (
 select ''::text as key union select code from oathbound_music.releases
 union select slug from oathbound_music.releases where slug is not null) q;
do $seed$
declare org uuid; artist uuid; site uuid; rec jsonb; rid uuid;
begin
 if exists(select from tvtt_music.sites where hostname='music.oathboundband.com') then return; end if;
 select id into strict org from public.organizations where slug='oathbound' and status='active';
 select id into strict artist from public.artists where lower(trim(name))='oathbound'
   and (organization_id=org or organization_id is null);
 select id into site from public.websites where organization_id=org and
   (lower(canonical_domain)='music.oathboundband.com' or lower(rtrim(website_url,'/'))='https://music.oathboundband.com')
   order by id limit 1;
 if site is null then
   insert into public.websites(organization_id,name,slug,canonical_domain,website_url,website_type,publishing_scope,status,auto_match_events)
   values(org,'Oathbound Music','oathbound-music','music.oathboundband.com','https://music.oathboundband.com','artist','artist','active',false)
   returning id into site;
 end if;
 insert into public.website_artists(website_id,artist_id) values(site,artist) on conflict do nothing;
 insert into tvtt_music.sites(organization_id,website_id,hostname) values(org,site,'music.oathboundband.com');
 for rec in select value from jsonb_array_elements(oathbound_music.editor_snapshot()->'releases') loop
   insert into tvtt_music.releases(organization_id,artist_id,code,slug,content)
     values(org,artist,rec->>'code',rec->>'slug',(rec-'code'-'slug')||'{"featured":[]}'::jsonb) returning id into rid;
   insert into tvtt_music.destinations(organization_id,release_id,website_id,status)
     values(org,rid,site,'approved');
 end loop;
exception when no_data_found or too_many_rows then
 raise exception 'Expected one active Oathbound organization and one matching Oathbound artist. Check Artists and client ownership first. Nothing was migrated.';
end $seed$;

create or replace function tvtt_music.snapshot(org uuid)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object(
  'artists',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) order by a.name,a.id)
    from public.artists a where a.organization_id=org or (a.organization_id is null and exists(
      select from public.website_artists wa join tvtt_music.sites s using(website_id)
        where wa.artist_id=a.id and s.organization_id=org))),'[]'),
  'websites',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'name',w.name,'status',w.status,
    'host',s.hostname,'suggested',coalesce(w.canonical_domain,split_part(split_part(w.website_url,'://',2),'/',1)),
    'settings',s.settings,'artists',coalesce((select jsonb_agg(wa.artist_id order by wa.artist_id)
       from public.website_artists wa where wa.website_id=w.id),'[]')) order by w.name,w.id)
    from public.websites w left join tvtt_music.sites s on w.id=s.website_id and w.organization_id=s.organization_id
    where w.organization_id=org),'[]'),
  'releases',coalesce((select jsonb_agg(r.content || jsonb_build_object('id',r.id,'revision',r.revision,
    'artist_id',r.artist_id,'code',r.code,'slug',r.slug,'destinations',coalesce((
      select jsonb_agg(to_jsonb(d)-'organization_id'-'release_id' order by d.website_id)
        from tvtt_music.destinations d where d.release_id=r.id),'[]')) order by r.code desc,r.id)
    from tvtt_music.releases r where r.organization_id=org),'[]'),
  'sites',case when exists(select from tvtt_music.sites where organization_id=org and hostname='music.oathboundband.com')
    then public.oathbound_sites_v1() end)
$$;

create or replace function public.artist_music_v1(host text,route text default '')
returns jsonb language sql stable security definer set search_path='' as $$
with visible as (
 select r.code,r.slug,r.content as c,a.name as artist,o.slug as client_slug,
  case when d.inherit then (r.content->>'announce_at')::timestamptz else d.announce_at end as announce_at,
  case when d.inherit then (r.content->>'release_at')::timestamptz else d.release_at end as release_at
 from tvtt_music.sites s
 join public.websites w on w.id=s.website_id and w.organization_id=s.organization_id and w.status='active'
 join public.organizations o on o.id=s.organization_id and o.status='active'
 join tvtt_music.destinations d on d.website_id=w.id and d.status='approved'
 join tvtt_music.releases r on r.id=d.release_id
 join public.website_artists wa on wa.website_id=w.id and wa.artist_id=r.artist_id
 join public.artists a on a.id=r.artist_id and (a.organization_id=s.organization_id or a.organization_id is null)
 where s.hostname=lower(host) and r.content->>'enabled'='true'
), eligible as (
 select *,case when release_at<=now() then 'released' when announce_at<=now() then 'announced' else 'teaser' end as phase
 from visible
), pages as (
 select code,release_at,jsonb_build_object('code',code,'phase',phase) ||
 case when phase='teaser' then jsonb_build_object('message',c->>'teaser') else
   jsonb_build_object('title',c->>'title','kind',c->>'kind','cover',case when lower(host)<>'music.oathboundband.com' and client_slug='oathbound' and c->>'cover' like '/assets/%'
      then 'https://music.oathboundband.com/public'||(c->>'cover') else c->>'cover' end,
    'artist',case when lower(host)<>'music.oathboundband.com' or artist<>'Oathbound' then artist end,
    'featured',nullif(c->'featured','[]'::jsonb),
    'date',(release_at at time zone 'America/Los_Angeles')::date,'releaseAt',release_at,
    'message',case when phase='released' then c->>'description' else c->>'announcement' end,
    'slug',case when phase='released' then slug end,
    'links',case when phase='released' then c->'links' when c->>'presave' is not null
      then jsonb_build_object('Pre-save',c->>'presave') else '{}'::jsonb end) end ||
 case when route='' or phase='teaser' then '{}'::jsonb else
  jsonb_build_object('credits',case when phase='released' then c->>'credits' end,
    'tracks',coalesce((select jsonb_agg(jsonb_build_object('position',n,'title',t->>'title') ||
      case when phase='released' then jsonb_build_object('duration',t->>'duration','lyrics',t->>'lyrics',
        'meaning',t->>'meaning','listen',t->>'listen') else '{}'::jsonb end ||
      case when coalesce((t->>'video_at')::timestamptz,release_at)<=now() and t->>'youtube' is not null
        then jsonb_build_object('youtube',t->>'youtube','videoType',t->>'video_type') else '{}'::jsonb end order by n)
      from jsonb_array_elements(c->'tracks') with ordinality as ts(t,n)
      where phase='released' or (t->>'youtube' is not null and (t->>'video_at')::timestamptz<=now())),'[]')) end as data
 from eligible where (route='' and phase<>'teaser')
   or (route=code and (phase<>'teaser' or nullif(trim(c->>'teaser'),'') is not null))
   or (phase='released' and route=slug)
)
select coalesce(jsonb_agg(jsonb_strip_nulls(data) order by release_at desc,code desc),'[]') from pages;
$$;
create or replace function public.oathbound_music_v1(route text default '')
returns jsonb language sql stable security definer set search_path='' as $$
 select public.artist_music_v1('music.oathboundband.com',route)
$$;
create or replace function public.artist_site_v1(host text)
returns jsonb language sql stable security definer set search_path='' as $$
 select (case when s.hostname='music.oathboundband.com' then public.oathbound_sites_v1() else s.settings end)
   || jsonb_build_object('name',w.name,'host',s.hostname)
 from tvtt_music.sites s join public.websites w on w.id=s.website_id and w.organization_id=s.organization_id
 join public.organizations o on o.id=w.organization_id
 where s.hostname=lower(host) and o.status='active' and w.status='active';
$$;

create or replace function public.artist_editor_v1(client_id uuid,operation text default 'read',
 draft jsonb default null,previous jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 platform boolean:=coalesce(tvtt_private.is_platform_admin(),false);
 member_role text;
 publisher boolean;
 artist uuid; site uuid; rid uuid; item jsonb; old jsonb; saved jsonb;
 target text; domain_name text; section text; start_at timestamptz; live_at timestamptz;
begin
 select m.role into member_role from public.organization_memberships m
 where m.organization_id=client_id and m.user_id=auth.uid() and m.status='active';
 if not (platform or coalesce(member_role in ('owner','admin','editor'),false))
   or not exists(select from public.organizations o where o.id=client_id and o.status='active') then
   raise insufficient_privilege using message='Music access denied for this client.';
 end if;
 publisher:=platform or coalesce(member_role in ('owner','admin'),false);
 if operation='read' then return tvtt_music.snapshot(client_id); end if;
 if jsonb_typeof(draft) is distinct from 'object' then raise exception 'Missing fields.'; end if;
 -- Serialize only this client's saves. The revision check also detects stale browser tabs.
 perform pg_advisory_xact_lock(hashtextextended(client_id::text,42));
 if operation='sites' and platform then
   perform public.oathbound_editor_v1(client_id,'sites',draft,previous);
 elsif operation='website' and publisher then
   site:=(draft->>'website_id')::uuid;
   domain_name:=lower(trim(draft->>'host'));
   select value into old from jsonb_array_elements(tvtt_music.snapshot(client_id)->'websites')
     where value->>'id'=site::text;
   if old is null or old is distinct from previous then raise exception 'Website changed or inaccessible. Refresh first.'; end if;
   if old->>'host'='music.oathboundband.com' or domain_name='music.oathboundband.com' then
     raise exception 'Use the existing Oathbound website controls for this domain.';
   end if;
   if not platform and (old->>'host' is null or old->>'host' is distinct from domain_name or draft->>'link_artist' is not null)
     then raise exception 'A platform administrator must connect domains and artists.'; end if;
   if draft->>'link_artist' is not null then
     artist:=(draft->>'link_artist')::uuid;
     if not exists(select from public.artists where id=artist and organization_id=client_id)
       then raise exception 'Choose an artist owned by this client.'; end if;
     insert into public.website_artists(website_id,artist_id) values(site,artist) on conflict do nothing;
   end if;
   saved:=draft->'settings';
   if jsonb_typeof(saved) is distinct from 'object'
      or saved-array['music','tagline','credit','creditUrl','copyright']<>'{}'::jsonb
      or jsonb_typeof(saved->'music') is distinct from 'object'
      or (saved->'music')-array['header','footer','accent','logo','background','backgroundType']<>'{}'::jsonb
      or coalesce(saved#>>'{music,accent}','') !~ '^(#[a-fA-F0-9]{6})?$' then raise exception 'Invalid branding.'; end if;
   foreach section in array array['header','footer'] loop
     if jsonb_typeof(saved->'music'->section) is distinct from 'array' or jsonb_array_length(saved->'music'->section) not between 1 and 8
       then raise exception 'Each menu needs 1–8 links.'; end if;
     for item in select value from jsonb_array_elements(saved->'music'->section) loop
       if coalesce(length(trim(item->>'label')),0) not between 1 and 40 or coalesce(item->>'url','') !~ '^https://[^[:space:]]+$'
         or item-array['label','url']<>'{}'::jsonb then raise exception 'Check menu links.'; end if;
     end loop;
   end loop;
   foreach target in array array[saved->>'creditUrl',saved#>>'{music,logo}',saved#>>'{music,background}'] loop
     if coalesce(target,'') !~ '^(https://[^[:space:]]+)?$' then raise exception 'Use HTTPS links.';end if;
   end loop;
   insert into tvtt_music.sites(website_id,organization_id,hostname,settings) values(site,client_id,domain_name,saved)
   on conflict (website_id) do update set hostname=excluded.hostname,settings=excluded.settings
    where tvtt_music.sites.organization_id=client_id;
   if not found then raise exception 'This site belongs to a different organization.'; end if;
 elsif operation='release' then
   artist:=(draft->>'artist_id')::uuid;
   if not exists(select from public.artists a where a.id=artist and (a.organization_id=client_id or
       (a.organization_id is null and exists(select from public.website_artists wa join tvtt_music.sites s using(website_id)
          where wa.artist_id=artist and s.organization_id=client_id))))
      then raise exception 'Select a primary artist in this client.'; end if;
   if draft->>'id' is not null then
     rid:=(draft->>'id')::uuid;
     perform 1 from tvtt_music.releases r where r.id=rid and r.organization_id=client_id
       and r.artist_id=artist and r.code=draft->>'code' and r.revision=(previous->>'revision')::uuid for update;
     if not found then raise exception 'Release changed or inaccessible. Refresh before editing.'; end if;
     if not publisher and exists(select from tvtt_music.destinations d where d.release_id=rid and d.status='approved')
       then raise exception 'Only a publisher can edit approved releases.'; end if;
   else
     if previous is not null then raise exception 'Release identifier missing.'; end if;
     rid:=gen_random_uuid();
   end if;
   start_at:=(draft->>'announce_at')::timestamptz;
   live_at:=(draft->>'release_at')::timestamptz;
   if jsonb_typeof(draft->'tracks') is distinct from 'array' or jsonb_typeof(draft->'links') is distinct from 'object'
      or jsonb_typeof(draft->'enabled') is distinct from 'boolean' or nullif(trim(draft->>'kind'),'') is null
      or jsonb_typeof(draft->'featured') is distinct from 'array'
      or jsonb_typeof(draft->'destinations') is distinct from 'array'
      or (draft->>'enabled'='true' and jsonb_array_length(draft->'destinations')=0)
      or (start_at is not null and (live_at is null or start_at>live_at))
      or (live_at is not null and (nullif(trim(draft->>'title'),'') is null or draft->>'slug' is null))
      then raise exception 'Check release fields and schedule.'; end if;
   for item in select value from jsonb_array_elements(draft->'featured') loop
     if jsonb_typeof(item)<>'string' then raise exception 'Use artist names for featured credits.'; end if;
   end loop;
   for item in select value from jsonb_array_elements(draft->'tracks') loop
     if nullif(trim(item->>'title'),'') is null or (item->>'youtube') !~ '^[A-Za-z0-9_-]{11}$'
       then raise exception 'Check song titles and video IDs.'; end if;
     perform (item->>'video_at')::timestamptz;
   end loop;
   if draft->>'cover' like '/assets/%' and not exists(select from tvtt_music.sites where organization_id=client_id and hostname='music.oathboundband.com') then
      raise exception 'Use an HTTPS cover URL for this client.'; end if;
   if draft->>'cover' is not null and draft->>'cover' !~ '^(https://[^[:space:]]+|/assets/[a-zA-Z0-9_.-]+)$'
      then raise exception 'Invalid artwork link.'; end if;
   for target in select value from jsonb_each_text(draft->'links') union all
      select draft->>'presave' where draft->>'presave' is not null union all
      select value->>'listen' from jsonb_array_elements(draft->'tracks') where value->>'listen' is not null loop
     if coalesce(target,'') !~ '^https://[^[:space:]]+$' then raise exception 'Use HTTPS listening links.'; end if;
   end loop;
   saved:=draft-array['id','artist_id','revision','code','slug','destinations'];
   insert into tvtt_music.releases(id,organization_id,artist_id,code,slug,content)
      values(rid,client_id,artist,draft->>'code',draft->>'slug',saved)
   on conflict(id) do update set content=excluded.content,slug=excluded.slug,revision=gen_random_uuid()
      where tvtt_music.releases.organization_id=client_id and tvtt_music.releases.artist_id=artist;
   if not found then raise exception 'Cannot edit this release.'; end if;
   -- Update only the destination associations for this release.
   delete from tvtt_music.destinations where release_id=rid and organization_id=client_id;
   for item in select value from jsonb_array_elements(draft->'destinations') loop
     site:=(item->>'website_id')::uuid;
     if not publisher and item->>'status' not in ('draft','pending') then raise exception 'Approval requires a publisher.';end if;
     if not exists(select from tvtt_music.sites s join public.websites w on w.id=s.website_id
        join public.website_artists wa on wa.website_id=w.id
        where s.website_id=site and w.organization_id=client_id and s.organization_id=client_id and wa.artist_id=artist)
        then raise exception 'Destination is not linked to this artist and client.'; end if;
     if exists(select from tvtt_music.destinations d join tvtt_music.releases r on r.id=d.release_id
       where d.website_id=site and (r.code=draft->>'code' or r.slug=draft->>'slug')) then
       raise exception 'This website already uses the number or page name. Choose a different path or destination.';
     end if;
     if not coalesce((item->>'inherit')::boolean,true) then
       start_at:=(item->>'announce_at')::timestamptz;
       live_at:=(item->>'release_at')::timestamptz;
     else
       start_at:=(draft->>'announce_at')::timestamptz;
       live_at:=(draft->>'release_at')::timestamptz;
     end if;
     if live_at is not null and (nullif(trim(draft->>'title'),'') is null or draft->>'slug' is null)
       then raise exception 'Scheduled destinations need a title and page name.'; end if;
     if item->>'status'='approved' and draft->>'enabled'='true' and live_at is null and nullif(trim(draft->>'teaser'),'') is null
       then raise exception 'Set a release date or teaser before publishing.'; end if;
     insert into tvtt_music.destinations(organization_id,release_id,website_id,status,inherit,announce_at,release_at)
       values(client_id,rid,site,item->>'status',coalesce((item->>'inherit')::boolean,true),
         (item->>'announce_at')::timestamptz,(item->>'release_at')::timestamptz);
   end loop;
 else raise exception 'Unsupported action or permission denied.'; end if;
 return tvtt_music.snapshot(client_id);
end $$;

revoke all on all functions in schema tvtt_music from public,anon,authenticated;
revoke all on function public.artist_editor_v1(uuid,text,jsonb,jsonb) from public,anon;
grant execute on function public.artist_editor_v1(uuid,text,jsonb,jsonb) to authenticated;
-- Retire the old writer so a cached editor cannot write to the archived catalog.
revoke execute on function public.oathbound_editor_v1(uuid,text,jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.artist_music_v1(text,text),public.artist_site_v1(text) from public;
grant execute on function public.artist_music_v1(text,text),public.artist_site_v1(text),public.oathbound_music_v1(text) to anon,authenticated;

do $verify$
begin
 if exists(select from before_music where payload is distinct from public.oathbound_music_v1(key))
 then raise exception 'Public Oathbound data differs. Migration cancelled.'; end if;
end $verify$;
-- New clients have a separate public media bucket. Existing Oathbound artwork stays where it is.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values('tvtt-artist-public','tvtt-artist-public',true,52428800,
 array['image/jpeg','image/png','image/webp','video/mp4','video/webm']) on conflict(id) do nothing;
do $uploads$
begin
 if not exists(select from storage.buckets where id='tvtt-artist-public' and public and name=id and file_size_limit=52428800
    and allowed_mime_types=array['image/jpeg','image/png','image/webp','video/mp4','video/webm'])
 then raise exception 'Conflicting media bucket. No changes applied.'; end if;
 if not exists(select from pg_policies where schemaname='storage' and tablename='objects' and policyname='tvtt_artist_music_upload') then
   create policy tvtt_artist_music_upload on storage.objects for insert to authenticated
    with check(bucket_id='tvtt-artist-public' and (select tvtt_private.is_platform_admin())
     and name ~ '^[a-f0-9-]{36}/[a-f0-9-]{36}[.](jpg|png|webp|mp4|webm)$');
 end if;
end $uploads$;
notify pgrst,'reload schema';
commit;
select exists(select from tvtt_music.sites where hostname='music.oathboundband.com') as site_connected,
 not has_function_privilege('anon','public.artist_editor_v1(uuid,text,jsonb,jsonb)','execute') as anonymous_editor_blocked,
 (select count(*) from tvtt_music.destinations d join tvtt_music.sites s using(website_id)
  where s.hostname='music.oathboundband.com') as oathbound_releases;
