begin;

create table tvtt_private.event_series (
  id uuid primary key,
  anchor_day date not null,
  anchor_position integer not null default 0,
  frequency text not null check (frequency in ('daily','weekly','biweekly','monthly','quarterly','yearly')),
  through_day date,
  day_offset integer not null default 0,
  template jsonb not null,
  version bigint not null default 1
);
create table tvtt_private.event_occurrences (
  series_id uuid references tvtt_private.event_series on delete cascade,
  position_no integer not null check (position_no >= 0),
  event_id uuid unique not null references public.events on delete restrict,
  scheduled_day date not null,
  frequency text not null,
  retired_status text,
  primary key (series_id, position_no),
  unique (series_id, scheduled_day) deferrable initially deferred
);
revoke all on tvtt_private.event_series, tvtt_private.event_occurrences from public, anon, authenticated;
alter table tvtt_private.event_series enable row level security;
alter table tvtt_private.event_occurrences enable row level security;

create view public.control_room_event_repeats with (security_barrier=true) as
  select event_id,frequency from tvtt_private.event_occurrences
  where retired_status is null and tvtt_private.is_platform_admin();
revoke all on public.control_room_event_repeats from public,anon,authenticated;
grant select on public.control_room_event_repeats to authenticated;

-- Keep the existing editor's revision checks, including changes made to the schedule.
alter function public.event_workspace_snapshot(uuid) rename to event_snapshot_without_series;
revoke all on function public.event_snapshot_without_series(uuid) from public,anon,authenticated;
create function public.event_workspace_snapshot(target_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  snap jsonb;
  rule jsonb;
begin
  if tvtt_private.is_platform_admin() is not true then raise insufficient_privilege; end if;
  snap := public.event_snapshot_without_series(target_event_id);
  select jsonb_build_object('frequency',o.frequency,'until',s.through_day,'start',(select scheduled_day from tvtt_private.event_occurrences where series_id=s.id and position_no=0),
    'scheduled',o.scheduled_day,'version',s.version,'retired',o.retired_status is not null)
    into rule from tvtt_private.event_occurrences o join tvtt_private.event_series s on s.id=o.series_id
    where o.event_id=target_event_id;
  if rule is null then return snap; end if;
  return snap || jsonb_build_object('series',rule,'revision',md5(snap::text || rule::text));
end;
$$;
revoke all on function public.event_workspace_snapshot(uuid) from public, anon;
grant execute on function public.event_workspace_snapshot(uuid) to authenticated;

create function tvtt_private.series_day(anchor_day date, frequency text, n integer)
returns date language sql immutable set search_path = '' as $$
  select case frequency when 'daily' then anchor_day+n when 'weekly' then anchor_day+7*n
    when 'biweekly' then anchor_day+14*n
    else (anchor_day+make_interval(months=>n * case frequency when 'monthly' then 1 when 'quarterly' then 3 else 12 end))::date end
$$;

-- Only copy performance data. IDs, audit history, notes and verification records stay local.
create function tvtt_private.series_template(snap jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select (snap - array['notes','research','revision','series','event']) || jsonb_build_object('event',
    (snap->'event') - array['id','legacy_id','created_at','updated_at','created_by','original_event_date',
      'is_rescheduled','first_published_at','last_verified_at','verification_status'])
$$;

-- Copy only the collections explicitly edited in a scoped save. Keep website IDs stable.
create function tvtt_private.series_links(dest uuid, src jsonb, target_day date)
returns void language plpgsql set search_path = '' as $$
declare
  spec record;
  item jsonb;
  k text;
  zone text := coalesce(nullif(src#>>'{event,timezone}',''),'America/Denver');
  days integer := target_day - coalesce((src->>'lineup_day')::date,(src#>>'{event,event_date}')::date);
begin
  for spec in select * from (values ('lineup','event_artists'),('genres','event_genres'),
    ('promoters','event_promoters'),('tours','event_tours'),('media','event_assets'),
    ('tickets','ticket_links'),('publications','event_publications')) t(section,tbl)
  loop
    continue when not src ? spec.section;
    if spec.section <> 'publications' then
      execute format('delete from public.%I where event_id=$1',spec.tbl) using dest;
    end if;
    for item in select value from jsonb_array_elements(src->spec.section) loop
      item := item - array['id','event_id','created_at','updated_at','last_verified_at','source',
        'first_published_at','last_published_at'];
      if spec.section='tickets' then item := item || jsonb_build_object('id',gen_random_uuid()); end if;
      if spec.section='publications' and item->>'slug_override' is not null then
        item := item || jsonb_build_object('slug_override',(item->>'slug_override') || '-' || dest::text);
      end if;
      foreach k in array array['set_start_at','set_end_at'] loop
        if item->>k is not null then
          item := jsonb_set(item,array[k],to_jsonb((((item->>k)::timestamptz at time zone zone)
            + make_interval(days=>days)) at time zone zone));
        end if;
      end loop;
      perform tvtt_private.write_event_workspace_row(spec.tbl,dest,item);
    end loop;
  end loop;
end;
$$;

create function tvtt_private.move_set_times(dest uuid, days integer, zone text)
returns void language sql set search_path = '' as $$
  update public.event_artists set
    set_start_at=((set_start_at at time zone zone)+make_interval(days=>days)) at time zone zone,
    set_end_at=((set_end_at at time zone zone)+make_interval(days=>days)) at time zone zone
  where event_id=dest and (set_start_at is not null or set_end_at is not null)
$$;

create function tvtt_private.extend_series(series_key uuid)
returns void language plpgsql set search_path = '' as $$
declare
  s tvtt_private.event_series;
  n integer;
  d date;
  horizon date;
  dest uuid;
  e jsonb;
begin
  select * into strict s from tvtt_private.event_series where id=series_key for update;
  e := s.template->'event';
  if e->>'status' in ('cancelled','archived') then return; end if;
  horizon := least(s.through_day, greatest(current_date,s.anchor_day+s.day_offset)+366);
  select coalesce(max(position_no),-1)+1 into n from tvtt_private.event_occurrences where series_id=s.id;
  loop
    d := tvtt_private.series_day(s.anchor_day,s.frequency,n-s.anchor_position)+s.day_offset;
    exit when d>horizon;
    dest := gen_random_uuid();
    perform tvtt_private.write_event_workspace_row('events',dest,e || jsonb_build_object(
      'id',dest,'event_date',d,'end_date',d+((e->>'end_date')::date-(e->>'event_date')::date),
      'slug',(e->>'slug') || '-' || d::text || '-' || left(s.id::text,8) || '-' || n));
    insert into tvtt_private.event_occurrences values(s.id,n,dest,d,s.frequency,null);
    perform tvtt_private.series_links(dest,s.template,d);
    n := n+1;
  end loop;
end;
$$;

create function tvtt_private.check_series_duplicates(series_key uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if exists (
    select 1 from tvtt_private.event_occurrences o join public.events e on e.id=o.event_id
    join public.events other on other.id<>e.id and other.event_date=e.event_date
      and other.status not in ('archived','cancelled')
    where o.series_id=series_key and e.status not in ('archived','cancelled')
      and ((other.venue_id is not distinct from e.venue_id and lower(trim(other.name))=lower(trim(e.name))
        and other.show_time is not distinct from e.show_time)
        or exists (select 1 from tvtt_private.event_occurrences x where x.event_id=other.id and x.series_id=series_key))
  ) then raise exception 'This schedule overlaps an existing show. Check the date, venue and time.' using errcode='22023'; end if;
end;
$$;

create function public.save_recurring_event(target_event_id uuid, expected_revision text, request_id uuid, draft jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  rule jsonb := draft->'recurrence';
  scope_name text := rule->>'scope';
  s tvtt_private.event_series;
  member tvtt_private.event_occurrences;
  sibling record;
  snap jsonb;
  patch jsonb;
  changes jsonb;
  links jsonb := '{}';
  section text;
  first_day date;
  new_day date;
  last_day date := (rule->>'until')::date;
  shift_days integer;
  move_days integer;
  change_frequency boolean;
  duration integer;
  old_day date;
  template_day date;
begin
  if tvtt_private.is_platform_admin() is not true then raise insufficient_privilege; end if;
  -- Serialize cross-series collision checks as well as retries.
  perform pg_advisory_xact_lock(hashtextextended('tvtt.event_series',0));
  if exists (select 1 from tvtt_private.event_workspace_requests r where r.request_id=save_recurring_event.request_id) then
    return public.save_event_workspace(target_event_id,expected_revision,request_id,draft);
  end if;
  select * into member from tvtt_private.event_occurrences where event_id=target_event_id;
  select event_date into old_day from public.events where id=target_event_id;
  perform public.save_event_workspace(target_event_id,expected_revision,request_id,draft);
  if old_day is not null and draft#>>'{event,event_date}' is not null and not (draft ? 'lineup') then
    perform tvtt_private.move_set_times(e.id,e.event_date-old_day,coalesce(nullif(e.timezone,''),'America/Denver'))
      from public.events e where e.id=target_event_id and e.event_date<>old_day;
  end if;
  snap := tvtt_private.series_template(public.event_snapshot_without_series(target_event_id));
  first_day := (snap#>>'{event,event_date}')::date;
  if first_day is null then raise exception 'Choose a date for this performance.'; end if;
  if member.series_id is null then
    if scope_name is distinct from 'create' then raise exception 'Select a repeat schedule.'; end if;
    if last_day<first_day then raise exception 'The series ends before it starts.'; end if;
    insert into tvtt_private.event_series(id,anchor_day,frequency,through_day,template)
      values(target_event_id,first_day,rule->>'frequency',last_day,snap) returning * into s;
    insert into tvtt_private.event_occurrences values(s.id,0,target_event_id,first_day,s.frequency,null);
  else
    select * into strict s from tvtt_private.event_series where id=member.series_id for update;
    if member.retired_status is not null then raise exception 'Extend the series before editing this archived date.'; end if;
    if scope_name='one' then
      perform tvtt_private.check_series_duplicates(s.id);
      return target_event_id;
    end if;
    if scope_name is null or scope_name not in ('future','all') then raise exception 'Select an edit scope.'; end if;

    shift_days := first_day-old_day;
    if last_day < member.scheduled_day+shift_days then raise exception 'Extend the series end to include this date.'; end if;
    template_day := (s.template#>>'{event,event_date}')::date;
    -- Only propagate changed, saved fields. Never trust caller-supplied SQL column names.
    select coalesce(jsonb_object_agg(key,value),'{}') into patch from jsonb_each(snap->'event')
      where (draft->'event') ? key and key not in ('event_date','end_date','slug','updated_by');
    if patch ? 'status' then patch := patch || jsonb_build_object('confirmed_at',snap#>'{event,confirmed_at}'); end if;
    if (draft->'event') ? 'end_date' then
      duration := (snap#>>'{event,end_date}')::date-first_day;
      patch := patch || jsonb_build_object('end_date',template_day+duration);
    end if;
    foreach section in array array['lineup','tickets','media','genres','promoters','tours','publications'] loop
      if draft ? section or (draft->'detach') ? section or (section='media' and draft ? 'uploads')
          or (section='publications' and (draft->>'match_websites')::boolean) then
        links := links || jsonb_build_object(section,snap->section);
      end if;
    end loop;
    if links ? 'lineup' then
      links := links || jsonb_build_object('lineup_day',first_day);
    end if;
    s.template := s.template || links || jsonb_build_object('event',(s.template->'event') || patch);
    links := links || jsonb_build_object('event',snap->'event');
    change_frequency := coalesce(rule->>'frequency',member.frequency) <> member.frequency;
    if change_frequency then
      s.frequency := rule->>'frequency';
      s.anchor_position := case when scope_name='all' then 0 else member.position_no end;
      select scheduled_day+shift_days into s.anchor_day from tvtt_private.event_occurrences
        where series_id=s.id and position_no=s.anchor_position;
      s.day_offset := 0;
    else
      s.day_offset := s.day_offset+shift_days;
    end if;
    update tvtt_private.event_series set template=s.template,through_day=last_day,
      frequency=s.frequency,anchor_position=s.anchor_position,anchor_day=s.anchor_day,
      day_offset=s.day_offset,version=version+1 where id=s.id;
    for sibling in select o.*,e.event_date,e.end_date,e.status,e.timezone from tvtt_private.event_occurrences o
      join public.events e on e.id=o.event_id where o.series_id=s.id
      and (scope_name='all' or o.position_no>=member.position_no) order by o.position_no for update
    loop
      new_day := case when change_frequency then
        tvtt_private.series_day(s.anchor_day,s.frequency,sibling.position_no-s.anchor_position)
        else sibling.scheduled_day+shift_days end;
      move_days := new_day-sibling.scheduled_day;
      changes := patch - array['event_date','end_date'];
      if new_day>last_day then
        changes := changes || '{"status":"archived"}'::jsonb;
      elsif sibling.retired_status is not null and not changes ? 'status' then
        changes := changes || jsonb_build_object('status',sibling.retired_status);
      end if;
      update tvtt_private.event_occurrences set scheduled_day=new_day,
        frequency=case when change_frequency then s.frequency else sibling.frequency end,
        retired_status=case when new_day>last_day then coalesce(retired_status,sibling.status) end
        where event_id=sibling.event_id;
      if sibling.event_id=target_event_id then
        move_days := move_days-shift_days;
        if move_days=0 and (last_day is null or new_day<=last_day) then continue; end if;
      end if;
      if move_days<>0 then
        changes := changes || jsonb_build_object('event_date',sibling.event_date+move_days,'end_date',sibling.end_date+move_days);
        if not (links ? 'lineup') or sibling.event_id=target_event_id then
          perform tvtt_private.move_set_times(sibling.event_id,move_days,coalesce(nullif(sibling.timezone,''),'America/Denver'));
        end if;
      end if;
      if (draft->'event') ? 'end_date' then
        changes := changes || jsonb_build_object('end_date',sibling.event_date+move_days+duration);
      end if;
      if changes <> '{}' then
        perform tvtt_private.write_event_workspace_row('events',sibling.event_id,
          changes || jsonb_build_object('id',sibling.event_id,'updated_by',auth.uid()));
      end if;
      if sibling.event_id<>target_event_id then
        perform tvtt_private.series_links(sibling.event_id,links,sibling.event_date+move_days);
      end if;
    end loop;
  end if;
  perform tvtt_private.extend_series(s.id);
  perform tvtt_private.check_series_duplicates(s.id);
  return target_event_id;
end;
$$;

create function tvtt_private.refresh_event_series()
returns void language plpgsql set search_path = '' as $$
declare sid uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('tvtt.event_series',0));
  for sid in select id from tvtt_private.event_series where through_day is null or through_day>=current_date loop
    begin
      perform tvtt_private.extend_series(sid);
      perform tvtt_private.check_series_duplicates(sid);
    exception when others then
      raise warning 'Could not extend event series %: %',sid,sqlerrm;
    end;
  end loop;
end;
$$;
revoke all on function tvtt_private.series_day(date,text,integer), tvtt_private.series_template(jsonb),
  tvtt_private.move_set_times(uuid,integer,text),
  tvtt_private.series_links(uuid,jsonb,date),tvtt_private.extend_series(uuid),
  tvtt_private.check_series_duplicates(uuid),tvtt_private.refresh_event_series(),
  public.save_recurring_event(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_recurring_event(uuid,text,uuid,jsonb) to authenticated;
do $$
begin
  if exists (select from pg_extension where extname='pg_cron') then
    perform cron.schedule('tvtt-extend-series','17 8 * * *','select tvtt_private.refresh_event_series()');
  else
    raise warning 'Schedule select tvtt_private.refresh_event_series() daily for rolling event generation.';
  end if;
end;
$$;
commit;
