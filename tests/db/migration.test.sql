\ir _helpers.sql
-- The v1 fixture (tests/db/legacy_fixture.sql) after 20261210000100_v2_data.sql.
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-00000000000a';
  c record;
begin
  perform pg_temp.check((select count(*) from public.words where owner is null) = 5, 'five shared words');
  perform pg_temp.check((select notify_user from private.app_config) = v_owner, 'notify user is the v1 owner');
  perform pg_temp.check((select array_agg(w.slug order by u.ord) from public.days d,
                           unnest(d.new_words) with ordinality u(id, ord) join public.words w on w.id = u.id
                          where d.date = '2026-11-01') = array['alpha', 'beta', 'gamma-ray', 'delta'], 'day word order kept');
  perform pg_temp.check((select w.slug from public.days d join public.words w on w.id = d.weak[1]
                          where d.date = '2026-11-01') = 'beta', 'weak words mapped');
  perform pg_temp.check((select count(*) from public.user_cards where user_id = v_owner) = 5, 'one card per word');
  perform pg_temp.check((select count(*) from public.review_log) = 10, '9 grades + 1 known event');

  select * into c from public.user_cards u join public.words w on w.id = u.word_id where w.slug = 'beta';
  perform pg_temp.check(c.suspended and c.leech_since = '2026-11-06' and c.lapses = 4, 'beta is still a leech');
  perform pg_temp.check((select hinted from public.review_log l where l.word_id = c.word_id order by reviewed_at desc limit 1),
                        'hint flag kept');

  select * into c from public.user_cards u join public.words w on w.id = u.word_id where w.slug = 'gamma-ray';
  perform pg_temp.check(c.manual_known and c.stability >= 60 and c.due > '2026-12-01', 'known word stays known');

  select * into c from public.user_cards u join public.words w on w.id = u.word_id where w.slug = 'alpha';
  perform pg_temp.check(c.reps = 2 and c.last_review = '2026-11-05' and c.lapses = 0, 'alpha replayed');
  perform pg_temp.check(abs(c.stability - (select new_s from private.fsrs_step(
      (select new_s from private.fsrs_step(null, null, null, 3, private.fsrs_default_weights())),
      (select new_d from private.fsrs_step(null, null, null, 3, private.fsrs_default_weights())),
      3, 3, private.fsrs_default_weights()))) < 1e-9, 'alpha stability equals two good reviews 3 days apart');
  perform pg_temp.check((select retrievability from public.review_log l where l.word_id = c.word_id
                          order by reviewed_at desc limit 1) between 0 and 1, 'replay records retrievability');

  select * into c from public.user_cards u join public.words w on w.id = u.word_id where w.slug = 'epsilon';
  perform pg_temp.check(c.reps = 0 and c.due = '2026-11-07' and c.introduced_on = '2026-11-06', 'unreviewed word due next day');

  perform pg_temp.check(not has_table_privilege('authenticated', 'public.legacy_words', 'select'), 'legacy hidden');
end $$;
