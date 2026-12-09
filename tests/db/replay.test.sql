\ir _helpers.sql
begin;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'a@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'b@example.com');
insert into public.words (id, slug, word, zh, added) values
  ('10000000-0000-0000-0000-000000000001', 'hard-one', 'hard one', '一', pg_temp.today() - 60),
  ('10000000-0000-0000-0000-000000000002', 'order', 'order', '二', pg_temp.today() - 60),
  ('10000000-0000-0000-0000-000000000003', 'leech', 'leech', '三', pg_temp.today() - 60),
  ('10000000-0000-0000-0000-000000000004', 'misc', 'misc', '四', pg_temp.today() - 60);
insert into public.user_cards (user_id, word_id, introduced_on, due)
select u, w, pg_temp.today() - 60, pg_temp.today() - 59
  from unnest(array['00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1']::uuid[]) u,
       unnest(array['10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002',
                    '10000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000004']::uuid[]) w;

set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';

-- Requirement R3: "hard" on every due date keeps growing the interval (v1 got stuck at 2 days).
do $$
declare
  wid uuid := '10000000-0000-0000-0000-000000000001';
  day integer := -58; prev integer := 0; iv integer; n integer;
  c record;
begin
  for n in 1..8 loop
    select * into c from public.record_event(gen_random_uuid(), wid, 'grade', 2, false, pg_temp.at(day));
    iv := c.due - (pg_temp.today() + day);
    perform pg_temp.check(iv >= prev, format('hard interval shrank: %s -> %s', prev, iv));
    prev := iv; day := day + iv;
    exit when day >= 0;
  end loop;
  perform pg_temp.check(prev > 2, format('hard intervals stay at %s days', prev));
end $$;

-- Out-of-order arrival gives the same state as in-order arrival; undo restores the earlier state.
do $$
declare
  wid uuid := '10000000-0000-0000-0000-000000000002';
  a uuid := '00000000-0000-0000-0000-0000000000a1';
  b uuid := '00000000-0000-0000-0000-0000000000b1';
  grades int[] := array[3, 1, 2, 3, 3, 1, 3];
  offs int[] := array[-50, -47, -46, -44, -40, -30, -29];
  i int; ca record; cb record; before record; last_id uuid;
begin
  for i in 1..7 loop
    insert into public.review_log (id, user_id, word_id, kind, grade, reviewed_at)
    values (gen_random_uuid(), a, wid, 'grade', grades[i], pg_temp.at(offs[i]));
  end loop;
  for i in reverse 7..1 loop
    insert into public.review_log (id, user_id, word_id, kind, grade, reviewed_at)
    values (gen_random_uuid(), b, wid, 'grade', grades[i], pg_temp.at(offs[i]));
  end loop;
  select * into ca from public.user_cards where user_id = a and word_id = wid;
  select * into cb from public.user_cards where user_id = b and word_id = wid;
  perform pg_temp.check((ca.stability, ca.difficulty, ca.due, ca.lapses, ca.reps)
                        = (cb.stability, cb.difficulty, cb.due, cb.lapses, cb.reps), 'order independent');
  perform pg_temp.check(ca.lapses = 2 and ca.reps = 7, 'counts');

  before := ca;
  last_id := gen_random_uuid();
  perform public.record_event(last_id, wid, 'grade', 1, false, pg_temp.at(-5));
  perform public.record_event(last_id, wid, 'grade', 1, false, pg_temp.at(-5));   -- retried: no duplicate
  perform pg_temp.check((select count(*) from public.review_log where user_id = a and word_id = wid) = 8, 'idempotent');
  perform pg_temp.check((select lapses from public.user_cards where user_id = a and word_id = wid) = 3, 'event applied');
  perform public.undo_event(last_id);
  select * into ca from public.user_cards where user_id = a and word_id = wid;
  perform pg_temp.check((ca.stability, ca.difficulty, ca.due, ca.lapses) = (before.stability, before.difficulty, before.due, before.lapses),
                        'undo restores');
end $$;

-- Hints, leeches and clinics.
do $$
declare
  wid uuid := '10000000-0000-0000-0000-000000000003';
  a uuid := '00000000-0000-0000-0000-0000000000a1';
  c record; i int;
begin
  select * into c from public.record_event(gen_random_uuid(), wid, 'grade', 3, true, pg_temp.at(-20));
  perform pg_temp.check(c.last_grade = 2, 'hinted good is stored as hard');
  for i in 1..4 loop
    select * into c from public.record_event(gen_random_uuid(), wid, 'grade', 1, false, pg_temp.at(-20 + i));
    perform pg_temp.check(c.suspended = (i = 4), format('suspended only after the 4th again (i=%s)', i));
  end loop;
  perform pg_temp.check(c.leech_since = pg_temp.today() - 16, 'leech date');

  begin
    perform private.save_clinic(jsonb_build_object('user_id', a, 'slug', 'leech', 'clinic', jsonb_build_object(
      'diagnosis', 'x', 'contrast', '[]'::jsonb, 'examples', '[]'::jsonb,
      'quiz', jsonb_build_array(jsonb_build_object('q', '____', 'options', jsonb_build_array('a', 'b'), 'answer', 'c')))));
    raise exception 'bad quiz accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like 'quiz answer%', 'bad quiz rejected: ' || sqlerrm);
  end;
  begin
    perform private.save_clinic(jsonb_build_object('user_id', a, 'slug', 'leech', 'clinic', jsonb_build_object(
      'diagnosis', 'x', 'contrast', '[]'::jsonb, 'examples', '[]'::jsonb,
      'quiz', jsonb_build_array(jsonb_build_object('q', '____', 'answer', 'a')))));
    raise exception 'quiz without options accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like 'quiz answer%', 'quiz without options rejected: ' || sqlerrm);
  end;
  begin
    perform private.save_clinic(jsonb_build_object('user_id', a, 'slug', 'leech', 'clinic', jsonb_build_object(
      'diagnosis', 'x', 'examples', '[]'::jsonb,
      'quiz', jsonb_build_array(jsonb_build_object('q', '____', 'options', jsonb_build_array('a'), 'answer', 'a')))));
    raise exception 'clinic without contrast accepted';
  exception when raise_exception then
    perform pg_temp.check(sqlerrm like 'clinic needs%', 'clinic without contrast rejected: ' || sqlerrm);
  end;

  perform private.save_clinic(jsonb_build_object('user_id', a, 'slug', 'leech', 'clinic', jsonb_build_object(
    'diagnosis', 'x', 'contrast', '[]'::jsonb, 'examples', '[]'::jsonb,
    'quiz', jsonb_build_array(jsonb_build_object('q', '____', 'options', jsonb_build_array('a', 'b'), 'answer', 'a')))));
  select * into c from public.user_cards where user_id = a and word_id = wid;
  perform pg_temp.check(not c.suspended and c.lapses_at_clinic = 4 and c.clinic_count = 1
                        and c.due = pg_temp.today() + 1 and c.clinic ->> 'date' = pg_temp.today()::text, 'clinic resets');
  for i in 1..3 loop
    perform public.record_event(gen_random_uuid(), wid, 'grade', 1, false, now() + i * interval '1 minute');
  end loop;
  perform pg_temp.check(not (select suspended from public.user_cards where user_id = a and word_id = wid), '3 lapses after clinic: not yet');
  perform public.record_event(gen_random_uuid(), wid, 'grade', 1, false, now() + interval '4 minutes');
  perform pg_temp.check((select suspended from public.user_cards where user_id = a and word_id = wid), '4 lapses after clinic: leech again');
  perform pg_temp.check((select clinic is not null from public.user_cards where user_id = a and word_id = wid), 'clinic content kept');
end $$;

-- Manual events, preview, settings.
do $$
declare
  wid uuid := '10000000-0000-0000-0000-000000000004';
  a uuid := '00000000-0000-0000-0000-0000000000a1';
  c record; due_before date;
begin
  select * into c from public.record_event(gen_random_uuid(), wid, 'known', null, false, pg_temp.at(-1));
  perform pg_temp.check(c.known and c.manual_known and c.due >= pg_temp.today() + 50, 'known');
  select * into c from public.record_event(gen_random_uuid(), wid, 'relearn', null, false, now());
  perform pg_temp.check(not c.manual_known and c.due = pg_temp.today() + 1, 'relearn');
  select * into c from public.record_event(gen_random_uuid(), wid, 'archive', null, false, now());
  perform pg_temp.check(c.archived, 'archive');
  select * into c from public.record_event(gen_random_uuid(), wid, 'unarchive', null, false, now());
  perform pg_temp.check(not c.archived, 'unarchive');

  select * into c from public.my_cards where word_id = '10000000-0000-0000-0000-000000000002';
  perform pg_temp.check((c.preview ->> '1')::date >= pg_temp.today() + 1
                        and (c.preview ->> '1')::date <= (c.preview ->> '2')::date
                        and (c.preview ->> '2')::date <= (c.preview ->> '3')::date, 'preview ordered: ' || c.preview::text);

  due_before := (select due from public.user_cards where user_id = a and word_id = '10000000-0000-0000-0000-000000000002');
  insert into public.user_settings (user_id, desired_retention) values (a, 0.8);
  perform pg_temp.check((select due from public.user_cards where user_id = a and word_id = '10000000-0000-0000-0000-000000000002')
                        > due_before, 'lower retention target lengthens intervals');
end $$;

-- Intake: personal words first, a shared duplicate of a personal word is skipped, idempotent per day.
do $$
declare
  b uuid := '00000000-0000-0000-0000-0000000000b1';
  n int;
begin
  perform set_config('request.jwt.claim.sub', b::text, true);
  insert into public.words (slug, owner, origin, word, zh, added) values ('mine', b, 'user', 'mine', '我的', pg_temp.today());
  insert into public.words (slug, word, zh, added) values ('mine', 'mine', '共享', pg_temp.today() - 1);
  perform public.start_todays_words(); n := (select count(*) from public.user_cards where user_id = b and introduced_on = pg_temp.today());
  perform pg_temp.check(n = 5, format('started %s, expected 5', n));
  perform pg_temp.check(exists (select 1 from public.user_cards c join public.words w on w.id = c.word_id
                                 where c.user_id = b and w.owner = b and c.introduced_on = pg_temp.today()), 'personal word first');
  perform pg_temp.check(not exists (select 1 from public.user_cards c join public.words w on w.id = c.word_id
                                     where c.user_id = b and w.owner is null and w.slug = 'mine'), 'shared duplicate skipped');
  perform public.start_todays_words(); n := (select count(*) from public.user_cards where user_id = b and introduced_on = pg_temp.today());
  perform pg_temp.check(n = 5 and (select count(*) from public.user_cards where user_id = b and introduced_on = pg_temp.today()) = 5,
                        'second call adds nothing');
end $$;
rollback;
