-- Proposal only. Review and test in staging before applying.
-- Purpose: remove one named relationship without granting DELETE on its tables.
-- The operation never deletes either parent record or an underlying Storage file.
-- Existing audit triggers record removals on relations that already have audit coverage.

begin;

create function public.detach_record_relationship(
  relationship text, parent_id uuid, related_id uuid
) returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  target_table text;
  parent_column text;
  related_column text;
  deleted bigint;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  select relationship_type.table_name, relationship_type.parent_key, relationship_type.related_key
    into target_table, parent_column, related_column
  from (values
    ('event_assets', 'event_id', 'asset_id'),
    ('artist_assets', 'artist_id', 'asset_id'),
    ('venue_assets', 'venue_id', 'asset_id'),
    ('tour_assets', 'tour_id', 'asset_id'),
    ('event_artists', 'event_id', 'artist_id'),
    ('event_genres', 'event_id', 'genre_id'),
    ('event_promoters', 'event_id', 'promoter_id'),
    ('event_tours', 'event_id', 'tour_id'),
    ('artist_genres', 'artist_id', 'genre_id'),
    ('website_artists', 'website_id', 'artist_id'),
    ('website_venues', 'website_id', 'venue_id'),
    ('website_promoters', 'website_id', 'promoter_id')
  ) as relationship_type(table_name, parent_key, related_key)
  where relationship_type.table_name = relationship;

  if target_table is null or parent_id is null or related_id is null then
    raise exception 'A supported relationship and both record IDs are required' using errcode = '22023';
  end if;

  execute format('delete from public.%I where %I = $1 and %I = $2', target_table, parent_column, related_column)
    using parent_id, related_id;
  get diagnostics deleted = row_count;
  return deleted = 1;
end;
$function$;

revoke all on function public.detach_record_relationship(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.detach_record_relationship(text, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';

commit;

-- Expected values: false, true, false.
select
  has_function_privilege('anon', 'public.detach_record_relationship(text,uuid,uuid)', 'EXECUTE') as anon_can_call,
  has_function_privilege('authenticated', 'public.detach_record_relationship(text,uuid,uuid)', 'EXECUTE') as auth_can_call,
  has_table_privilege('authenticated', 'public.event_assets', 'DELETE') as broad_delete;
-- With a staging administrator, detach one of two events using the same asset.
-- Verify one association remains, the asset row and file still exist, and a retry returns false.
-- With a staging non-admin, verify SQLSTATE 42501 and no change.
