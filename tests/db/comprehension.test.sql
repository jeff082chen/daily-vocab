\ir _helpers.sql
-- Reading comprehension items (R43): validated with the lesson, optional in publish_day, backfilled by save_comprehension.
begin;
create temp table payload as select jsonb_build_object(
  'topic', 'music',
  'weak', jsonb_build_array('alpha'),
  'passage_en', 'A **one** and a **two**. Then a **three**, a **four** and a **five**. Old **alpha** too.',
  'passage_zh', '一二三四五',
  'hook', jsonb_build_object('title', 'Hook', 'url', 'https://example.com/hook', 'source', 'Example'),
  'words', (select jsonb_agg(jsonb_build_object(
      'slug', s, 'word', s, 'ipa', '/x/', 'pos', 'n.', 'zh', '字', 'en_def', 'def', 'nuance', '辨析', 'context', '情境',
      'collocations', jsonb_build_array('a ' || s, s || ' b', 'c ' || s),
      'examples', jsonb_build_array(jsonb_build_object('en', 'the **' || s || '** here', 'zh', '例')),
      'source', jsonb_build_object('title', 'Src', 'url', 'https://example.com/' || s)))
    from unnest(array['one', 'two', 'three', 'four', 'five']) s),
  'comprehension', (select jsonb_agg(jsonb_build_object(
      'slug', s, 'sentence', '**' || s || '**', 'stem', '這是＿＿。', 'answer', '對的' || s,
      'distractors', jsonb_build_array('錯的' || s, '也錯' || s), 'why', '說明'))
    from unnest(array['one', 'two', 'three', 'four', 'five', 'alpha']) s)) as p;

create function pg_temp.rejects(p jsonb, pattern text) returns void language plpgsql as $$
begin
  perform private.publish_day(p, true);
  raise exception 'accepted, expected %', pattern;
exception when raise_exception then
  perform pg_temp.check(sqlerrm like pattern, sqlerrm || ' (expected ' || pattern || ')');
end $$;

do $$
declare
  p jsonb := (select p from payload);
  r jsonb;
begin
  r := private.publish_day(p, true);
  perform pg_temp.check(r ->> 'valid' = 'true', 'dry run with items validates');
  r := private.publish_day(p - 'comprehension', true);
  perform pg_temp.check(r ->> 'valid' = 'true', 'items stay optional for older instructions');
  r := private.publish_day(p || '{"comprehension": null}', true);
  perform pg_temp.check(r ->> 'valid' = 'true', 'null items are accepted');

  perform pg_temp.rejects(jsonb_set(p, '{comprehension}', (p -> 'comprehension') - 5), '%one item per target word (5 of 6)%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,5,slug}', '"one"'), '%appears more than once%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,0,slug}', '"zeta"'), '%not a word of this lesson%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,0,sentence}', '"A **one** and a **two**, then"'), '%verbatim%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,0,sentence}', '"Then a"'), '%must mark the target%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,0,stem}', '"沒有空格"'), '%blank%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,0,distractors}', '["x"]'), '%exactly 2%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,0,distractors}', '["x", 3]'), '%exactly 2%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,0,distractors}', '["對的one", "x"]'), '%must all differ%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension,0}', (p -> 'comprehension' -> 0) - 'why'), '%needs a non-empty "why"%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension}', '{}'), '%must be an array%');
  perform pg_temp.check(not exists (select 1 from public.words where slug = 'one'), 'rejected payloads write nothing');

  r := private.publish_day(p);
  perform pg_temp.check((r ->> 'comprehension')::int = 6, 'publish reports items: ' || r::text);
  perform pg_temp.check((select jsonb_array_length(comprehension) from public.days where date = pg_temp.today()) = 6, 'items stored');
end $$;

-- Backfill for an older lesson, without and then with replace.
do $$
declare
  p jsonb := (select p from payload);
  r jsonb;
begin
  update public.days set comprehension = null where date = pg_temp.today();
  r := private.save_comprehension(pg_temp.today(), p -> 'comprehension');
  perform pg_temp.check(r ->> 'saved' = 'true' and (r ->> 'items')::int = 6, 'backfill saved');
  begin
    perform private.save_comprehension(pg_temp.today(), p -> 'comprehension');
    raise exception 'overwrote without replace';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%already has%', sqlerrm);
  end;
  r := private.save_comprehension(pg_temp.today(), jsonb_set(p -> 'comprehension', '{0,why}', '"新說明"'), replace => true);
  perform pg_temp.check((select comprehension -> 0 ->> 'why' from public.days where date = pg_temp.today()) = '新說明', 'replaced');
  begin
    perform private.save_comprehension(pg_temp.today(), (p -> 'comprehension') - 0, replace => true);
    raise exception 'incomplete backfill accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%one item per target word%', sqlerrm);
  end;
  begin
    perform private.save_comprehension(pg_temp.today() - 400, p -> 'comprehension');
    raise exception 'missing lesson accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like 'no lesson%', sqlerrm);
  end;
end $$;

-- Members read the items with the lesson but cannot call the writers.
set local role authenticated;
do $$
begin
  perform pg_temp.check(has_column_privilege('public.days', 'comprehension', 'select'), 'members read items');
  perform pg_temp.check(not has_function_privilege('private.save_comprehension(date, jsonb, boolean)', 'execute'), 'no backfill for members');
  perform pg_temp.check(not has_function_privilege('private.check_comprehension(jsonb, text, text[])', 'execute'), 'no validator for members');
end $$;
rollback;
