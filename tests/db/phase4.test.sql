\ir _helpers.sql
-- Phase 4: training data for the optimizer, personal parameters (R36), calibration (R37).
begin;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a4', 'a4@example.com'),
  ('00000000-0000-0000-0000-0000000000b4', 'b4@example.com');
insert into public.words (slug, word, zh, added)
select 'p4-' || i, 'p4w' || i, '字', pg_temp.today() - 40 from generate_series(1, 3) i;
insert into public.user_cards (user_id, word_id, introduced_on, due)
select u, w.id, pg_temp.today() - 30, pg_temp.today() - 29
  from public.words w, (values ('00000000-0000-0000-0000-0000000000a4'::uuid), ('00000000-0000-0000-0000-0000000000b4')) x(u)
 where w.slug like 'p4-%';
-- A4: card 1 graded on days -29, -27, -20 (good, again, hard); card 2 graded twice and marked known (left out);
-- card 3 graded once. B4: one card graded twice.
insert into public.review_log (id, user_id, word_id, kind, grade, reviewed_at)
select gen_random_uuid(), '00000000-0000-0000-0000-0000000000a4', w.id, k, g, pg_temp.at(d)
  from public.words w join (values
    ('p4-1', 'grade', 3, -29), ('p4-1', 'grade', 1, -27), ('p4-1', 'grade', 2, -20),
    ('p4-2', 'grade', 3, -29), ('p4-2', 'grade', 3, -25), ('p4-2', 'known', null, -24),
    ('p4-3', 'grade', 3, -29)) e(slug, k, g, d) on e.slug = w.slug;
insert into public.review_log (id, user_id, word_id, kind, grade, reviewed_at)
select gen_random_uuid(), '00000000-0000-0000-0000-0000000000b4', w.id, 'grade', g, pg_temp.at(d)
  from public.words w join (values ('p4-1', 3, -29), ('p4-1', 3, -20)) e(slug, g, d) on e.slug = w.slug;

do $$
declare
  a uuid := '00000000-0000-0000-0000-0000000000a4';
  b uuid := '00000000-0000-0000-0000-0000000000b4';
  td jsonb := private.fsrs_training_data(2);
  mine jsonb;
  w float8[] := private.fsrs_default_weights();
  due_before date;
  res jsonb;
begin
  select e into mine from jsonb_array_elements(td -> 'eligible') e where e ->> 'user_id' = a::text;
  perform pg_temp.check((mine ->> 'reviews')::int = 2, 'A4 has 2 training items: ' || coalesce(mine::text, 'null'));
  perform pg_temp.check(mine -> 'cards' @> '[[[3, 0], [1, 2], [2, 7]]]', 'history with day gaps: ' || (mine -> 'cards')::text);
  perform pg_temp.check(jsonb_array_length(mine -> 'cards') = 2, 'known card left out, single-rating card kept');
  perform pg_temp.check(td -> 'below' @> jsonb_build_array(jsonb_build_object('user_id', b, 'reviews', 1, 'owner', false)), 'B4 below threshold: ' || (td -> 'below')::text);

  perform pg_temp.check(private.fsrs_weights_valid(w), 'defaults are valid');
  perform pg_temp.check(not private.fsrs_weights_valid(w[1:20]), '20 weights invalid');
  perform pg_temp.check(not private.fsrs_weights_valid(w[1:19] || array[3.0::float8, 0.2]), 'w19 above bound invalid');
  perform pg_temp.check(not private.fsrs_weights_valid(array_replace(w, w[1], 'NaN'::float8)), 'NaN invalid');
  perform pg_temp.check(not private.fsrs_weights_valid(null), 'null invalid');

  -- Rejected: out of bounds, missing meta, not better than the parameters in use.
  begin
    perform private.set_user_weights(a, array_fill(50::float8, array[21]),
      '{"reviews": 500, "log_loss": 0.3, "log_loss_baseline": 0.4, "optimizer": "x"}');
    raise exception 'out-of-bounds weights accepted';
  exception when raise_exception then if sqlerrm like '%accepted' then raise; end if; end;
  begin
    perform private.set_user_weights(a, w, '{"reviews": 500}');
    raise exception 'missing meta accepted';
  exception when raise_exception then if sqlerrm like '%accepted' then raise; end if; end;
  begin
    perform private.set_user_weights(a, w, '{"reviews": 500, "log_loss": 0.41, "log_loss_baseline": 0.4, "optimizer": "x"}');
    raise exception 'worse fit accepted';
  exception when raise_exception then if sqlerrm like '%accepted' then raise; end if; end;

  -- Accepted: a slower forgetting curve reschedules the card later.
  select due into due_before from public.user_cards where user_id = a and word_id = (select id from public.words where slug = 'p4-1');
  w[1] := 2; w[2] := 4; w[3] := 8; w[4] := 30; w[21] := 0.3;
  res := private.set_user_weights(a, w, '{"reviews": 500, "log_loss": 0.31, "log_loss_baseline": 0.33, "optimizer": "fsrs-rs-python 0.9.3"}');
  perform pg_temp.check((res ->> 'personal')::boolean, 'saved');
  perform pg_temp.check(private.user_weights(a) = w, 'personal weights in use');
  perform pg_temp.check((select weights_meta ? 'fitted_at' from public.user_settings where user_id = a), 'meta kept with fitted_at');
  perform pg_temp.check((select due from public.user_cards where user_id = a
                          and word_id = (select id from public.words where slug = 'p4-1')) <> due_before, 'card rescheduled');
  perform pg_temp.check(private.user_weights(b) = private.fsrs_default_weights(), 'B4 keeps the defaults');

  -- Back to the defaults.
  perform private.set_user_weights(a, null, '{"reason": "test"}');
  perform pg_temp.check(private.user_weights(a) = private.fsrs_default_weights(), 'reverted');
end $$;

-- Calibration as A4: only A4's ratings, same-day ratings left out.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', true);
set local role authenticated;
do $$
declare total bigint; bins int;
begin
  select sum(n), count(*) into total, bins from public.my_calibration();
  perform pg_temp.check(bins = 7, '7 bins');
  perform pg_temp.check(total = 3, 'A4 has 3 ratings with a prediction: ' || total::text);
  perform pg_temp.check((select count(*) from public.my_calibration() where n > 0 and (actual < 0 or actual > 1)) = 0, 'shares in [0, 1]');
  begin
    perform private.fsrs_training_data(0);
    raise exception 'member can read training data';
  exception when insufficient_privilege then null; end;
  begin
    perform private.set_user_weights('00000000-0000-0000-0000-0000000000a4', null, null);
    raise exception 'member can set weights';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
