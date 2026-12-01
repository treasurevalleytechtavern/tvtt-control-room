-- Proposal only. Apply only with a reviewed trusted worker that implements the protocol below.
-- Purpose: keep file replacement and permanent deletion retryable across Postgres and Storage.
-- Queue rows preserve old object paths after an asset is deleted. No user is granted direct queue
-- writes, table DELETE or Storage credentials. Only a platform admin can request a job.
-- A worker must verify the same permissions, expected asset version, and full impact when it runs.

begin;

create table public.asset_file_jobs (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null,
  action text not null check (action in ('replace', 'delete', 'publish', 'make_private')),
  status text not null default 'queued' check (status in ('queued', 'running', 'cleanup', 'succeeded', 'failed')),
  expected_updated_at timestamptz not null,
  expected_associations bigint not null check (expected_associations >= 0),
  original_bucket text,
  original_path text,
  staged_private_path text,
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  last_error text,
  check ((action = 'replace') = (staged_private_path is not null))
);

create unique index asset_file_jobs_one_open
  on public.asset_file_jobs (asset_id) where status in ('queued', 'running', 'cleanup');

alter table public.asset_file_jobs enable row level security;
revoke all on public.asset_file_jobs from public, anon, authenticated;
grant select on public.asset_file_jobs to authenticated;
create policy asset_file_jobs_admin_read on public.asset_file_jobs for select to authenticated
  using ((select tvtt_private.is_platform_admin()));
grant select, insert, update on public.asset_file_jobs to service_role;

create function tvtt_private.asset_reference_count(target_asset uuid) returns bigint
language sql stable security invoker set search_path = ''
as $function$
  select (select count(*) from public.event_assets where asset_id = target_asset)
       + (select count(*) from public.artist_assets where asset_id = target_asset)
       + (select count(*) from public.venue_assets where asset_id = target_asset)
       + (select count(*) from public.tour_assets where asset_id = target_asset)
       + (select count(*) from public.event_publications where primary_asset_id = target_asset)
       + (select count(*) from public.internal_notes where asset_id = target_asset)
       + (select count(*) from public.tasks where asset_id = target_asset);
$function$;
revoke all on function tvtt_private.asset_reference_count(uuid) from public, anon, authenticated;
grant execute on function tvtt_private.asset_reference_count(uuid) to service_role;

create function public.request_asset_file_job(
  target_asset uuid, requested_action text, expected_version timestamptz,
  reviewed_associations bigint, replacement_path text default null
) returns uuid
language plpgsql security definer set search_path = ''
as $function$
declare
  asset public.assets%rowtype;
  association_count bigint;
  job_id uuid;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  select * into asset from public.assets where id = target_asset for update;
  if not found then
    raise exception 'Asset not found' using errcode = 'P0002';
  end if;
  association_count := tvtt_private.asset_reference_count(target_asset);
  if asset.updated_at is distinct from expected_version or association_count is distinct from reviewed_associations then
    raise exception 'Reload the asset and review the current references' using errcode = '40001';
  end if;
  if requested_action = 'delete' and (association_count > 0 or asset.status <> 'archived') then
    raise exception 'Archive the asset and remove its associations before permanent deletion' using errcode = '22023';
  end if;
  if requested_action = 'replace' and
    (replacement_path is null or replacement_path !~ '^control-room/[0-9a-f-]{36}\.(jpg|png|webp|gif|pdf)$'
      or replacement_path = asset.storage_path) then
    raise exception 'Stage the replacement under a new private path' using errcode = '22023';
  end if;
  insert into public.asset_file_jobs (
    asset_id, action, expected_updated_at, expected_associations, original_bucket,
    original_path, staged_private_path, requested_by
  ) values (asset.id, requested_action, expected_version, association_count, asset.storage_bucket,
    asset.storage_path, replacement_path, auth.uid()) returning id into job_id;
  return job_id;
end;
$function$;

revoke all on function public.request_asset_file_job(uuid,text,timestamptz,bigint,text) from public, anon, authenticated;
grant execute on function public.request_asset_file_job(uuid,text,timestamptz,bigint,text) to authenticated;

commit;

-- Worker contract:
-- Claim a queued job transactionally and use its stable ID for retries.
-- Before a database change, lock the asset and recheck its version and all associated records.
-- Delete: check all FK dependents, including any added later. Delete the unreferenced archived row
-- and mark cleanup in one transaction. Only then remove its object through the Storage API.
-- Replace: validate and stage the new file first. Switch the asset pointer and mark cleanup
-- in one transaction. Remove the old object afterwards, after confirming no other row uses it.
-- Release: check approved publication, rights, MIME and embargo. Copy to public only at release.
-- Make private: move the row to a verified private copy, then remove the previous public object.
-- Keep cleanup jobs retryable until verified; never remove a still-referenced object.
-- An indeterminate or failed copy must be reconciled from the job record before retrying.
-- Frontend work requires an impact query returning exact associated record names. This queue
-- alone must not be exposed as a working file replacement, release, or deletion button.

select
  has_table_privilege('authenticated','public.asset_file_jobs','INSERT') as direct_queue_write,
  has_table_privilege('anon','public.asset_file_jobs','SELECT') as anon_queue_read,
  has_function_privilege('authenticated','public.request_asset_file_job(uuid,text,timestamptz,bigint,text)','EXECUTE') as auth_rpc;
-- Expected: false, false, true.
-- Verify on staging: admin request, non-admin denial, shared deletion rejection, stale version
-- rejection, duplicate active job rejection, safe replacement and retry after a Storage failure.
