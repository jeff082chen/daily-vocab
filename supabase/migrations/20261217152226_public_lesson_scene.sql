-- Public cover art is selected by the latest shared lesson. Do not expose
-- days, its date, earlier topics, lesson text or any individual progress.
create view private.latest_lesson_scene with (security_barrier = true) as
  select case when d.topic in ('markets','tech-stocks','taiwan','ethics-psych-gender',
                               'music','film','taiwan-opinion') then d.topic end as topic
  from public.days as d
  order by d.date desc
  limit 1;

revoke all on private.latest_lesson_scene from public, anon, authenticated, service_role;
grant select on private.latest_lesson_scene to anon, authenticated;

-- The SQL-standard body binds the projection at definition time. No USAGE
-- on the private schema, base-table grant or new RLS policy is needed.
create function public.latest_lesson_topic()
returns text
language sql stable security invoker
set search_path = ''
return (select topic from private.latest_lesson_scene);

revoke all on function public.latest_lesson_topic() from public, anon, authenticated, service_role;
grant execute on function public.latest_lesson_topic() to anon, authenticated;
