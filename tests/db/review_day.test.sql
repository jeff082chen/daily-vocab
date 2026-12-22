\ir _helpers.sql
-- Review days (R10, R22): the owner's load decides whether today's lesson has new words or reviews old ones.
begin;
insert into auth.users(id,email) values ('00000000-0000-0000-0000-0000000000f1','owner-review@example.com');
update private.app_config set notify_user = '00000000-0000-0000-0000-0000000000f1';
insert into public.user_settings(user_id,review_limit) values ('00000000-0000-0000-0000-0000000000f1',30);
-- 40 old shared words, all due today, weakest first by slug (lower stability = lower recall).
insert into public.words(slug,word,zh,added)
select 'rv-'||lpad(i::text,2,'0'), 'rv '||i, '舊', pg_temp.today()-30 from generate_series(1,40) i;
insert into public.words(slug,word,zh,added,owner,origin)
values ('mine','mine','私',pg_temp.today()-30,'00000000-0000-0000-0000-0000000000f1','user');

create temp table payload as select jsonb_build_object(
  'mode', 'review',
  'topic', 'music',
  'weak', (select jsonb_agg('rv-'||lpad(i::text,2,'0') order by i) from generate_series(1,8) i),
  'words', '[]'::jsonb,
  'passage_en', (select string_agg('A **rv '||i||'** here.', ' ' order by i) from generate_series(1,8) i),
  'passage_zh', '複習',
  'hook', jsonb_build_object('title', 'Hook', 'url', 'https://example.com/hook', 'source', 'Example'),
  'comprehension', (select jsonb_agg(jsonb_build_object(
      'slug', 'rv-'||lpad(i::text,2,'0'), 'sentence', 'A **rv '||i||'** here.', 'stem', '這是＿＿。',
      'answer', '對'||i, 'distractors', jsonb_build_array('錯'||i, '也錯'||i), 'why', '說明') order by i)
    from generate_series(1,8) i)) as p;

create function pg_temp.rejects(p jsonb, pattern text) returns void language plpgsql as $$
begin
  perform private.publish_day(p, true);
  raise exception 'accepted, expected %', pattern;
exception when raise_exception then
  perform pg_temp.check(sqlerrm like pattern, sqlerrm || ' (expected ' || pattern || ')');
end $$;

do $$
declare
  u uuid := '00000000-0000-0000-0000-0000000000f1';
  t date := pg_temp.today();
  l jsonb;
  p jsonb := (select p from payload);
  r jsonb;
begin
  l := private.lesson_plan(t);
  perform pg_temp.check(l ->> 'mode' = 'new' and l -> 'review_words' = '[]', 'no cards: new-word day ' || l::text);

  -- 20 due cards: under the limit of 30.
  insert into public.user_cards(user_id,word_id,introduced_on,due,last_review,stability,difficulty,reps)
    select u, id, t-20, t, t-5, 1 + (substr(slug,4)::int) / 10.0, 5, 3 from public.words where slug like 'rv-%'
      and substr(slug,4)::int <= 20;
  insert into public.user_cards(user_id,word_id,introduced_on,due,last_review,stability,difficulty,reps)
    select u, id, t-20, t, t-5, 0.1, 5, 3 from public.words where slug = 'mine';
  l := private.lesson_plan(t);
  perform pg_temp.check(l @> '{"mode":"new","due":21}', 'under the limit stays new: ' || l::text);
  perform pg_temp.check(not (l -> 'review_words') ? 'mine', 'private words never go into the shared lesson');
  perform pg_temp.check(l -> 'review_words' -> 0 = '"rv-01"' and jsonb_array_length(l -> 'review_words') = 8,
                        'weakest eight shared words first: ' || l::text);

  -- 40 due: over the limit.
  insert into public.user_cards(user_id,word_id,introduced_on,due,last_review,stability,difficulty,reps)
    select u, id, t-20, t, t-5, 1 + (substr(slug,4)::int) / 10.0, 5, 3 from public.words where slug like 'rv-%'
      and substr(slug,4)::int > 20;
  l := private.lesson_plan(t);
  perform pg_temp.check(l @> '{"mode":"review","due":41,"limit":30}', 'over the limit: review day ' || l::text);
  perform pg_temp.check((private.scheduler_context() -> 'lesson') = l, 'scheduler_context carries the plan');

  -- Publishing has to follow the mode.
  perform pg_temp.rejects(p - 'mode', '%today is a review day%');
  perform pg_temp.rejects(p || '{"mode":"later"}', '%mode must be%');
  perform pg_temp.rejects(jsonb_set(p, '{words}', '[{"slug":"x"}]'), '%has no new words%');
  perform pg_temp.rejects(jsonb_set(p, '{weak}', (p -> 'weak') - 7 - 6 - 5), '%needs 6 to 8 weak words%');
  perform pg_temp.rejects(jsonb_set(p, '{weak,0}', '"mine"'), '%old words the owner is reviewing%');
  perform pg_temp.rejects(jsonb_set(p, '{comprehension}', (p -> 'comprehension') - 0), '%one item per target word%');
  r := private.publish_day(p - 'words', true);
  perform pg_temp.check(r @> '{"valid":true,"mode":"review"}', 'words may be left out: ' || r::text);

  -- Reviewing during the run changes neither the mode nor what is accepted.
  update public.user_cards set due = t + 4, last_review = t, stability = stability + 3 where user_id = u;
  perform pg_temp.check(private.lesson_plan(t) @> '{"mode":"review","due":41}', 'reviews do not flip the mode');
  r := private.publish_day(p);
  perform pg_temp.check(r @> '{"mode":"review","words":[],"weak":8}', 'published: ' || r::text);
  perform pg_temp.check((select cardinality(new_words) = 0 and cardinality(weak) = 8 from public.days where date = t),
                        'stored without new words');

  -- The owner's page: no lesson words today, and it knows why.
  perform set_config('request.jwt.claim.sub', u::text, true);
  perform public.start_todays_words();
  r := public.today_plan();
  perform pg_temp.check(r @> '{"review_day":true,"lesson":0}', 'owner plan on a review day: ' || r::text);

  -- Tomorrow the words used today are rested.
  l := private.lesson_plan(t + 1);
  perform pg_temp.check(not (l -> 'review_words') ?| (select array_agg(x) from jsonb_array_elements_text(p -> 'weak') x),
                        'used words rest for a week: ' || l::text);
end $$;
rollback;

-- Fewer than three weak shared words: the day stays a new-word day however high the load.
begin;
insert into auth.users(id,email) values ('00000000-0000-0000-0000-0000000000f2','owner-few@example.com');
update private.app_config set notify_user = '00000000-0000-0000-0000-0000000000f2';
insert into public.user_settings(user_id,review_limit) values ('00000000-0000-0000-0000-0000000000f2',5);
insert into public.words(slug,word,zh,added) select 'few-'||i, 'few '||i, '舊', pg_temp.today()-30 from generate_series(1,10) i;
insert into public.user_cards(user_id,word_id,introduced_on,due,last_review,stability,difficulty,reps,suspended)
  select '00000000-0000-0000-0000-0000000000f2', id, pg_temp.today()-20, pg_temp.today(), pg_temp.today()-5,
         1, 5, 3, slug <> 'few-1' and slug <> 'few-2' and slug not in ('few-3','few-4','few-5','few-6','few-7','few-8')
    from public.words where slug like 'few-%';
update public.user_cards set stability = 1000 where word_id in (select id from public.words where slug in ('few-3','few-4','few-5','few-6','few-7','few-8'));
do $$
declare l jsonb := private.lesson_plan(pg_temp.today());
begin
  perform pg_temp.check(l @> '{"mode":"new","due":8}' and jsonb_array_length(l -> 'review_words') = 2,
                        'two candidates are not enough: ' || l::text);
end $$;
rollback;
