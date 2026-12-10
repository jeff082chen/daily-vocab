\ir _helpers.sql
-- The one-time import of the earlier Claude archive (supabase/data/ai_research_claude_archive.sql) goes
-- through save_report cleanly on a fresh database, and running it a second time changes nothing.
begin;
\ir ../../supabase/data/ai_research_claude_archive.sql
do $$ begin
  perform pg_temp.check((select count(*) from ai_research.reports) = 3, 'three issues');
  perform pg_temp.check((select count(*) from ai_research.items) = 34, '34 items');
  perform pg_temp.check((select count(*) from ai_research.report_items) = 34, '34 links');
  perform pg_temp.check((select array_agg(n order by d) from (select report_date d, count(*) n from ai_research.report_items group by 1) x)
    = array[8, 8, 18]::bigint[], 'items per issue');
end $$;
do $$ begin
  perform pg_temp.check((select count(*) filter (where category = 'research') from ai_research.report_items) = 20, 'research items');
  perform pg_temp.check((select count(*) filter (where category = 'applied') from ai_research.report_items) = 14, 'applied items');
  perform pg_temp.check((select count(*) from ai_research.runs where agent = 'claude-archive-import' and status = 'saved') = 3, 'runs saved');
  perform pg_temp.check((select count(*) from ai_research.items where arxiv_id is not null) = 19, 'arXiv ids from Hugging Face paper links');
  perform pg_temp.check(not exists (select 1 from ai_research.reports r
    where jsonb_array_length(r.payload) <> (select count(*) from ai_research.report_items i where i.report_date = r.report_date)), 'payload = links');
  perform pg_temp.check((select bool_and(markdown like '> 本期由原 Claude 排程%') from ai_research.reports), 'labelled as imported');
end $$;
\ir ../../supabase/data/ai_research_claude_archive.sql
do $$ begin
  perform pg_temp.check((select count(*) from ai_research.items) = 34 and (select count(*) from ai_research.runs) = 3, 'second run skips');
end $$;
-- What the reader sees.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  perform pg_temp.check(public.research_report()->>'report_date' = '2026-12-07', 'latest imported issue');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, 'looped transformer', '')) = 3, 'search across issues');
end $$;
rollback;
