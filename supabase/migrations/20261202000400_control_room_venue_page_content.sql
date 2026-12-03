begin;

alter table public.venues
  add column page_heading_1 text,
  add column page_body_1 text,
  add column page_heading_2 text,
  add column page_body_2 text,
  add column page_heading_3 text,
  add column page_body_3 text;

notify pgrst, 'reload schema';
commit;
