-- Proposal only. Validate in a staging project before applying to TVTT Core.
-- Save the full event draft atomically. Every write targets an administrator-maintained table.
-- Storage uploads begin only after a committed private Media row and attachment exist.

begin;

create table tvtt_private.event_workspace_requests (
  request_id uuid primary key,
  event_id uuid not null,
  actor_id uuid not null,
  draft_digest text not null,
  saved_at timestamptz not null default now()
);
-- The save function and this table share the migration owner. Its definer
-- context can record receipts under ordinary RLS, with no caller policies.
alter table tvtt_private.event_workspace_requests enable row level security;
revoke all on table tvtt_private.event_workspace_requests from PUBLIC, anon, authenticated;

create function tvtt_private.write_event_workspace_row(target_table text, target_event uuid, row_data jsonb)
returns void language plpgsql security invoker set search_path = ''
as $function$
declare
  identity_column text;
  allowed text[];
  event_scoped boolean;
  insert_only boolean;
  row_id uuid;
  exists_row boolean;
  columns text;
  updates text;
  predicate text;
begin
  select row_type.key, row_type.allowed, row_type.scoped, row_type.create_only
    into identity_column, allowed, event_scoped, insert_only
  from (values
    ('events', 'id', array['organization_id', 'venue_id', 'name', 'slug', 'event_type', 'event_date', 'doors_time', 'show_time', 'end_date', 'end_time', 'timezone', 'short_description', 'description', 'age_restriction', 'age_restriction_notes', 'status', 'confirmed_at', 'announcement_at', 'cancellation_message', 'verification_status', 'last_verified_at', 'admission_type', 'ticket_status', 'tickets_on_sale_at', 'advance_price', 'door_price', 'currency_code', 'ticket_price_notes', 'info_url', 'facebook_event_url', 'display_mode', 'seo_title', 'seo_description', 'publication_status', 'original_event_date', 'is_rescheduled', 'updated_by'], false, false),
    ('artists', 'id', array['name', 'slug', 'artist_type', 'city', 'region'], false, true),
    ('venues', 'id', array['name', 'slug', 'city', 'region', 'timezone', 'default_age_policy'], false, true),
    ('sources', 'id', array['organization_id', 'title', 'url', 'source_type', 'reliability', 'notes', 'created_by'], false, true),
    ('assets', 'id', array['organization_id', 'title', 'asset_type', 'file_name', 'mime_type', 'file_size_bytes', 'storage_bucket', 'storage_path', 'status', 'publication_status', 'created_by'], false, true),
    ('event_artists', 'artist_id', array['role', 'billing_order', 'performance_order', 'set_start_at', 'set_end_at', 'appearance_status', 'announcement_at'], true, false),
    ('event_promoters', 'promoter_id', array['role', 'display_order'], true, false),
    ('event_tours', 'tour_id', array['is_primary'], true, false),
    ('event_genres', 'genre_id', array[]::text[], true, false),
    ('event_assets', 'asset_id', array['usage_role', 'is_primary', 'display_order'], true, false),
    ('ticket_links', 'id', array['provider', 'url', 'label', 'ticket_type', 'status', 'price', 'currency_code', 'sale_start_at', 'sale_end_at', 'is_primary', 'is_public', 'display_order'], true, false),
    ('event_publications', 'website_id', array['status', 'publish_at', 'unpublish_at', 'title_override', 'short_description_override', 'description_override', 'seo_title_override', 'seo_description_override', 'slug_override', 'ticket_label_override', 'primary_asset_id', 'display_mode_override', 'is_featured', 'display_order', 'approved_at', 'approved_by', 'created_by', 'updated_by'], true, false),
    ('internal_notes', 'id', array['organization_id', 'note_type', 'title', 'body', 'is_pinned', 'created_by', 'updated_by'], true, false),
    ('verification_records', 'id', array['organization_id', 'source_id', 'field_name', 'previous_value', 'observed_value', 'result', 'notes', 'resolution_notes', 'checked_by'], true, false)
  ) as row_type(table_name, key, allowed, scoped, create_only)
  where row_type.table_name = target_table;
  if identity_column is null or jsonb_typeof(row_data) is distinct from 'object' then
    raise exception 'Invalid event editor row' using errcode = '22023';
  end if;
  row_id := (row_data ->> identity_column)::uuid;
  if row_id is null or exists (
    select 1 from jsonb_object_keys(row_data) as fields(name)
    where fields.name <> identity_column and fields.name <> all(allowed)
  ) then
    raise exception 'Unsupported event editor fields' using errcode = '22023';
  end if;

  predicate := format('t.%I = $2', identity_column);
  if event_scoped then
    row_data := row_data || jsonb_build_object('event_id', target_event);
    predicate := predicate || ' and t.event_id = $3';
  else
    -- Referencing the parameter keeps the SQL invocation uniform.
    predicate := predicate || ' and $3 is not null';
  end if;
  execute format('select true from public.%I t where %s for update', target_table, predicate)
    into exists_row using row_data, row_id, target_event;
  if exists_row and insert_only then
    raise exception 'That draft record already exists. Reload before retrying.' using errcode = '23505';
  end if;

  if exists_row then
    select string_agg(format('%I = proposed.%I', field, field), ', ' order by field) into updates
      from jsonb_object_keys(row_data) as keys(field)
      where field <> identity_column and (not event_scoped or field <> 'event_id');
    if updates is not null then
      execute format('update public.%I t set %s from jsonb_populate_record(null::public.%I, $1) proposed where %s',
        target_table, updates, target_table, predicate) using row_data, row_id, target_event;
    end if;
  else
    select string_agg(format('%I', field), ', ' order by field) into columns from jsonb_object_keys(row_data) as keys(field);
    execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1)',
      target_table, columns, columns, target_table) using row_data;
  end if;
end;
$function$;
revoke all on function tvtt_private.write_event_workspace_row(text,uuid,jsonb) from public, anon, authenticated;

create function public.event_workspace_snapshot(target_event_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $function$
declare snapshot jsonb;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'event', to_jsonb(e),
    'lineup', coalesce((select jsonb_agg(to_jsonb(r) order by r.artist_id) from public.event_artists r where r.event_id = e.id), '[]'::jsonb),
    'tickets', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from public.ticket_links r where r.event_id = e.id), '[]'::jsonb),
    'promoters', coalesce((select jsonb_agg(to_jsonb(r) order by r.promoter_id) from public.event_promoters r where r.event_id = e.id), '[]'::jsonb),
    'tours', coalesce((select jsonb_agg(to_jsonb(r) order by r.tour_id) from public.event_tours r where r.event_id = e.id), '[]'::jsonb),
    'genres', coalesce((select jsonb_agg(to_jsonb(r) order by r.genre_id) from public.event_genres r where r.event_id = e.id), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(to_jsonb(r) order by r.asset_id) from public.event_assets r where r.event_id = e.id), '[]'::jsonb),
    'publications', coalesce((select jsonb_agg(to_jsonb(r) order by r.website_id) from public.event_publications r where r.event_id = e.id), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from public.internal_notes r where r.event_id = e.id), '[]'::jsonb),
    'research', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from public.verification_records r where r.event_id = e.id), '[]'::jsonb)
  ) into snapshot from public.events e where e.id = target_event_id;
  if snapshot is null then return null; end if;
  return snapshot || jsonb_build_object('revision', md5(snapshot::text));
end;
$function$;
revoke all on function public.event_workspace_snapshot(uuid) from public, anon, authenticated;
grant execute on function public.event_workspace_snapshot(uuid) to authenticated;

create function public.save_event_workspace(target_event_id uuid, expected_revision text, request_id uuid, draft jsonb)
returns uuid language plpgsql security definer set search_path = ''
as $function$
declare
  previous public.events%rowtype;
  scalar jsonb;
  row_data jsonb;
  group_info record;
  removed uuid;
  organization uuid;
  actor uuid;
  profile_id uuid;
  current_status text;
  file_extension text;
  replay tvtt_private.event_workspace_requests%rowtype;
  digest text;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if target_event_id is null or request_id is null or jsonb_typeof(draft) is distinct from 'object'
      or jsonb_typeof(draft -> 'event') is distinct from 'object' then
    raise exception 'A valid event draft and save request are required' using errcode = '22023';
  end if;
  actor := auth.uid();
  digest := md5(draft::text);
  perform pg_advisory_xact_lock(hashtextextended(target_event_id::text, 0));
  select * into replay from tvtt_private.event_workspace_requests r where r.request_id = save_event_workspace.request_id;
  if found then
    if replay.event_id <> target_event_id or replay.actor_id <> actor or replay.draft_digest <> digest then
      raise exception 'Save request does not match the original draft' using errcode = '22023';
    end if;
    return target_event_id;
  end if;

  select * into previous from public.events where id = target_event_id for update;
  if (previous.id is not null or expected_revision is not null) and
     (previous.id is null or expected_revision is null or
      (public.event_workspace_snapshot(target_event_id) ->> 'revision') is distinct from expected_revision) then
    raise exception 'The event or one of its related records changed. Reload before saving.' using errcode = '40001';
  end if;

  select id into profile_id from public.profiles where id = actor;
  scalar := ((draft -> 'event') - array['confirmed_at', 'last_verified_at', 'original_event_date', 'is_rescheduled'])
    || jsonb_build_object('id', target_event_id, 'updated_by', profile_id);
  if previous.id is null then
    scalar := scalar || jsonb_build_object('publication_status', 'private');
  end if;
  organization := case when scalar ? 'organization_id' then (scalar ->> 'organization_id')::uuid else previous.organization_id end;
  current_status := coalesce(scalar ->> 'status', previous.status, 'pending');
  if current_status = 'active' and previous.status is distinct from 'active' and previous.confirmed_at is null then
    scalar := scalar || jsonb_build_object('confirmed_at', statement_timestamp());
  end if;
  if scalar ->> 'verification_status' in ('verified', 'verified_with_note')
      and scalar ->> 'verification_status' is distinct from previous.verification_status then
    scalar := scalar || jsonb_build_object('last_verified_at', statement_timestamp());
  end if;
  if previous.event_date is not null and scalar ->> 'event_date' is not null and
      (scalar ->> 'event_date')::date is distinct from previous.event_date then
    scalar := scalar || jsonb_build_object('original_event_date', coalesce(previous.original_event_date, previous.event_date), 'is_rescheduled', true);
  end if;

  for row_data in select value from jsonb_array_elements(coalesce(draft -> 'new_artists', '[]')) loop
    perform tvtt_private.write_event_workspace_row('artists', target_event_id, row_data);
  end loop;
  for row_data in select value from jsonb_array_elements(coalesce(draft -> 'new_venues', '[]')) loop
    perform tvtt_private.write_event_workspace_row('venues', target_event_id, row_data);
  end loop;
  perform tvtt_private.write_event_workspace_row('events', target_event_id, scalar);

  for row_data in select value from jsonb_array_elements(coalesce(draft -> 'new_sources', '[]')) loop
    perform tvtt_private.write_event_workspace_row('sources', target_event_id,
      row_data || jsonb_build_object('organization_id', organization, 'created_by', profile_id));
  end loop;
  for row_data in select value from jsonb_array_elements(coalesce(draft -> 'uploads', '[]')) loop
    file_extension := case row_data ->> 'mime_type' when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
      when 'image/webp' then 'webp' when 'image/gif' then 'gif' when 'application/pdf' then 'pdf' end;
    if file_extension is null or coalesce((row_data ->> 'file_size_bytes')::bigint, 0) <= 0 then
      raise exception 'Unsupported promotional upload' using errcode = '22023';
    end if;
    if not exists (select 1 from jsonb_array_elements(coalesce(draft -> 'media', '[]')) item
        where item ->> 'asset_id' = row_data ->> 'id') then
      raise exception 'Attach each upload to the event draft' using errcode = '22023';
    end if;
    perform tvtt_private.write_event_workspace_row('assets', target_event_id, row_data || jsonb_build_object(
      'organization_id', organization, 'storage_bucket', 'private-media',
      'storage_path', format('control-room/event-drafts/%s/%s.%s', target_event_id, (row_data ->> 'id')::uuid, file_extension),
      'status', 'needed', 'publication_status', 'private', 'created_by', profile_id));
  end loop;

  for group_info in select * from (values
    ('lineup', 'event_artists', true),
    ('tickets', 'ticket_links', false),
    ('promoters', 'event_promoters', true),
    ('tours', 'event_tours', true),
    ('genres', 'event_genres', true),
    ('media', 'event_assets', true),
    ('publications', 'event_publications', false),
    ('notes', 'internal_notes', false),
    ('research', 'verification_records', false)
  ) as groups(section, table_name, detached) loop
    if group_info.detached then
      for removed in select value::uuid from jsonb_array_elements_text(coalesce(draft -> 'detach' -> group_info.section, '[]')) loop
        perform public.detach_record_relationship(group_info.table_name, target_event_id, removed);
      end loop;
    end if;
    -- Clear current primaries first so a swap succeeds under the partial unique indexes.
    if group_info.section = 'tickets' and exists (
      select 1 from jsonb_array_elements(coalesce(draft -> 'tickets', '[]')) as item
      where item ->> 'is_primary' = 'true'
    ) then
      update public.ticket_links set is_primary = false where event_id = target_event_id and is_primary;
    elsif group_info.section = 'tours' and exists (
      select 1 from jsonb_array_elements(coalesce(draft -> 'tours', '[]')) as item
      where item ->> 'is_primary' = 'true'
    ) then
      update public.event_tours set is_primary = false where event_id = target_event_id and is_primary;
    elsif group_info.section = 'media' then
      update public.event_assets link set is_primary = false
      where link.event_id = target_event_id and link.is_primary and exists (
        select 1 from jsonb_array_elements(coalesce(draft -> 'media', '[]')) as item
        where item ->> 'is_primary' = 'true' and coalesce(item ->> 'usage_role', 'general') = link.usage_role
      );
    end if;
    for row_data in select value from jsonb_array_elements(coalesce(draft -> group_info.section, '[]')) loop
      if group_info.section = 'publications' then
        row_data := row_data - array['approved_at', 'approved_by', 'created_by'];
        select status into current_status from public.event_publications
          where event_id = target_event_id and website_id = (row_data ->> 'website_id')::uuid;
        if not found then
          row_data := row_data || jsonb_build_object('status', 'draft', 'created_by', profile_id);
        elsif row_data ->> 'status' = 'approved' and current_status is distinct from 'approved' then
          row_data := row_data || jsonb_build_object('approved_at', statement_timestamp(), 'approved_by', profile_id);
        end if;
        row_data := row_data || jsonb_build_object('updated_by', profile_id);
        if row_data ->> 'primary_asset_id' is not null and not exists (
          select 1 from public.event_assets where event_id = target_event_id and asset_id = (row_data ->> 'primary_asset_id')::uuid
        ) then raise exception 'Choose media attached to this event' using errcode = '22023'; end if;
      elsif group_info.section = 'notes' then
        row_data := row_data - array['organization_id', 'created_by'];
        if not exists (select 1 from public.internal_notes where event_id = target_event_id and id = (row_data ->> 'id')::uuid) then
          row_data := row_data || jsonb_build_object('organization_id', organization, 'created_by', profile_id);
        end if;
        row_data := row_data || jsonb_build_object('updated_by', profile_id);
      elsif group_info.section = 'research' then
        row_data := row_data - array['organization_id', 'checked_by'];
        if not exists (select 1 from public.verification_records where event_id = target_event_id and id = (row_data ->> 'id')::uuid) then
          row_data := row_data || jsonb_build_object('organization_id', organization, 'checked_by', profile_id);
        end if;
      end if;
      perform tvtt_private.write_event_workspace_row(group_info.table_name, target_event_id, row_data);
    end loop;
  end loop;

  if (draft ->> 'match_websites')::boolean is true then
    perform public.sync_event_publications(target_event_id);
  end if;
  insert into tvtt_private.event_workspace_requests values (request_id, target_event_id, actor, digest, now());
  return target_event_id;
end;
$function$;

revoke all on function public.save_event_workspace(uuid,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.save_event_workspace(uuid,text,uuid,jsonb) to authenticated;
notify pgrst, 'reload schema';

commit;

-- Expected: false, true, false, false.
select has_function_privilege('anon','public.save_event_workspace(uuid,text,uuid,jsonb)','execute') as anonymous_save,
       has_function_privilege('authenticated','public.save_event_workspace(uuid,text,uuid,jsonb)','execute') as authenticated_save,
       has_function_privilege('authenticated','tvtt_private.write_event_workspace_row(text,uuid,jsonb)','execute') as direct_write_helper,
       has_table_privilege('authenticated','public.event_assets','DELETE') as broad_asset_unlink;

-- Expected: RLS enabled, no FORCE, same owner, zero policies and no direct grants.
select c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced,
       c.relowner = p.proowner as same_owner,
       (select count(*) from pg_policy where polrelid = c.oid) as receipt_policies,
       not exists (
         select 1 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
         where acl.grantee = 0
       ) as no_public_acl,
       not exists (
         select 1 from unnest(array['anon','authenticated']) as app(role_name)
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as perm(privilege)
         where has_table_privilege(app.role_name, c.oid, perm.privilege)
       ) as no_direct_app_privileges
from pg_class c, pg_proc p
where c.oid = 'tvtt_private.event_workspace_requests'::regclass
  and p.oid = 'public.save_event_workspace(uuid,text,uuid,jsonb)'::regprocedure;

-- Also test admin/non-admin role checks, an invalid child rollback, retry with the same request ID,
-- stale snapshot rejection, website drafts, and preserving the original date on reschedule.
