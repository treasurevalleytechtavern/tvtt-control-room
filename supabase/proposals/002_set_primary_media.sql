-- Proposal only. Review and test in staging before applying.
-- Purpose: atomically select or clear the primary asset for one record and usage role.
-- The parent is locked and the existing uniqueness constraint remains authoritative.
-- A null selected_asset_id explicitly clears the primary without unlinking any asset.

begin;

create function public.set_record_primary_asset(
  relationship text, parent_id uuid, target_usage_role text, selected_asset_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  parent_table text;
  parent_column text;
  locked_id uuid;
  selected boolean;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  select relation_info.parent, relation_info.parent_key into parent_table, parent_column
  from (values ('event_assets','events','event_id'), ('artist_assets','artists','artist_id'),
    ('venue_assets','venues','venue_id'), ('tour_assets','tours','tour_id'))
    as relation_info(relation_name,parent,parent_key)
  where relation_info.relation_name = relationship;
  if parent_table is null or parent_id is null or nullif(btrim(target_usage_role),'') is null then
    raise exception 'Provide a supported relationship, parent and role' using errcode = '22023';
  end if;

  execute format('select id from public.%I where id = $1 for update', parent_table)
    into locked_id using parent_id;
  if locked_id is null then
    raise exception 'Record was not found' using errcode = 'P0002';
  end if;
  if selected_asset_id is not null then
    execute format('select true from public.%I where %I = $1 and asset_id = $2 and usage_role = $3 for update',
      relationship, parent_column) into selected using parent_id, selected_asset_id, target_usage_role;
    if selected is distinct from true then
      raise exception 'Select a linked asset with this usage role' using errcode = '22023';
    end if;
  end if;
  execute format('update public.%I set is_primary = false where %I = $1 and usage_role = $2 and is_primary',
    relationship, parent_column) using parent_id, target_usage_role;
  if selected_asset_id is not null then
    execute format('update public.%I set is_primary = true where %I = $1 and usage_role = $2 and asset_id = $3',
      relationship, parent_column) using parent_id, target_usage_role, selected_asset_id;
  end if;
end;
$function$;

revoke all on function public.set_record_primary_asset(text,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.set_record_primary_asset(text,uuid,text,uuid) to authenticated;

commit;

-- Expected: false, true.
select
  has_function_privilege('anon','public.set_record_primary_asset(text,uuid,text,uuid)','EXECUTE') as anon_can_call,
  has_function_privilege('authenticated','public.set_record_primary_asset(text,uuid,text,uuid)','EXECUTE') as auth_can_call;
-- For two linked staging assets with the same role, swap the primary and count exactly one.
-- Try an asset from a different parent. Verify the previous primary is unchanged.
-- Concurrent swaps must leave one primary for that role without changing other roles.
