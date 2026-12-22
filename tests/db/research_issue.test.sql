\ir _helpers.sql
-- Structured research issues: validation, the one rendered layout, the flattened payload and the history cards.
begin;
create function pg_temp.fails(sql text, pattern text) returns boolean language plpgsql as $$
begin execute sql; return false;
exception when others then
  if sqlerrm !~ pattern then raise exception 'expected error matching %, got: %', pattern, sqlerrm; end if;
  return true;
end $$;
create function pg_temp.run(d date) returns uuid language sql as $$
  insert into ai_research.runs (report_date, agent) values (d, 'test') returning id $$;
create function pg_temp.src(url text, published text default '2000-02-01') returns jsonb language sql as $$
  select jsonb_build_object('title', 'Paper ' || url, 'url', url, 'source', 'Lab', 'published', published) $$;
-- A valid issue: two research entries (one with two sources), two applied in tier order, one release.
create function pg_temp.issue() returns jsonb language sql as $$ select jsonb_build_object(
  'intro', '本期範圍延伸一天。',
  'entries', jsonb_build_array(
    jsonb_build_object('category','research','headline','合併兩篇','summary','兩篇一起看。','body', E'- 第一點\n- 第二點','limits','尚未同儕審查。',
      'topics', jsonb_build_array('eval'), 'sources', jsonb_build_array(pg_temp.src('https://a.example/1'), pg_temp.src('https://arxiv.org/abs/2402.00002v1', '2000-02-02'))),
    jsonb_build_object('category','research','headline','第二篇','summary','結論二。','limits','單一作者。','sources', jsonb_build_array(pg_temp.src('https://a.example/2'))),
    jsonb_build_object('category','applied','tier',1,'coverage',jsonb_build_array('A1','A3'),'headline','框架 v2','summary','新增預算控制。','limits','廠商自測。',
      'sources', jsonb_build_array(pg_temp.src('https://a.example/3'))),
    jsonb_build_object('category','applied','tier',3,'coverage',jsonb_build_array('C1'),'headline','模型比較','summary','成本差三倍。','limits','榜單均價。',
      'sources', jsonb_build_array(pg_temp.src('https://a.example/4'))),
    jsonb_build_object('category','release','vendor','Lab','status','正式可用','headline','Model 2','summary','新增語音。',
      'sources', jsonb_build_array(pg_temp.src('https://a.example/5')))),
  'coverage_notes', (select jsonb_object_agg(code, '查過 ' || code || '，沒有合格內容。') from ai_research.coverage_directions() where code not in ('A1','A3','C1')),
  'vendors', jsonb_build_array(jsonb_build_object('vendor','Lab','result','收錄 #5'), jsonb_build_object('vendor','Other | Co','result','沒有範圍內發布')),
  'limitations', jsonb_build_array('某站無法載入。')) $$;

do $$ begin
  perform pg_temp.check(cardinality(ai_research.issue_problems('2000-02-03', pg_temp.issue())) = 0,
    'valid issue: ' || array_to_string(ai_research.issue_problems('2000-02-03', pg_temp.issue()), '; '));
end $$;

-- All problems come back together, so one retry can fix them.
do $$ declare p text[]; joined text; begin
  p := ai_research.issue_problems('2000-02-03',
    jsonb_set(jsonb_set(jsonb_set(pg_temp.issue() - 'vendors' || '{"extra":1}', '{coverage_notes}', '{"B2":"x"}'),
      '{entries,1,sources,0,url}', '"http://insecure.example"'),
      '{entries,4,category}', '"research"'));
  joined := array_to_string(p, ' | ');
  perform pg_temp.check(joined ~ 'unknown top-level key "extra"', 'unknown key: ' || joined);
  perform pg_temp.check(joined ~ 'entry 2 source 1: url must be an https URL', 'https: ' || joined);
  perform pg_temp.check(joined ~ 'entry 5: entries must be ordered', 'order: ' || joined);
  perform pg_temp.check(joined ~ 'entry 5: vendor and status are for release entries only', 'release fields: ' || joined);
  perform pg_temp.check(joined ~ 'entry 5: limits is required for research', 'limits: ' || joined);
  perform pg_temp.check(joined ~ 'coverage_notes.A2 is required', 'uncovered direction needs a note: ' || joined);
  perform pg_temp.check(joined !~ 'coverage_notes.A1', 'covered direction needs no note');
  perform pg_temp.check(joined ~ 'vendors must be', 'vendors: ' || joined);
  perform pg_temp.check(cardinality(p) >= 8, 'several problems at once: ' || joined);

  joined := array_to_string(ai_research.issue_problems('2000-02-03', jsonb_set(jsonb_set(jsonb_set(jsonb_set(pg_temp.issue(),
    '{entries,2,tier}', '3'), '{entries,3,tier}', '1'), '{entries,3,coverage}', '["Z9"]'), '{entries,1,sources,0,published}', '"2000-02-30"')), ' | ');
  perform pg_temp.check(joined ~ 'entry 4: applied entries must be ordered by tier', 'tier order: ' || joined);
  perform pg_temp.check(joined ~ 'unknown coverage direction "Z9"', 'coverage code: ' || joined);
  perform pg_temp.check(joined ~ 'entry 2 source 1: published must be YYYY-MM-DD', 'invalid date: ' || joined);
  perform pg_temp.check(array_to_string(ai_research.issue_problems('2000-01-01', pg_temp.issue()), ' ') ~ 'published is after the report date', 'future source');
  perform pg_temp.check(ai_research.issue_problems('2000-02-03', '[]') = array['content must be a JSON object'], 'not an object');
  perform pg_temp.check(ai_research.issue_problems('2000-02-03', '{"entries":[]}') @> array['entries must be a non-empty array'], 'no entries');
  perform pg_temp.check(array_to_string(ai_research.issue_problems('2000-02-03', jsonb_set(pg_temp.issue(), '{entries,0,headline}', to_jsonb(E'a\nb'::text))), ' ') ~ 'headline must be one line', 'one-line headline');
end $$;

-- Saving: one rendered layout, a payload row per source, notes from the summaries.
select pg_temp.run('2000-02-03') as run1 \gset
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_issue(%L, '2000-02-03', '2000-02-01', '2000-02-03', %L)$s$,
  :'run1', jsonb_set(pg_temp.issue(), '{entries,0,summary}', '""')), 'Invalid content \(1 problems\): entry 1: summary is required'), 'invalid content refused');
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_issue(%L, '2000-02-03', '2000-02-04', '2000-02-03', %L)$s$,
  :'run1', pg_temp.issue()), 'Invalid window'), 'window checked');
select pg_temp.check(ai_research.save_issue(:'run1', '2000-02-03', '2000-02-01', '2000-02-03', pg_temp.issue())
  = '{"status":"saved","report_date":"2000-02-03","items":6,"entries":5,"sources":6}', 'saved');
do $$ declare r ai_research.reports%rowtype; md text; begin
  select * into r from ai_research.reports where report_date = '2000-02-03';
  md := r.markdown;
  perform pg_temp.check(r.content = pg_temp.issue(), 'content kept as sent');
  perform pg_temp.check(md = ai_research.render_issue('2000-02-01', '2000-02-03', pg_temp.issue()), 'markdown is the rendering');
  perform pg_temp.check(md like E'本期範圍延伸一天。\n\n## 研究動態\n\n### 1. 合併兩篇\n\n%', 'opening: ' || left(md, 200));
  perform pg_temp.check(strpos(md, E'來源：Lab｜發布日期：2000-02-01、2000-02-02\n\n- [Paper https://a.example/1](https://a.example/1)（Lab）\n- [Paper https://arxiv.org/abs/2402.00002v1](https://arxiv.org/abs/2402.00002v1)（Lab）\n\n**結論') > 0, 'several sources as bullets');
  perform pg_temp.check(strpos(md, '來源：Lab｜發布日期：2000-02-01｜原文：[Paper https://a.example/2](https://a.example/2)') > 0, 'one source on one line');
  perform pg_temp.check(strpos(md, E'**結論：** 兩篇一起看。\n\n- 第一點\n- 第二點\n\n**限制：** 尚未同儕審查。') > 0, 'research entry body');
  perform pg_temp.check(strpos(md, E'## 應用層面的新評測與新方向\n\n### 第一優先\n\n### 3. 框架 v2') > 0, 'applied tier heading');
  perform pg_temp.check(strpos(md, E'### 第三優先\n\n### 4. 模型比較') > 0, 'skipped tier is not rendered');
  perform pg_temp.check(strpos(md, '**對應方向：** A1 agent 架構與 harness、A3 開源 agent 框架') > 0, 'directions');
  perform pg_temp.check(strpos(md, E'| A1 agent 架構與 harness | #3 |  |\n| A2 agent 能力與工程機制 | 未收錄 | 查過 A2，沒有合格內容。 |') > 0, 'coverage table rows are contiguous');
  perform pg_temp.check(strpos(md, E'## 前沿產品與模型發布\n\n### 5. Lab：Model 2\n\n') > 0 and strpos(md, '**狀態：** 正式可用') > 0, 'release');
  perform pg_temp.check(strpos(md, E'| 廠商 | 查核結果 |\n|---|---|\n| Lab | 收錄 #5 |\n| Other   Co | 沒有範圍內發布 |') > 0, 'vendor table, pipes removed from cells');
  perform pg_temp.check(md like E'%## 來源與工具限制\n\n- 某站無法載入。\n', 'limitations last');
  perform pg_temp.check(position('主題覆蓋檢核' in md) < position('## 前沿產品' in md), 'coverage check closes the applied section');
  perform pg_temp.check(jsonb_array_length(r.payload) = 6, 'payload per source');
  perform pg_temp.check((select count(*) from ai_research.report_items where report_date = '2000-02-03') = 6, 'linked per source');
  perform pg_temp.check((select array_agg(distinct ri.note) from ai_research.report_items ri join ai_research.items i on i.id = ri.item_id
    where ri.report_date = '2000-02-03' and ri.rank = 1) = array['兩篇一起看。'], 'note is the summary for every source of an entry');
  perform pg_temp.check((select zh from ai_research.items where url = 'https://a.example/2') = '第二篇', 'zh is the headline');
  perform pg_temp.check((select arxiv_id from ai_research.items where url like '%2402.00002%') = '2402.00002', 'arXiv id still derived');
  perform pg_temp.check((select status from ai_research.runs where id = (select id from ai_research.runs where report_date='2000-02-03')) = 'saved', 'run saved');
end $$;
-- Retrying the identical issue is safe; anything else for that date is refused.
select pg_temp.check(ai_research.save_issue(:'run1', '2000-02-03', '2000-02-01', '2000-02-03', pg_temp.issue())->>'status' = 'already_saved', 'idempotent');
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_issue(%L, '2000-02-03', '2000-02-01', '2000-02-03', %L)$s$,
  :'run1', jsonb_set(pg_temp.issue(), '{intro}', '"changed"')), 'already exists with different content'), 'no overwrite');

-- Later issues: a covered source needs an update_reason, as before.
select pg_temp.run('2000-02-06') as run2 \gset
create function pg_temp.next_issue(reason jsonb) returns jsonb language sql as $$ select jsonb_build_object(
  'entries', jsonb_build_array(jsonb_build_object('category','research','headline','再看一次','summary','v2 加了重現。','limits','同一團隊。',
    'update_reason', reason, 'sources', jsonb_build_array(pg_temp.src('https://huggingface.co/papers/2402.00002')))),
  'coverage_notes', (select jsonb_object_agg(code, '無') from ai_research.coverage_directions()),
  'vendors', '[{"vendor":"Lab","result":"無"}]'::jsonb) $$;
select pg_temp.check(pg_temp.fails(format($s$select ai_research.save_issue(%L, '2000-02-06', '2000-02-03', '2000-02-06', %L)$s$,
  :'run2', pg_temp.next_issue('null')), 'Previously covered'), 'duplicate refused');
select pg_temp.check(not exists (select 1 from ai_research.reports where report_date = '2000-02-06'), 'refused issue left nothing behind');
select pg_temp.check(ai_research.save_issue(:'run2', '2000-02-06', '2000-02-03', '2000-02-06', pg_temp.next_issue('"新增獨立重現"'))->>'status' = 'saved', 'update with reason');
do $$ declare md text := (select markdown from ai_research.reports where report_date = '2000-02-06'); begin
  perform pg_temp.check(strpos(md, '**新進展：** 新增獨立重現') > 0, 'update reason shown');
  perform pg_temp.check(strpos(md, E'## 前沿產品與模型發布\n\n本期沒有收錄項目。') > 0, 'empty release section still has the vendor check');
  perform pg_temp.check(strpos(md, '應用層面') = 0, 'no applied section when there are no applied entries');
end $$;

-- History cards: one per entry, with all of its sources.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ declare rows jsonb := public.research_archive(0, '', ''); first jsonb; begin
  perform pg_temp.check(jsonb_array_length(rows) = 6, 'one card per entry: ' || jsonb_array_length(rows));
  first := rows->0;
  perform pg_temp.check(first->>'report_date' = '2000-02-06' and first->>'update_reason' = '新增獨立重現', 'newest first');
  select r into first from jsonb_array_elements(rows) r where r->>'report_date' = '2000-02-03' and (r->>'rank')::int = 1;
  perform pg_temp.check(jsonb_array_length(first->'sources') = 2, 'both sources on the merged card');
  perform pg_temp.check(first->>'zh' = '合併兩篇' and first->>'note' = '兩篇一起看。' and first->>'published' = '2000-02-01', 'card fields');
  perform pg_temp.check(first->'topics' = '["eval"]', 'topics');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, '2402.00002', '')) = 2, 'search finds the entry in both issues');
  perform pg_temp.check(public.research_report('2000-02-03')->'content'->>'intro' = '本期範圍延伸一天。' and jsonb_array_length(public.research_report('2000-02-03')->'content'->'entries') = 5, 'report carries its content');
  perform pg_temp.check(jsonb_array_length(public.research_archive(0, '', 'release')) = 1, 'category filter');
  perform pg_temp.check(not has_function_privilege('ai_research.save_issue(uuid,date,date,date,jsonb)', 'EXECUTE'), 'readers cannot save');
  perform pg_temp.check(not has_function_privilege('ai_research.issue_problems(date,jsonb)', 'EXECUTE'), 'readers cannot call helpers');
end $$;
reset role;
do $$ begin
  perform pg_temp.check(not exists (select 1 from pg_proc where proname in ('save_issue','issue_problems','render_issue','render_coverage','coverage_directions') and prosecdef), 'no security definer');
  perform pg_temp.check(not has_function_privilege('anon', 'ai_research.save_issue(uuid,date,date,date,jsonb)', 'EXECUTE'), 'anon cannot save');
  perform pg_temp.check(not has_function_privilege('service_role', 'ai_research.render_issue(date,date,jsonb)', 'EXECUTE'), 'service_role cannot render');
end $$;
rollback;
