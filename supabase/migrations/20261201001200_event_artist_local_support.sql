begin;

alter table public.event_artists
  drop constraint event_artists_role_check,
  add constraint event_artists_role_check check (role in (
    'headliner', 'co_headliner', 'direct_support', 'support', 'local_support',
    'opener', 'dj', 'host', 'special_guest', 'performer'
  ));

-- public.published_event_artists already projects event_artists.role and billing_order.

commit;
