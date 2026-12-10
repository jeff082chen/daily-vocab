\ir _helpers.sql
-- AI research digest (ai_research schema): scheduler write path, reader allowlist, read-only RPCs, and that
-- none of it reaches anonymous visitors or other members.
begin;
create function pg_temp.run(d date) returns uuid language sql as $$
  insert into ai_research.runs (report_date, agent) values (d, 'test') returning id $$;
create function pg_temp.item(rank int, cat text, url text, extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('title', 'Title ' || rank, 'zh', '標題 ' || rank, 'url', url, 'source', 'test',
    'published', '2000-01-01', 'topics', jsonb_build_array('agent', 'eval'), 'note', 'note ' || rank,
    'category', cat, 'rank', rank) || extra $$;
create function pg_temp.fails(sql text, pattern text) returns boolean language plpgsql as $$
begin execute sql; return false;
exception when others then
  if sqlerrm !~ pattern then raise exception 'expected error matching %, got: %', pattern, sqlerrm; end if;
  return true;
end $$;

-- The migration seeded the reader list with the notification owner only.
do $$ begin
  perform pg_temp.check((select array_agg(user_id) from ai_research.readers) = array['00000000-0000-0000-0000-00000000000a'::uuid],
    'readers = notify_user');
end $$;

-- Scheduler path (runs as the database owner, like the scheduled task over the Supabase connector).
select pg_temp.run('2000-01-01') as run1 \gset
select pg_temp.check(ai_research.save_report(:'run1', '2000-01-01', '2000-01-01', '2000-01-01', 'test markdown',
  jsonb_build_array(pg_temp.item(1, 'research', 'https://huggingface.co/papers/2401.00001v2', '{"topics":["agent","search-me"]}'),
                    pg_temp.item(2, 'applied', 'https://example.com/tool/')))->>'status' = 'saved', 'save');
do $$ begin
  perform pg_temp.check((select status from ai_research.runs where agent = 'test') = 'saved', 'run marked saved');
  perform pg_temp.check((select arxiv_id from ai_research.items where url like '%2401.00001%') = '2401.00001', 'arXiv id from URL, no version');
  perform pg_temp.check(exists (select 1 from ai_research.items where canonical_url = 'https://example.com/tool'), 'trailing slash dropped');
  perform pg_temp.check((select count(*) from ai_research.report_items where report_date = '2000-01-01') = 2, 'linked');
end $$;
-- Same content again (a retry after an unknown outcome) is accepted without writing twice.
select pg_temp.check(ai_research.save_report(:'run1', '2000-01-01', '2000-01-01', '2000-01-01', 'test markdown',
  jsonb_build_array(pg_temp.item(1, 'research', 'https://huggingface.co/papers/2401.00001v2', '{"topics":["agent","search-me"]}'),
                    pg_temp.item(2, 'applied', 'https://example.com/tool/')))->>'status' = 'already_saved', 'idempotent retry');
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_report(%L, '2000-01-01', '2000-01-01', '2000-01-01', 'other', '[]')$s$, :'run1'),
  'already exists with different content'), 'different content for a saved date is refused');

select pg_temp.run('2000-01-08') as run2 \gset
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_report(%L, '2000-01-08', '2000-01-02', '2000-01-08', 'm', %L)$s$,
  :'run2', jsonb_build_array(pg_temp.item(1, 'research', 'https://arxiv.org/abs/2401.00001'))), 'Previously covered'),
  'same arXiv paper under another URL is a duplicate');
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_report(%L, '2000-01-08', '2000-01-02', '2000-01-08', 'm', %L)$s$,
  :'run2', jsonb_build_array(pg_temp.item(1, 'applied', 'https://a.example/1'), pg_temp.item(2, 'research', 'https://a.example/2'))),
  'Research must precede applied'), 'category order');
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_report(%L, '2000-01-08', '2000-01-02', '2000-01-08', 'm', %L)$s$,
  :'run2', jsonb_build_array(pg_temp.item(1, 'research', 'https://a.example/1'), pg_temp.item(3, 'research', 'https://a.example/3'))),
  'Ranks not consecutive'), 'consecutive ranks');
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_report(gen_random_uuid(), '2000-01-08', '2000-01-02', '2000-01-08', 'm', %L)$s$,
  jsonb_build_array(pg_temp.item(1, 'research', 'https://a.example/1'))), 'Invalid run'), 'unknown run');
-- A real new development of a covered item is accepted with a reason, and links to the same item.
select pg_temp.check(ai_research.save_report(:'run2', '2000-01-08', '2000-01-02', '2000-01-08', 'second week',
  jsonb_build_array(pg_temp.item(1, 'research', 'https://arxiv.org/abs/2401.00001', '{"update_reason":"v3 adds an independent replication"}')))->>'status' = 'saved',
  'update with reason');
do $$ begin
  perform pg_temp.check((select count(*) from ai_research.items) = 2, 'no duplicate item');
  perform pg_temp.check((select count(*) from ai_research.report_items) = 3, 'second link');
end $$;
-- A report dated in the future (e.g. a wrong date from the scheduler) is not shown until that day.
insert into ai_research.reports (report_date, window_start, window_end, markdown, payload)
values (pg_temp.today() + 1, pg_temp.today(), pg_temp.today(), 'future', '[]');

-- The notification owner: reads everything through the RPCs, writes nothing.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  perform pg_temp.check(public.research_access(), 'owner access');
  perform pg_temp.check(public.research_report('2000-01-01')->>'markdown' = 'test markdown', 'report by date');
  perform pg_temp.check(public.research_report()->>'report_date' = '2000-01-08', 'latest report, future one hidden');
  perform pg_temp.check(public.research_report((pg_temp.today() + 1)::date) is null, 'future report hidden by date');
  perform pg_temp.check(public.research_report('1999-01-01') is null, 'missing date');
  perform pg_temp.check(jsonb_array_length(public.research_report_dates(0)) = 2, 'dates');
  perform pg_temp.check(public.research_report_dates(0)->0->>'report_date' = '2000-01-08', 'dates newest first');
  perform pg_temp.check((public.research_report_dates(0)->1->>'source_count')::int = 2, 'source count');
  perform pg_temp.check(jsonb_array_length(public.research_report_dates(1)) = 1, 'dates offset');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, '', '')) = 3, 'archive rows per coverage');
  perform pg_temp.check(public.research_archive(0, '', '')->0->>'update_reason' = 'v3 adds an independent replication', 'newest coverage first');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, 'SEARCH-ME', 'research')) = 2, 'search is case-insensitive, topics included');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, 'search-me', 'applied')) = 0, 'category filter');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, '%', '')) = 0, 'wildcards are literal');
  perform pg_temp.check(jsonb_array_length(public.research_archive(-5, null, null)) = 3, 'negative offset and nulls');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, repeat('x', 100000), '')) = 0, 'long query is cut, not an error');
  perform pg_temp.check(not has_table_privilege('ai_research.items', 'INSERT,UPDATE,DELETE'), 'no item writes');
  perform pg_temp.check(not has_table_privilege('ai_research.reports', 'INSERT,UPDATE,DELETE'), 'no report writes');
  perform pg_temp.check(not has_table_privilege('ai_research.readers', 'INSERT,UPDATE,DELETE'), 'cannot add readers');
  perform pg_temp.check(not has_table_privilege('ai_research.runs', 'SELECT'), 'no run access');
  perform pg_temp.check(not has_function_privilege('ai_research.save_report(uuid,date,date,date,text,jsonb)', 'EXECUTE'), 'no save');
end $$;
select pg_temp.check(pg_temp.fails('insert into ai_research.readers values (gen_random_uuid())', 'permission denied'), 'reader insert denied');
select pg_temp.check(pg_temp.fails('select * from ai_research.runs', 'permission denied'), 'runs denied');

-- Another member: the RPCs and the tables return nothing.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000099';
do $$ begin
  perform pg_temp.check(not public.research_access(), 'other account denied');
  perform pg_temp.check(public.research_report() is null, 'other: no report');
  perform pg_temp.check(public.research_report('2000-01-01') is null, 'other: no report by date');
  perform pg_temp.check(jsonb_array_length(public.research_report_dates(0)) = 0, 'other: no dates');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, '', '')) = 0, 'other: no archive');
  perform pg_temp.check((select count(*) from ai_research.items) = 0, 'other: items hidden by RLS');
  perform pg_temp.check((select count(*) from ai_research.reports) = 0, 'other: reports hidden by RLS');
  perform pg_temp.check((select count(*) from ai_research.readers) = 0, 'other: reader list hidden');
end $$;

-- Anonymous visitors cannot reach the schema or the functions at all.
reset role;
set local role anon;
do $$ begin
  perform pg_temp.check(not has_schema_privilege('ai_research', 'USAGE'), 'anon: no schema usage');
  perform pg_temp.check(not has_function_privilege('public.research_access()', 'EXECUTE'), 'anon: access');
  perform pg_temp.check(not has_function_privilege('public.research_report(date)', 'EXECUTE'), 'anon: report');
  perform pg_temp.check(not has_function_privilege('public.research_report_dates(integer)', 'EXECUTE'), 'anon: dates');
  perform pg_temp.check(not has_function_privilege('public.research_archive(integer,text,text)', 'EXECUTE'), 'anon: archive');
end $$;
select pg_temp.check(pg_temp.fails('select public.research_report()', 'permission denied'), 'anon call denied');
reset role;
do $$ begin
  perform pg_temp.check(not has_function_privilege('service_role', 'ai_research.save_report(uuid,date,date,date,text,jsonb)', 'EXECUTE'), 'service_role: no save');
  perform pg_temp.check(not has_schema_privilege('service_role', 'ai_research', 'USAGE'), 'service_role: no schema');
  perform pg_temp.check(not has_function_privilege('public', 'public.research_report(date)', 'EXECUTE'), 'PUBLIC: no execute');
  -- All four RPCs run with the caller's rights, so RLS decides what they return.
  perform pg_temp.check(not exists (select 1 from pg_proc where proname in ('research_access', 'research_report', 'research_report_dates',
    'research_archive', 'save_report') and prosecdef), 'no security definer');
end $$;
rollback;
