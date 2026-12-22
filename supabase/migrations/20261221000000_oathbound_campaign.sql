-- Oathbound campaign settings live in tours.theme_settings.oathboundCampaign.
-- Additive migration. Does not update any tours, shows, publishing choices or existing feeds.
begin;
set local lock_timeout = '5s';

-- Public promotional artwork only. No client overwrite or delete permission is added.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('oathbound-campaigns','oathbound-campaigns',true,52428800,
 array['image/jpeg','image/png','image/webp','video/mp4','video/webm'])
on conflict (id) do nothing;
do $check$
begin
 if not exists(select from storage.buckets where id='oathbound-campaigns' and public and name=id
  and file_size_limit=52428800 and allowed_mime_types=array['image/jpeg','image/png','image/webp','video/mp4','video/webm'])
 then raise exception 'An incompatible campaign bucket exists. No changes applied.'; end if;
end $check$;

drop policy if exists oathbound_campaign_admin_upload on storage.objects;
create policy oathbound_campaign_admin_upload on storage.objects for insert to authenticated
with check (bucket_id='oathbound-campaigns' and (select tvtt_private.is_platform_admin())
 and name ~ '^art/[a-f0-9-]{36}[.](jpg|png|webp|mp4|webm)$');

-- A single public result, limited to one organization and approved, announced tours.
-- Schedules are UTC instants from the editor. End is exclusive. Invalid windows fail closed.
create or replace function public.oathbound_campaign_v1()
returns jsonb language plpgsql stable security definer set search_path = '' as $campaign$
declare
 r record;
 c jsonb;
 starts timestamptz;
 ends timestamptz;
begin
 for r in
  select t.slug,t.name,t.page_title,t.page_subtitle,t.page_description,t.seo_title,t.seo_description,
         t.logo_url,t.theme_settings->'oathboundCampaign' as settings
  from public.tours t
  join public.organizations o on o.id=t.organization_id and o.slug='oathbound' and o.status='active'
  join public.websites w on w.organization_id=o.id and w.slug='oathbound' and w.status='active'
  where t.status='active' and t.publication_status='approved'
    and (t.announcement_at is null or t.announcement_at<=now())
    and t.theme_settings#>'{oathboundCampaign,enabled}'='true'::jsonb
  order by case when t.theme_settings#>>'{oathboundCampaign,priority}' ~ '^[0-9]{1,3}$'
           then (t.theme_settings#>>'{oathboundCampaign,priority}')::integer else 0 end desc,
           t.updated_at desc nulls last,t.id
 loop
  c:=r.settings;
  if not coalesce(c->>'startsAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
     and c->>'endsAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$',false)
  then continue; end if;
  begin
   starts:=(c->>'startsAt')::timestamptz;
   ends:=(c->>'endsAt')::timestamptz;
  exception when data_exception then continue;
  end;
  if now()<starts or now()>=ends then continue; end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'id',r.slug,'name',r.name,'startsAt',starts,'endsAt',ends,
    'theme',c->>'theme','accent',c->>'accent','accent2',c->>'accent2',
    'button',c->>'button','glow',c->>'glow','logoUrl',r.logo_url,
    'backgroundType',c->>'backgroundType','backgroundUrl',c->>'backgroundUrl',
    'eyebrow',c->>'eyebrow','pageTitle',r.page_title,'pageSubtitle',r.page_subtitle,
    'pageCopy',r.page_description,'showsHeading',c->>'showsHeading',
    'documentTitle',r.seo_title,'seoDescription',r.seo_description));
 end loop;
 return null;
end $campaign$;
revoke all on function public.oathbound_campaign_v1() from public;
grant execute on function public.oathbound_campaign_v1() to anon, authenticated;
notify pgrst, 'reload schema';
set local role anon;
select 'ready' as campaign_setup,coalesce(public.oathbound_campaign_v1()->>'name','Default Oathbound') as current_appearance;
reset role;
commit;
