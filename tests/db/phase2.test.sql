\ir _helpers.sql
-- Phase 2: backlog-aware intake (R10, R11), self-added words (R13-R17), feedback (R38), source policy (R25).
begin;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000c1', 'c1@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'd1@example.com');
-- 40 shared words that nobody has started, the oldest first.
insert into public.words (slug, word, zh, added)
select 'pool-' || lpad(i::text, 2, '0'), 'pool' || i, '池', pg_temp.today() - 60 + i from generate_series(1, 40) i;

-- A full issue plus one older word gives six automatic starts.
insert into public.days (date, new_words)
select pg_temp.today(), array_agg(id order by slug) from public.words where slug between 'pool-31' and 'pool-35';
-- Intake follows the review load.
do $$
declare
  c uuid := '00000000-0000-0000-0000-0000000000c1';
  plan jsonb;
  n int;
begin
  perform set_config('request.jwt.claim.sub', c::text, true);
  insert into public.user_settings (user_id, daily_new_max, review_limit) values (c, 5, 10);

  -- No backlog: the full cap.
  perform public.start_todays_words(); plan := public.today_plan();
  perform pg_temp.check((plan ->> 'auto')::int = 5 and (plan ->> 'started')::int = 6, 'full cap without backlog: ' || plan::text);

  -- 14 cards due today (load 1.4 x limit): three lesson slots, but cards already started stay.
  insert into public.user_cards (user_id, word_id, introduced_on, due)
  select c, w.id, pg_temp.today() - 10, pg_temp.today() from public.words w
   where w.slug like 'pool-%' and not exists (select 1 from public.user_cards u where u.user_id = c and u.word_id = w.id)
   order by w.slug limit 14;
  perform public.start_todays_words(); plan := public.today_plan();
  perform pg_temp.check((plan ->> 'due_left')::int = 14 and (plan ->> 'auto')::int = 3, 'reduced cap at 1.4x load: ' || plan::text);
  perform pg_temp.check((plan ->> 'started')::int = 6, 'started words are not removed: ' || plan::text);

  -- Manual extra words on top of the automatic amount.
  plan := public.set_intake(p_extra => 5);
  perform pg_temp.check((plan ->> 'target')::int = 8 and (plan ->> 'started')::int = 8, 'extra words: ' || plan::text);
  plan := public.set_intake(p_skip => false);
  perform pg_temp.check((plan ->> 'extra')::int = 5, 'a null argument keeps the other value: ' || plan::text);

  -- Skip today: untouched new cards go away, a card with an event stays.
  insert into public.review_log (id, user_id, word_id, kind, reviewed_at)
  select gen_random_uuid(), c, word_id, 'known', now() from public.user_cards
   where user_id = c and introduced_on = pg_temp.today() order by word_id limit 1;
  plan := public.set_intake(p_skip => true);
  perform pg_temp.check((plan ->> 'target')::int = 0 and (plan ->> 'started')::int = 1, 'skip keeps only touched cards: ' || plan::text);
  plan := public.set_intake(p_skip => false);
  perform pg_temp.check((plan ->> 'started')::int = 8, 'unskip restores the intake: ' || plan::text);

  -- At twice the limit, no new words at all.
  insert into public.user_cards (user_id, word_id, introduced_on, due)
  select c, w.id, pg_temp.today() - 10, pg_temp.today() - 1 from public.words w
   where w.slug like 'pool-%' and not exists (select 1 from public.user_cards u where u.user_id = c and u.word_id = w.id)
   order by w.slug limit 6;
  plan := private.intake_plan(c, pg_temp.today());
  perform pg_temp.check((plan ->> 'auto')::int = 0, 'no new words at 2x load: ' || plan::text);
end $$;

-- Self-added words.
do $$
declare
  c uuid := '00000000-0000-0000-0000-0000000000c1';
  d uuid := '00000000-0000-0000-0000-0000000000d1';
  r public.word_requests;
  r2 public.word_requests;
  r3 public.word_requests;
  res jsonb;
  n int;
begin
  perform pg_temp.check(private.slugify('  Take   Stock ') = 'take-stock', 'slugify');
  perform pg_temp.check(private.slugify('中文') is null, 'slugify of non-English is null');

  perform set_config('request.jwt.claim.sub', d::text, true);
  r := public.add_word('Pool-40');
  perform pg_temp.check(r.status = 'done' and r.word_id is not null, 'an existing word is linked at once (R15)');
  r2 := public.add_word('serendipity', 'It was pure serendipity.', 'https://example.com/a', 'from a novel');
  perform pg_temp.check(r2.status = 'pending' and r2.word_id is null, 'a new word waits for material');
  r3 := public.add_word('asdfgh');

  -- The requested word gets a separate custom slot.
  perform public.start_todays_words();
  perform pg_temp.check(exists (select 1 from public.user_cards where user_id = d and word_id = r.word_id
                                   and introduced_on = pg_temp.today()), 'requested word starts first');

  -- The scheduler sees every member's pending requests.
  res := private.scheduler_context();
  perform pg_temp.check(jsonb_array_length(res -> 'requests') = 2, 'pending requests listed: ' || (res -> 'requests')::text);

  res := private.fulfill_request(jsonb_build_object('request_id', r2.id, 'word', jsonb_build_object(
    'slug', 'serendipity', 'word', 'serendipity', 'ipa', '/x/', 'pos', 'n.', 'zh', '意外發現', 'en_def', 'luck',
    'nuance', '辨析', 'context', '情境', 'collocations', jsonb_build_array('pure serendipity', 'by serendipity'),
    'examples', jsonb_build_array(jsonb_build_object('en', 'It was pure **serendipity**.', 'zh', '純屬巧合。')),
    'source', jsonb_build_object('title', 'Novel', 'url', 'https://example.com/a'))));
  perform pg_temp.check(res ->> 'status' = 'done' and res ->> 'unlisted_domain' = 'example.com', 'fulfilled: ' || res::text);
  perform pg_temp.check((select owner from public.words where slug = 'serendipity') = d, 'personal word owned by D');
  res := private.fulfill_request(jsonb_build_object('request_id', r3.id, 'needs_confirmation', '你是不是想輸入 ashtray？'));
  perform pg_temp.check((select status from public.word_requests where id = r3.id) = 'needs_confirmation', 'needs confirmation');
  begin
    perform private.fulfill_request(jsonb_build_object('request_id', r3.id, 'existing_slug', 'pool-01'));
    raise exception 'resolved a request twice';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%not pending%', sqlerrm);
  end;

  -- Blocked sources are refused.
  r2 := public.add_word('ubiquitous');
  begin
    perform private.fulfill_request(jsonb_build_object('request_id', r2.id, 'word', jsonb_build_object(
      'slug', 'ubiquitous', 'word', 'ubiquitous', 'ipa', '/x/', 'pos', 'adj.', 'zh', '無所不在', 'en_def', 'everywhere',
      'nuance', '辨析', 'context', '情境', 'collocations', jsonb_build_array('a', 'b'),
      'examples', jsonb_build_array(jsonb_build_object('en', 'It is **ubiquitous**.', 'zh', '到處都是。')),
      'source', jsonb_build_object('title', 'Syndicated', 'url', 'https://news.yahoo.com/x'))));
    raise exception 'blocked source accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like '%blocked source (news.yahoo.com)%', sqlerrm);
  end;
  perform pg_temp.check(private.source_status('https://www.reuters.com/markets/x') = 'allow', 'www prefix stripped');
  perform pg_temp.check(private.source_status('https://edition.bbc.co.uk/x') = 'allow', 'subdomain inherits allow');
  perform pg_temp.check(private.source_status('https://somefarm.example/x') = 'unlisted', 'unlisted domain');
  perform pg_temp.check(private.source_status('https://www.sec.gov/x') = 'allow', 'government sources allowed');
  perform pg_temp.check(private.source_status('https://finance.yahoo.com/x') = 'block', 'aggregator blocked');
  perform pg_temp.check(private.source_status('https://notreuters.com/x') = 'unlisted', 'suffix match needs a dot');
end $$;

-- Members only see and edit their own requests and feedback.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', true);
do $$
declare n int;
begin
  perform pg_temp.check((select count(*) from public.word_requests) = 0, 'C sees none of D''s requests');
  perform pg_temp.check(not exists (select 1 from public.words where slug = 'serendipity'), 'C cannot see D''s word');
  begin
    insert into public.word_feedback (word_id, kind) select id, 'too_easy' from public.words where slug = 'serendipity';
    get diagnostics n = row_count;
    perform pg_temp.check(n = 0, 'no feedback on an invisible word');
  end;
  insert into public.word_feedback (word_id, kind) select id, 'too_obscure' from public.words where slug = 'pool-02';
  insert into public.word_feedback (word_id, kind) select id, 'too_easy' from public.words where slug = 'pool-02'
    on conflict (user_id, word_id) do update set kind = excluded.kind;
  perform pg_temp.check((select kind from public.word_feedback) = 'too_easy', 'feedback can be changed');
  begin
    insert into public.word_requests (input) values ('sneaky');
    raise exception 'direct insert into word_requests allowed';
  exception when insufficient_privilege then null; end;
  begin
    perform private.scheduler_context();
    raise exception 'member can call the scheduler API';
  exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d1', true);
do $$
declare n int;
begin
  -- Editing an open request sends it back to the queue; a done request cannot be edited or deleted.
  update public.word_requests set input = 'ashtray', status = 'pending', updated_at = now() where input = 'asdfgh';
  get diagnostics n = row_count;
  perform pg_temp.check(n = 1, 'open request edited');
  update public.word_requests set note = 'x' where input = 'Pool-40';
  get diagnostics n = row_count;
  perform pg_temp.check(n = 0, 'done request is not editable');
  delete from public.word_requests where input = 'Pool-40';
  get diagnostics n = row_count;
  perform pg_temp.check(n = 0, 'done request is not deletable');
  begin
    update public.word_requests set status = 'done' where input = 'ashtray';
    raise exception 'member marked a request done';
  exception when insufficient_privilege or check_violation then null; end;
end $$;
reset role;

do $$
declare res jsonb := private.scheduler_context();
begin
  perform pg_temp.check(res -> 'feedback' @> '[{"slug": "pool-02", "kind": "too_easy", "members": 1}]', 'feedback in context: ' || (res -> 'feedback')::text);
  perform pg_temp.check(res -> 'requests' @> '[{"input": "ashtray"}]', 'edited request is pending again');
end $$;
rollback;
