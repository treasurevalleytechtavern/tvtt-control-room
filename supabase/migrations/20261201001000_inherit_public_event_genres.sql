begin;

create or replace view public.published_event_genres
with (security_barrier = true, security_invoker = false) as
with visible_genres as (
  select pe.publication_id, pe.website_id, pe.website_slug, pe.event_id, pe.event_slug, eg.genre_id
  from public.published_events pe
  join public.event_genres eg on eg.event_id = pe.event_id
  union
  select pa.publication_id, pa.website_id, pa.website_slug, pa.event_id, pa.event_slug, ag.genre_id
  from public.published_event_artists pa
  join public.artist_genres ag on ag.artist_id = pa.artist_id
)
select v.publication_id, v.website_id, v.website_slug, v.event_id, v.event_slug,
  g.id as genre_id, g.name as genre_name, g.slug as genre_slug
from visible_genres v join public.genres g on g.id = v.genre_id;

commit;
