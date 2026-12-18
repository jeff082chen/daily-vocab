-- Login may read a single theme; the underlying material and AI reader remain private.
begin;
select set_config('test.expected_topic', coalesce((
  select case when d.topic in ('markets','tech-stocks','taiwan','ethics-psych-gender',
                               'music','film','taiwan-opinion') then d.topic end
  from public.days d order by date desc limit 1
),''), true);

set local role anon;
do $$
begin
  if public.latest_lesson_topic() is distinct from nullif(current_setting('test.expected_topic'),'') then
    raise exception 'public theme differs from latest lesson';
  end if;
  if has_any_column_privilege(current_user,'public.days','select') or
     has_any_column_privilege(current_user,'public.words','select') or
     has_schema_privilege(current_user,'private','usage') or
     has_function_privilege(current_user,'public.research_access()','execute') then
    raise exception 'unexpected anonymous access';
  end if;
end $$;

set local role authenticated;
do $$
begin
  if public.latest_lesson_topic() is distinct from nullif(current_setting('test.expected_topic'),'') then
    raise exception 'signed-in theme differs from latest lesson';
  end if;
end $$;
rollback;
