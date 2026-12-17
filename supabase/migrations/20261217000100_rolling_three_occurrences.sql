-- Apply after 20261217000000_recurring_events.sql. Existing bookings stay intact.
begin;

create or replace function tvtt_private.extend_series(series_key uuid)
returns void language plpgsql set search_path = '' as $$
declare
  s tvtt_private.event_series;
  n integer;
  d date;
  today date;
  upcoming integer;
  dest uuid;
  e jsonb;
begin
  select * into strict s from tvtt_private.event_series where id=series_key for update;
  e := s.template->'event';
  if e->>'status' in ('cancelled','archived') then return; end if;
  today := tvtt_private.control_room_event_day(e->>'timezone');
  if today > s.through_day then return; end if;

  -- Count actual dates, including today. A moved performance keeps its original slot.
  -- Never remove existing bookings, including dates generated under the old policy.
  select coalesce(max(o.position_no),-1)+1,
    count(*) filter (where o.retired_status is null and ev.status in ('active','pending')
      and ev.event_date >= today)
    into n, upcoming
  from tvtt_private.event_occurrences o join public.events ev on ev.id=o.event_id
  where o.series_id=s.id;

  while upcoming < 3 loop
    d := tvtt_private.series_day(s.anchor_day,s.frequency,n-s.anchor_position)+s.day_offset;
    exit when d > s.through_day;
    -- Skip missed dates after downtime and slots occupied by a rescheduled show.
    if d < today or exists (
      select 1 from tvtt_private.event_occurrences o join public.events ev on ev.id=o.event_id
      where o.series_id=s.id and ev.event_date=d and o.retired_status is null
    ) then
      n := n+1;
      continue;
    end if;
    dest := gen_random_uuid();
    perform tvtt_private.write_event_workspace_row('events',dest,e || jsonb_build_object(
      'id',dest,'event_date',d,'end_date',d+((e->>'end_date')::date-(e->>'event_date')::date),
      'slug',(e->>'slug') || '-' || d::text || '-' || left(s.id::text,8) || '-' || n));
    insert into tvtt_private.event_occurrences values(s.id,n,dest,d,s.frequency,null);
    perform tvtt_private.series_links(dest,s.template,d);
    n := n+1;
    upcoming := upcoming+1;
  end loop;
end;
$$;
revoke all on function tvtt_private.extend_series(uuid) from public,anon,authenticated;

-- Reuse the original named job. Supabase provides pg_cron.
do $$
begin
  if not exists (select from pg_extension where extname='pg_cron')
      and exists (select from pg_available_extensions where name='pg_cron') then
    create extension if not exists pg_cron;
  end if;
  if exists (select from pg_extension where extname='pg_cron') then
    perform cron.schedule('tvtt-extend-series','17 8 * * *','select tvtt_private.refresh_event_series()');
  else
    raise warning 'pg_cron unavailable. Schedule select tvtt_private.refresh_event_series() daily as the migration owner.';
  end if;
end;
$$;
commit;
