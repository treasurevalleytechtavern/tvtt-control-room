# Database proposals for later phases

The initial Control Room needs no migration. The SQL below is proposed for review and staging only. None of it has run against TVTT Core.

## Transactional event and lineup editing

The browser API performs separate transactions for separate requests. The event editor needs one atomic save, and its administrator JWT currently has no DELETE grant on lineup rows. This first migration slice covers existing event details and a complete lineup replacement. Tickets, other links, inline registry creation, new-event saves, approvals and media release need their own typed additions before the full editor ships.

The function uses the existing administrator predicate, a fixed search path, explicit arguments, and a locked event row with an expected version. Omitted lineup entries are unlinked from this event. An existing artist link retains its row ID and creation time. The normal constraints and audit triggers still apply. The RPC owner must be the trusted migration owner with the privileges to remove lineup relationships. Execution is restricted to the authenticated role, and the function performs the administrator check before looking up any event. No raw table grants change. The app must read and write the edit aggregate through a consistent versioning contract. Keep competing direct lineup edits out of that workbench, or add aggregate revision maintenance before supporting them.

```sql
begin;

create function public.save_event_lineup(
  target_event_id uuid,
  expected_updated_at timestamptz,
  event_name text,
  event_day date,
  target_venue_id uuid,
  lineup jsonb
) returns timestamptz
language plpgsql
security definer
set search_path = ''
as $function$
declare
  current_version timestamptz;
  next_version timestamptz;
  actor_id uuid;
begin
  if not tvtt_private.is_platform_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if event_name is null or btrim(event_name) = '' or
     lineup is null or jsonb_typeof(lineup) <> 'array' then
    raise exception 'An event name and lineup array are required' using errcode = '22023';
  end if;

  select updated_at into current_version
  from public.events where id = target_event_id for update;
  if not found then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if current_version is distinct from expected_updated_at then
    raise exception 'Reload the event before saving' using errcode = '40001';
  end if;

  select id into actor_id from public.profiles where id = auth.uid();
  update public.events
  set name = btrim(event_name), event_date = event_day, venue_id = target_venue_id,
      updated_by = actor_id
  where id = target_event_id
  returning updated_at into next_version;

  insert into public.event_artists (
    event_id, artist_id, role, billing_order, performance_order,
    set_start_at, set_end_at, appearance_status, announcement_at
  )
  select target_event_id, item.artist_id, item.role, item.billing_order, item.performance_order,
         item.set_start_at, item.set_end_at, item.appearance_status, item.announcement_at
  from jsonb_to_recordset(lineup) as item(
    artist_id uuid, role text, billing_order integer, performance_order integer,
    set_start_at timestamptz, set_end_at timestamptz, appearance_status text, announcement_at timestamptz
  )
  on conflict (event_id, artist_id) do update set
    role = excluded.role, billing_order = excluded.billing_order,
    performance_order = excluded.performance_order, set_start_at = excluded.set_start_at,
    set_end_at = excluded.set_end_at, appearance_status = excluded.appearance_status,
    announcement_at = excluded.announcement_at;

  delete from public.event_artists existing
  where existing.event_id = target_event_id
    and not exists (
      select 1 from jsonb_to_recordset(lineup) as item(artist_id uuid)
      where item.artist_id = existing.artist_id
    );
  return next_version;
end;
$function$;

revoke all on function public.save_event_lineup(uuid,timestamptz,text,date,uuid,jsonb)
from public, anon, authenticated;
grant execute on function public.save_event_lineup(uuid,timestamptz,text,date,uuid,jsonb)
to authenticated;

commit;
```

Verify effective permissions after installing in staging.

```sql
select
  has_function_privilege('anon',
    'public.save_event_lineup(uuid,timestamptz,text,date,uuid,jsonb)', 'execute') as anon_can_call,
  has_function_privilege('authenticated',
    'public.save_event_lineup(uuid,timestamptz,text,date,uuid,jsonb)', 'execute') as authenticated_can_call,
  has_table_privilege('authenticated', 'public.event_artists', 'DELETE') as broad_delete;
-- Expected values are false, true, false.
```

As a staging administrator, call this with a staging event ID, its current `updated_at`, and an ordered lineup with real staging artist IDs. Assert the event fields and lineup appear together. Repeat with the old version and expect SQLSTATE 40001. Supply an invalid artist on a fresh version and verify the event and lineup compare equal to their pre-call state. As a signed-in non-admin, expect SQLSTATE 42501. Run the existing matching RPC only when the editor explicitly requests that operation, and verify candidate rows still begin as drafts. Reschedule and cancel via dedicated actions that capture the original date and publication lifecycle.

## Per-event promotion settings

The dashboard can derive open media work from asset placeholders and tasks. The legacy editor also stores per-event choices about which materials to request, whether street-team promotion is enabled, a form URL, tags and hashtags. These settings need durable storage before parity. The candidate migration adds typed, private fields on the existing RLS-protected events table. SQL leaves existing rows with explicit opt-in defaults. A reviewed importer maps legacy aliases and sets the appropriate values without approving any event or resource.

```sql
alter table public.events
  add column street_team_enabled boolean not null default false,
  add column street_team_form_url text,
  add column promo_asset_needs text[] not null default '{}',
  add column promo_social_tags text[] not null default '{}',
  add column promo_hashtags text[] not null default '{}',
  add column promo_status_override text,
  add constraint events_street_team_form_http_check
    check (street_team_form_url is null or street_team_form_url ~* '^https?://[^[:space:]]+$'),
  add constraint events_promo_asset_needs_check
    check (array_position(promo_asset_needs, null) is null and
           promo_asset_needs <@ array[
             'flyer','poster','feed','square','story','qr','facebook-event','social-copy',
             'street-team-form','street-team-kit'
           ]::text[]);
```

```sql
select column_name, data_type, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'events'
and column_name in ('street_team_enabled','street_team_form_url',
  'promo_asset_needs','promo_social_tags','promo_hashtags','promo_status_override')
order by column_name;

select has_table_privilege('anon','public.events','select') as anon_can_read_events,
       to_regclass('public.published_events') is not null as existing_public_view;
-- Expected values are false, true. Verify no new promo field appears in the published view.
```

## Scheduled publication history and street-team distribution

Use the existing history table and timestamps for publication transitions. Scheduled release needs a trusted worker or scheduled database operation that records a transition when the existing published-view criteria become true. The observation interval determines timestamp precision. Test delayed worker execution, repeated processing, previously visible cancellations and events rescheduled before and after launch. Keep timing and approval independent. The choice between a worker and a database scheduler, missed-window semantics and the history backfill policy need to be settled before drafting that migration.

General and city resource distribution need an explicit website audience and city key. First support the legacy JSON contract through an authenticated exporter that previews the intended destination and includes only released content. Agree on site ownership, scope keys and public URL rules before adding a live public view or deployable distribution migration. Validate that an anonymous consumer can read only explicitly distributed resources, embargoed paths stay absent, and link scope remains correct when an event or tour is retired.
