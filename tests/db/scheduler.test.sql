\ir _helpers.sql
begin;
create temp table payload as select jsonb_build_object(
  'topic', 'music',
  'weak', jsonb_build_array('alpha'),
  'passage_en', 'A **one** and a **two** and a **three**, a **four** and a **five**.',
  'passage_zh', '一二三四五',
  'hook', jsonb_build_object('title', 'Hook', 'url', 'https://example.com/hook', 'source', 'Example'),
  'words', (select jsonb_agg(jsonb_build_object(
      'slug', s, 'word', s, 'ipa', '/x/', 'pos', 'n.', 'zh', '字', 'en_def', 'def', 'nuance', '辨析', 'context', '情境',
      'collocations', jsonb_build_array('a ' || s, s || ' b', 'c ' || s),
      'examples', jsonb_build_array(jsonb_build_object('en', 'the **' || s || '** here', 'zh', '例')),
      'source', jsonb_build_object('title', 'Src', 'url', 'https://example.com/' || s)))
    from unnest(array['one', 'two', 'three', 'four', 'five']) s)) as p;

do $$
declare
  p jsonb := (select p from payload);
  r jsonb;
begin
  r := private.publish_day(p, true);
  perform pg_temp.check(r ->> 'valid' = 'true', 'dry run validates');
  perform pg_temp.check(r -> 'unlisted_domains' = '["example.com"]', 'dry run reports unlisted source domains: ' || r::text);
  perform pg_temp.check(not exists (select 1 from public.words where slug = 'one'), 'dry run writes nothing');
  perform pg_temp.check(not (private.scheduler_context() ->> 'today_published')::boolean, 'not yet published');

  begin
    perform private.publish_day(jsonb_set(p, '{words,0,examples}', '[{"en": "no marker", "zh": "x"}]'));
    raise exception 'example without marker accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%every example needs%', sqlerrm);
  end;
  -- Missing fields are rejected, not skipped (a missing key used to slip through "null <> 'array'").
  begin
    perform private.publish_day(p - 'words', true);
    raise exception 'payload without words accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like 'words must be%', sqlerrm);
  end;
  begin
    perform private.publish_day(jsonb_set(p, '{words,0}', (p -> 'words' -> 0) - 'examples'), true);
    raise exception 'word without examples accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%examples must be%', sqlerrm);
  end;
  begin
    perform private.publish_day(jsonb_set(p, '{words,0}', (p -> 'words' -> 0) - 'collocations'), true);
    raise exception 'word without collocations accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%collocations must be%', sqlerrm);
  end;
  begin
    perform private.publish_day(jsonb_set(p, '{words,0,collocations}', '["a", 1]'), true);
    raise exception 'non-string collocation accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%collocations must be%', sqlerrm);
  end;
  begin
    perform private.publish_day(jsonb_set(p, '{words,0,examples}', '[{"en": "the **one**"}]'), true);
    raise exception 'example without zh accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%every example needs%', sqlerrm);
  end;
  begin
    perform private.publish_day(jsonb_set(p, '{words,1,source,url}', '"http://insecure.example.com"'));
    raise exception 'http url accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%https://%', sqlerrm);
  end;
  begin
    perform private.publish_day(jsonb_set(p, '{words,2,slug}', '"alpha"'));
    raise exception 'duplicate word accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%already exists%', sqlerrm);
  end;
  begin
    perform private.publish_day(jsonb_set(p, '{topic}', '"cooking"'));
    raise exception 'unknown topic accepted';
  exception when check_violation then null; end;

  r := private.publish_day(p);
  perform pg_temp.check(jsonb_array_length(r -> 'words') = 5, 'published');
  perform pg_temp.check((select cardinality(new_words) from public.days where date = pg_temp.today()) = 5, 'day row');
  perform pg_temp.check((select added from public.words where slug = 'three') = pg_temp.today(), 'added today');
  perform pg_temp.check((private.scheduler_context() ->> 'today_published')::boolean, 'now published');
  begin
    perform private.publish_day(p);
    raise exception 'published twice';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%already published%', sqlerrm);
  end;

  r := private.scheduler_context();
  perform pg_temp.check(r ? 'existing_slugs' and r ? 'leeches' and r ? 'owner_stats' and r ? 'weak_words', 'context keys');
  perform pg_temp.check(r -> 'existing_slugs' ? 'three', 'context lists slugs');
  perform pg_temp.check((r -> 'leeches' -> 0 ->> 'slug') = 'beta', 'fixture leech listed');
  perform pg_temp.check((r -> 'owner_stats' ->> 'leeches')::int = 1, 'owner stats');
end $$;
rollback;
