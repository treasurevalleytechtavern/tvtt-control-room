-- Proposal only. Run against staging and verify TVTT administrator and client roles before deployment.
begin;

create table tvtt_private.research_assignment_revisions (
  assignment_id uuid not null,
  revision integer not null check (revision > 0),
  record_type text not null check (record_type in ('artists', 'venues', 'events', 'promoters', 'genres')),
  stage text not null check (stage in ('Awaiting results', 'Private review')),
  snapshot jsonb not null,
  saved_at timestamptz not null default clock_timestamp(),
  saved_by uuid not null,
  primary key (assignment_id, revision)
);

alter table tvtt_private.research_assignment_revisions enable row level security;
revoke all on tvtt_private.research_assignment_revisions from public, anon, authenticated;

create view public.control_room_research_latest with (security_barrier = true) as
select distinct on (assignment_id) assignment_id, revision, record_type, stage, snapshot, saved_at
from tvtt_private.research_assignment_revisions
where auth.uid() is not null and tvtt_private.is_platform_admin()
order by assignment_id, revision desc;

revoke all on public.control_room_research_latest from public, anon, authenticated;
grant select on public.control_room_research_latest to authenticated;

create function public.save_control_room_research_revision(
  target_assignment uuid, expected_revision integer, snapshot_data jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  previous tvtt_private.research_assignment_revisions%rowtype;
  packet jsonb := snapshot_data -> 'packet';
  next_type text := packet ->> 'record_type';
  next_stage text;
  next_revision integer;
begin
  if actor is null or not coalesce(tvtt_private.is_platform_admin(), false) then
    raise exception 'Platform administrator access is required.' using errcode = '42501';
  end if;
  if target_assignment is null or expected_revision is null or expected_revision < 0
    or coalesce(octet_length(snapshot_data::text), 0) not between 1 and 8388608
    or packet ->> 'format' is distinct from 'tvtt-research-packet'
    or packet ->> 'version' is distinct from '1'
    or packet ->> 'assignment_id' is distinct from target_assignment::text
    or next_type is null or next_type not in ('artists', 'venues', 'events', 'promoters', 'genres')
    or jsonb_typeof(snapshot_data -> 'targets') is distinct from 'array'
    or jsonb_typeof(snapshot_data -> 'matches') is distinct from 'object'
    or jsonb_typeof(snapshot_data -> 'reviews') is distinct from 'object'
    or coalesce(jsonb_typeof(snapshot_data -> 'results'), '') not in ('null', 'object') then
    raise exception 'Invalid research assignment.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(target_assignment::text, 0));
  select * into previous from tvtt_private.research_assignment_revisions
  where assignment_id = target_assignment order by revision desc limit 1;

  if previous.revision = expected_revision + 1 and previous.snapshot = snapshot_data then
    return previous.revision;
  end if;
  if coalesce(previous.revision, 0) <> expected_revision then
    raise exception 'This research assignment changed.' using errcode = '40001';
  end if;
  if previous.revision is not null and (
    (previous.snapshot - array['reviews', 'results']) is distinct from (snapshot_data - array['reviews', 'results'])
    or (jsonb_typeof(previous.snapshot -> 'results') = 'object'
      and previous.snapshot -> 'results' is distinct from snapshot_data -> 'results')
  ) then
    raise exception 'The original assignment and imported evidence are immutable.' using errcode = '22023';
  end if;
  next_stage := case when jsonb_typeof(snapshot_data -> 'results') = 'object' then 'Private review' else 'Awaiting results' end;
  next_revision := expected_revision + 1;
  insert into tvtt_private.research_assignment_revisions
    (assignment_id, revision, record_type, stage, snapshot, saved_by)
  values (target_assignment, next_revision, next_type, next_stage, snapshot_data, actor);
  return next_revision;
end;
$$;

revoke all on function public.save_control_room_research_revision(uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.save_control_room_research_revision(uuid, integer, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
