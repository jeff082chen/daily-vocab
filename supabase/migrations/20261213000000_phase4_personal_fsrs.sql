-- Phase 4: personal FSRS parameters (R36) and the calibration view (R37).
-- Parameters are fitted outside the database by the official optimizer (fsrs-rs) in a monthly scheduled task;
-- the database hands out the training data, checks what comes back and keeps a record of how it was fitted.

alter table public.user_settings add column weights_meta jsonb;

-- FSRS-6 parameter bounds, as clipped by the reference implementations (ts-fsrs FSRS6ParameterBounds).
create or replace function private.fsrs_weights_valid(w float8[]) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(cardinality(w) = 21 and not exists (
    select 1 from unnest(w,
      array[0.001, 0.001, 0.001, 0.001, 1, 0.001, 0.001, 0.001, 0, 0, 0.001, 0.001, 0.001, 0.001, 0, 0, 1, 0, 0, 0, 0.1]::float8[],
      array[100, 100, 100, 100, 10, 4, 4, 0.75, 4.5, 0.8, 3.5, 5, 0.25, 0.9, 4, 1, 6, 2, 2, 0.8, 0.8]::float8[]) x(v, lo, hi)
    where v is null or v = 'NaN'::float8 or v < lo or v > hi), false)
$$;

-- Review histories for the optimizer. One entry per member with at least min_reviews training items:
--   cards: one array per card of [rating, days since the previous rating] (0 for the first), in time order.
--   Ratings are 1 again, 2 hard, 3 good (this app has no "easy"; a hinted recall is already stored as hard).
--   reviews: training items = ratings that follow an earlier rating of the same card.
--   owner: whether this is the member who gets the notifications (Jeffrey).
-- Cards with a "known" event are left out: that event sets a long-term memory state without a rating, so the
-- ratings around it do not follow the model.
create or replace function private.fsrs_training_data(min_reviews integer default 400) returns jsonb
language sql stable security definer set search_path = '' as $$
  with g as (
    select l.user_id, l.word_id, l.grade, l.reviewed_at, l.seq, l.day,
           lag(l.day) over (partition by l.user_id, l.word_id order by l.reviewed_at, l.seq) as prev_day
      from public.review_log l
     where l.kind = 'grade'
       and not exists (select 1 from public.review_log k
                        where k.user_id = l.user_id and k.word_id = l.word_id and k.kind = 'known')
  ), cards as (
    select user_id, word_id, count(*) - 1 as items,
           jsonb_agg(jsonb_build_array(grade, coalesce(day - prev_day, 0)) order by reviewed_at, seq) as reviews
      from g group by user_id, word_id
  ), members as (
    select user_id, sum(items)::integer as reviews, jsonb_agg(reviews order by word_id) as cards
      from cards group by user_id
  )
  select jsonb_build_object(
    'min_reviews', min_reviews,
    'eligible', coalesce((select jsonb_agg(jsonb_build_object(
                  'user_id', m.user_id, 'reviews', m.reviews,
                  'owner', m.user_id = (select notify_user from private.app_config),
                  'current_weights', to_jsonb(private.user_weights(m.user_id)),
                  'personal', (select s.weights is not null from public.user_settings s where s.user_id = m.user_id),
                  'cards', m.cards) order by m.user_id)
                from members m where m.reviews >= min_reviews), '[]'),
    'below', coalesce((select jsonb_agg(jsonb_build_object(
                  'user_id', m.user_id, 'reviews', m.reviews,
                  'owner', m.user_id = (select notify_user from private.app_config)) order by m.user_id)
                from members m where m.reviews < min_reviews), '[]'))
$$;

-- Store a member's fitted parameters, or go back to the defaults with w = null. meta records the fit:
--   reviews            training items used
--   log_loss           log loss of the fitting procedure on reviews it did not see (cross-validation by card)
--   log_loss_baseline  log loss of the parameters in use now, on the same reviews
--   optimizer          name and version of the optimizer
-- New parameters are only accepted when they predict better than the ones in use. Saving reschedules all of
-- the member's cards (user_settings_reschedule trigger).
create or replace function private.set_user_weights(uid uuid, w float8[], meta jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(meta, '{}'::jsonb);
begin
  if not exists (select 1 from auth.users where id = uid) then raise exception 'no user %', uid; end if;
  if w is not null then
    if not private.fsrs_weights_valid(w) then
      raise exception 'weights must be 21 finite numbers within the FSRS-6 bounds';
    end if;
    if jsonb_typeof(m -> 'reviews') is distinct from 'number' or jsonb_typeof(m -> 'log_loss') is distinct from 'number'
       or jsonb_typeof(m -> 'log_loss_baseline') is distinct from 'number'
       or jsonb_typeof(m -> 'optimizer') is distinct from 'string' then
      raise exception 'meta needs reviews, log_loss, log_loss_baseline (numbers) and optimizer (text)';
    end if;
    if (m ->> 'log_loss')::float8 >= (m ->> 'log_loss_baseline')::float8 then
      raise exception 'fitted parameters (log loss %) do not beat the ones in use (%)', m ->> 'log_loss', m ->> 'log_loss_baseline';
    end if;
  end if;
  m := m || jsonb_build_object('fitted_at', now());
  insert into public.user_settings (user_id, weights, weights_meta) values (uid, w, m)
  on conflict (user_id) do update set weights = excluded.weights, weights_meta = excluded.weights_meta, updated_at = now();
  return jsonb_build_object('user_id', uid, 'personal', w is not null,
                            'cards_rescheduled', (select count(*) from public.user_cards where user_id = uid));
end $$;

-- Calibration (R37): ratings grouped by the recall probability predicted when they were given, against the
-- share actually recalled (hard or good). Uses the parameters in use now, because every change of parameters
-- replays the events and rewrites the predictions. Same-day ratings (elapsed 0) are left out.
create or replace function public.my_calibration()
returns table (lo float8, hi float8, n bigint, predicted float8, actual float8)
language sql stable security invoker set search_path = '' as $$
  with b(lo, hi) as (values (0::float8, 0.5::float8), (0.5, 0.7), (0.7, 0.8), (0.8, 0.85), (0.85, 0.9),
                            (0.9, 0.95), (0.95, 1.0))
  select b.lo, b.hi, count(l.id), avg(l.retrievability), avg((l.grade > 1)::integer::float8)
    from b left join public.review_log l
      on l.user_id = (select auth.uid()) and l.kind = 'grade' and l.elapsed_days > 0
     and l.retrievability >= b.lo and (l.retrievability < b.hi or (b.hi = 1 and l.retrievability <= 1))
   group by b.lo, b.hi
   order by b.lo
$$;

------------------------------------------------------------------------------------------------------
-- Fix: the scheduled-task validators let a missing field through. jsonb_typeof(missing) is null, and
-- "null <> 'array'" is null rather than true, so e.g. a payload without "words" or a word without
-- "examples" passed the checks (R24). Same functions as before with "is distinct from".
------------------------------------------------------------------------------------------------------
create or replace function private.check_word(x jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  what text := 'word ' || coalesce(x ->> 'slug', x ->> 'id', '?');
  v_slug text := coalesce(x ->> 'slug', x ->> 'id');
  e jsonb;
begin
  if jsonb_typeof(x) is distinct from 'object' then raise exception 'each word must be an object'; end if;
  if v_slug is null or v_slug !~ '^[a-z0-9][a-z0-9._-]*$' then raise exception '%: bad slug', what; end if;
  perform private.require_text(x, 'word', what);
  perform private.require_text(x, 'ipa', what);
  perform private.require_text(x, 'pos', what);
  perform private.require_text(x, 'zh', what);
  perform private.require_text(x, 'en_def', what);
  perform private.require_text(x, 'nuance', what);
  perform private.require_text(x, 'context', what);
  if jsonb_typeof(x -> 'collocations') is distinct from 'array' or jsonb_array_length(x -> 'collocations') not between 2 and 6
     or jsonb_path_exists(x, '$.collocations[*] ? (@.type() != "string")') then
    raise exception '%: collocations must be an array of 2-6 strings', what;
  end if;
  if jsonb_typeof(x -> 'examples') is distinct from 'array' or jsonb_array_length(x -> 'examples') not between 1 and 4 then
    raise exception '%: examples must be an array of 1-4 {en, zh}', what;
  end if;
  for e in select * from jsonb_array_elements(x -> 'examples') loop
    if jsonb_typeof(e -> 'en') is distinct from 'string' or jsonb_typeof(e -> 'zh') is distinct from 'string' or (e ->> 'en') !~ '\*\*.+?\*\*' then
      raise exception '%: every example needs en (with the word in **...**) and zh', what;
    end if;
  end loop;
  perform private.require_text(x -> 'source', 'title', what || ' source');
  perform private.check_url(x -> 'source' ->> 'url', what || ' source.url');
  return jsonb_set(x, '{slug}', to_jsonb(v_slug));
end $$;

create or replace function private.publish_day(payload jsonb, dry_run boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.taipei_today();
  d date := coalesce((payload ->> 'date')::date, today);
  x jsonb;
  ids uuid[] := '{}';
  weak_ids uuid[] := '{}';
  unlisted text[] := '{}';
  v_slug text;
  new_id uuid;
  marks integer;
  det text;
begin
  if d <> today then raise exception 'date must be today (%), got %', today, d; end if;
  if exists (select 1 from public.days where date = d) then raise exception 'day % is already published', d; end if;
  if jsonb_typeof(payload -> 'words') is distinct from 'array' or jsonb_array_length(payload -> 'words') <> 5 then
    raise exception 'words must be an array of exactly 5 word objects';
  end if;
  perform private.require_text(payload, 'topic', 'day');
  perform private.require_text(payload, 'passage_en', 'day');
  perform private.require_text(payload, 'passage_zh', 'day');
  perform private.require_text(payload -> 'hook', 'title', 'hook');
  perform private.require_text(payload -> 'hook', 'source', 'hook');
  perform private.check_url(payload -> 'hook' ->> 'url', 'hook.url');
  unlisted := unlisted || private.check_source(payload -> 'hook' ->> 'url', 'hook.url');
  select count(*) into marks from regexp_matches(payload ->> 'passage_en', '\*\*.+?\*\*', 'g');
  if marks < 5 then raise exception 'passage_en must mark every target word with **...** (found %)', marks; end if;

  for x in select * from jsonb_array_elements(payload -> 'words') loop
    x := private.check_word(x);
    v_slug := x ->> 'slug';
    unlisted := unlisted || private.check_source(x -> 'source' ->> 'url', 'word ' || v_slug || ' source.url');
    if exists (select 1 from public.words w where w.owner is null and w.slug = v_slug) then
      raise exception 'word % already exists', v_slug;
    end if;
    insert into public.words (slug, origin, word, ipa, pos, zh, en_def, nuance, collocations, examples, context, source, added)
    values (v_slug, 'daily', x ->> 'word', x ->> 'ipa', x ->> 'pos', x ->> 'zh', x ->> 'en_def', x ->> 'nuance',
            x -> 'collocations', x -> 'examples', x ->> 'context', x -> 'source', d)
    returning id into new_id;
    ids := ids || new_id;
  end loop;

  select coalesce(array_agg(w.id), '{}') into weak_ids
    from jsonb_array_elements_text(coalesce(payload -> 'weak', '[]')) s join public.words w on w.slug = s and w.owner is null;
  if cardinality(weak_ids) <> jsonb_array_length(coalesce(payload -> 'weak', '[]')) then
    raise exception 'weak contains unknown slugs';
  end if;

  insert into public.days (date, new_words, topic, weak, passage_en, passage_zh, hook)
  values (d, ids, payload ->> 'topic', weak_ids, payload ->> 'passage_en', payload ->> 'passage_zh', payload -> 'hook');

  unlisted := array(select distinct u from unnest(unlisted) u where u is not null order by 1);
  if dry_run then raise exception using errcode = 'P0001', message = 'dry_run_ok', detail = array_to_string(unlisted, ','); end if;
  return jsonb_build_object('date', d, 'words', (select jsonb_agg(w.slug) from public.words w where w.id = any (ids)),
                            'unlisted_domains', to_jsonb(unlisted));
exception when raise_exception then
  get stacked diagnostics det = pg_exception_detail;
  if sqlerrm = 'dry_run_ok' then
    return jsonb_build_object('dry_run', true, 'valid', true,
                              'unlisted_domains', to_jsonb(coalesce(string_to_array(nullif(det, ''), ','), '{}'::text[])));
  end if;
  raise;
end $$;

create or replace function private.save_clinic(payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (payload ->> 'user_id')::uuid;
  c jsonb := payload -> 'clinic';
  wid uuid;
  q jsonb;
begin
  select w.id into wid from public.user_cards uc join public.words w on w.id = uc.word_id
   where uc.user_id = uid and w.slug = payload ->> 'slug' and uc.suspended
   order by (w.owner is not null) desc limit 1;
  if wid is null then raise exception 'no suspended card % for user %', payload ->> 'slug', uid; end if;
  if jsonb_typeof(c) is distinct from 'object' then raise exception 'clinic must be an object'; end if;
  perform private.require_text(c, 'diagnosis', 'clinic');
  if jsonb_typeof(c -> 'contrast') is distinct from 'array' or jsonb_typeof(c -> 'examples') is distinct from 'array'
     or jsonb_typeof(c -> 'quiz') is distinct from 'array' or jsonb_array_length(c -> 'quiz') < 1 then
    raise exception 'clinic needs contrast, examples and quiz arrays';
  end if;
  for q in select * from jsonb_array_elements(c -> 'quiz') loop
    if jsonb_typeof(q -> 'options') is distinct from 'array' or jsonb_typeof(q -> 'answer') is distinct from 'string'
       or not ((q -> 'options') ? (q ->> 'answer')) then
      raise exception 'quiz answer % is not one of its options', q ->> 'answer';
    end if;
  end loop;
  c := c || jsonb_build_object('date', private.taipei_today());
  insert into public.review_log (id, user_id, word_id, kind, reviewed_at)
  values (gen_random_uuid(), uid, wid, 'clinic', now());
  update public.user_cards set clinic = c where user_id = uid and word_id = wid;
  return jsonb_build_object('user_id', uid, 'slug', payload ->> 'slug', 'saved', true);
end $$;

revoke execute on function private.fsrs_weights_valid(float8[]), private.fsrs_training_data(integer),
  private.set_user_weights(uuid, float8[], jsonb) from public, anon, authenticated;
revoke execute on function public.my_calibration() from public, anon;
grant execute on function public.my_calibration() to authenticated;
