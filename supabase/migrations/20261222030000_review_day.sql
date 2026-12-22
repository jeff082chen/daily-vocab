-- Review days (R10, R22; Jeffrey 2026-12-22).
-- 1. The review load no longer drops as the member reviews: cards reviewed today still count as today's load.
--    Finishing the reviews used to bring back the new words the load had held back.
-- 2. The scheduled task no longer writes five new words on a day the owner's load is over the limit. On such a
--    review day it writes a passage around the owner's weakest old words instead, and no new words.

------------------------------------------------------------------------------------------------------
-- 1. A review load that reviewing does not change
------------------------------------------------------------------------------------------------------
--   due      = cards due by today, counting the ones already reviewed today (last_review = today)
--   forecast = average reviews per day over the next 7 days, leaving out the cards reviewed today
-- Before any review today both equal the old figures. Reviewing moves a card from "due today" into the next days,
-- so the old figures fell to almost nothing once the reviews were done.
create or replace function private.review_load(uid uuid, today date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'due', count(*) filter (where introduced_on < today and (due <= today or last_review = today)),
    'forecast', count(*) filter (where due > today and due <= today + 7
                                   and last_review is distinct from today)::float8 / 7)
  from public.user_cards where user_id = uid and not archived and not suspended
$$;
revoke execute on function private.review_load(uuid, date) from public, anon, authenticated, service_role;

-- Same rules as before for the three allowances; only the load is now the stable one above.
-- review_day tells the page that today's shared lesson has no new words.
create or replace function private.intake_selection(uid uuid, today date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with settings as (
    select least(5, coalesce(s.daily_new_max, 5)) as cap, coalesce(s.review_limit, 30) as lim,
           coalesce(i.extra, 0) as extra, coalesce(i.skipped, false) as skipped
    from (values (uid)) u(id)
    left join public.user_settings s on s.user_id = u.id
    left join public.intake_days i on i.user_id = u.id and i.day = today
  ), load as (
    select (l ->> 'due')::int as due_left, (l ->> 'forecast')::float8 as forecast
    from private.review_load(uid, today) l
  ), limits as (
    select *, greatest(0, least(cap, floor(cap * (2 - greatest(due_left, forecast) / lim))))::int as auto,
           cap > 0 and greatest(due_left, forecast) <= lim as supplements
    from settings cross join load
  ), candidates as (
    select w.id, w.added, w.created_at, w.slug, c.word_id is not null as started,
           array_position(d.new_words, w.id) as lesson_order,
           case when w.id = any(d.new_words) then 1
                when w.owner = uid or exists (
                  select 1 from public.word_requests r
                  where r.user_id = uid and r.status = 'done' and r.word_id = w.id
                ) then 2
                when w.added < today then 3 end as kind
    from public.words w
    left join public.days d on d.date = today
    left join public.user_cards c on c.user_id = uid and c.word_id = w.id
    where (w.owner is null or w.owner = uid) and w.added <= today
      and (c.word_id is null or c.introduced_on = today)
      and (w.owner is not null or not exists (
        select 1 from public.words p where p.owner = uid and p.slug = w.slug))
  ), ranked as (
    select *, row_number() over (partition by kind order by started desc, lesson_order, added, created_at, slug) as n
    from candidates where kind is not null
  ), slots as (
    select r.*, n <= case when kind = 1 then auto when not supplements then 0
                          when kind = 2 then 2 else 1 end as automatic
    from ranked r cross join limits
  ), totals as (
    select count(*) filter (where automatic) as base,
           count(*) filter (where started and not automatic) as overage,
           count(*) filter (where started and kind = 1) as lesson,
           count(*) filter (where started and kind = 2) as custom,
           count(*) filter (where started and kind = 3) as backlog,
           (select count(*) from public.user_cards where user_id = uid and introduced_on = today) as started
    from slots
  ), plan as (
    select *, case when skipped then 0 else least(30, base + extra) end as target
    from totals cross join limits
  )
  select jsonb_build_object(
    'cap', cap, 'limit', lim, 'due_left', due_left, 'forecast', round(forecast::numeric, 1),
    'auto', auto, 'extra', extra, 'skipped', skipped, 'target', target, 'started', started,
    'lesson', lesson, 'custom', custom, 'backlog', backlog,
    'review_day', exists (select 1 from public.days where date = today and cardinality(new_words) = 0),
    'next_ids', array(
      select id from slots where not slots.started
      order by automatic desc, kind, n
      limit case when skipped then 0 else greatest(0, least(30, base + greatest(extra, overage)) - plan.started) end
    ))
  from plan
$$;
revoke execute on function private.intake_selection(uuid, date) from public, anon, authenticated, service_role;

------------------------------------------------------------------------------------------------------
-- 2. New-word day or review day
------------------------------------------------------------------------------------------------------
-- Decided from the owner's load (private.app_config.notify_user) with the same rule that pauses a member's
-- supplements: load = max(due, forecast) over the owner's review_limit. A review day also needs at least
-- three candidate words; with fewer the day stays a new-word day.
-- review_words: the owner's weakest shared words by current recall probability. Private words never go into the
-- shared lesson. Known, suspended (leech clinic) and archived cards are left out, and so are words used in the
-- lessons of the previous 7 days, so consecutive review days rotate through the weak words.
create or replace function private.lesson_plan(today date) returns jsonb
language sql stable security definer set search_path = '' as $$
  with owner as (select notify_user as uid from private.app_config limit 1),
  lim as (select coalesce((select review_limit from public.user_settings where user_id = (select uid from owner)), 30) as v),
  load as (
    select (l ->> 'due')::int as due, (l ->> 'forecast')::float8 as forecast
    from private.review_load((select uid from owner), today) l
  ),
  recent as (
    select x.id from public.days d cross join lateral unnest(d.new_words || d.weak) x(id)
    where d.date >= today - 7 and d.date < today
  ),
  pool as (
    select w.slug,
           private.fsrs_retrievability(greatest(today - c.last_review, 0), c.stability, private.user_weights(c.user_id)) as r
      from public.user_cards c join public.words w on w.id = c.word_id
     where c.user_id = (select uid from owner) and w.owner is null
       and not c.archived and not c.suspended and c.stability is not null
       and c.stability < private.known_stability()
       and c.word_id not in (select id from recent)
     order by 2, w.slug
     limit 8
  )
  select jsonb_build_object(
    'mode', case when (select uid from owner) is not null and greatest(due, forecast) > (select v from lim)
                      and (select count(*) from pool) >= 3 then 'review' else 'new' end,
    'due', due, 'forecast', round(forecast::numeric, 1), 'limit', (select v from lim),
    'review_words', coalesce((select jsonb_agg(slug order by r, slug) from pool), '[]'))
  from load
$$;
revoke execute on function private.lesson_plan(date) from public, anon, authenticated, service_role;

-- Same context as before plus "lesson": today's mode and, for a review day, the words to write about.
create or replace function private.scheduler_context() returns jsonb
language sql stable security definer set search_path = '' as $$
  with today as (select private.taipei_today() as d),
  owner_id as (select notify_user as uid from private.app_config),
  owner_cards as (
    select c.*, w.slug, w.word, w.zh, w.owner as word_owner,
           case when c.stability is null then null
                else private.fsrs_retrievability(greatest((select d from today) - c.last_review, 0), c.stability,
                                                 private.user_weights(c.user_id)) end as r_now
      from public.user_cards c join public.words w on w.id = c.word_id
     where c.user_id = (select uid from owner_id)
  ),
  recent_weak as (
    select distinct w.slug from public.days d cross join lateral unnest(d.weak) x(id)
      join public.words w on w.id = x.id where d.date > (select d from today) - 7
  )
  select jsonb_build_object(
    'today', (select d from today),
    'tomorrow', (select d + 1 from today),
    'iso_weekday', extract(isodow from (select d from today)),
    'today_published', exists (select 1 from public.days where date = (select d from today)),
    'lesson', private.lesson_plan((select d from today)),
    'existing_slugs', coalesce((select jsonb_agg(slug order by slug) from public.words where owner is null), '[]'),
    'recent_days', coalesce((select jsonb_agg(jsonb_build_object('date', date, 'topic', topic, 'title', hook ->> 'title')
                               order by date desc) from (select * from public.days order by date desc limit 7) d), '[]'),
    'used_urls', coalesce((select jsonb_agg(distinct u) from (
                   select hook ->> 'url' as u from public.days where date > (select d from today) - 90
                   union select source ->> 'url' from public.words where owner is null) x where u is not null), '[]'),
    -- Weakest first by current recall probability; words used as weak words in the last 7 days are rested.
    'weak_words', coalesce((select jsonb_agg(slug order by r_now) from (
                   select slug, r_now from owner_cards
                    where word_owner is null and not archived and stability is not null
                      and stability < private.known_stability()
                      and slug not in (select slug from recent_weak)
                    order by r_now limit 8) x), '[]'),
    -- Words members found too easy or too obscure in the last 30 days, to calibrate the choice of new words.
    'feedback', coalesce((select jsonb_agg(jsonb_build_object('slug', w.slug, 'kind', f.kind, 'members', f.n)
                                           order by f.n desc, w.slug)
                 from (select word_id, kind, count(*) as n from public.word_feedback
                        where created_at > now() - interval '30 days' group by 1, 2) f
                 join public.words w on w.id = f.word_id), '[]'),
    -- Words members asked for that still need material (R14, R23).
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
                   'request_id', r.id, 'user_id', r.user_id, 'input', r.input, 'sentence', r.sentence,
                   'url', r.url, 'note', r.note) order by r.created_at)
                 from public.word_requests r where r.status = 'pending'), '[]'),
    'leeches', coalesce((select jsonb_agg(jsonb_build_object(
                   'user_id', c.user_id, 'slug', w.slug, 'word', w.word, 'zh', w.zh, 'en_def', w.en_def,
                   'examples', w.examples, 'lapses', c.lapses, 'leech_since', c.leech_since,
                   'clinic_count', c.clinic_count, 'previous_clinic', c.clinic,
                   'history', (select jsonb_agg(jsonb_build_object('day', l.day, 'grade', l.grade, 'hinted', l.hinted)
                                 order by l.reviewed_at)
                                 from public.review_log l where l.user_id = c.user_id and l.word_id = c.word_id
                                  and l.kind = 'grade')))
                 from public.user_cards c join public.words w on w.id = c.word_id
                where c.suspended and not c.archived), '[]'),
    'owner_stats', (select jsonb_build_object(
        'total', count(*) filter (where not archived),
        'known', count(*) filter (where not archived and stability >= private.known_stability()),
        'due_today', count(*) filter (where due <= (select d from today) and not suspended and not archived
                                         and introduced_on < (select d from today)),
        'overdue', count(*) filter (where due < (select d from today) and not suspended and not archived),
        'leeches', count(*) filter (where suspended and not archived),
        'most_forgotten', (select jsonb_agg(slug) from (select slug from owner_cards where lapses > 0 and not archived
                                                        order by lapses desc, difficulty desc limit 3) m),
        'intake', private.intake_plan((select uid from owner_id), (select d from today)))
      from owner_cards)
  )
$$;

-- publish_day takes "mode" ("new" when absent) and checks it against lesson_plan:
--   new    : exactly 5 new words, as before.
--   review : no new words; "weak" holds 6-8 of the owner's old shared words (all of review_words when fewer
--            than 6 are offered). They should be review_words; any old word the owner is still reviewing is
--            accepted, because reviewing during the run can reorder the list.
-- Everything else (passage marks, comprehension, hook, sources, dry run) is unchanged.
create or replace function private.publish_day(payload jsonb, dry_run boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.taipei_today();
  d date := coalesce((payload ->> 'date')::date, today);
  plan jsonb;
  mode text := coalesce(payload ->> 'mode', 'new');
  x jsonb;
  ids uuid[] := '{}';
  weak_ids uuid[] := '{}';
  n_weak integer := jsonb_array_length(coalesce(payload -> 'weak', '[]'));
  n_offered integer;
  unlisted text[] := '{}';
  v_slug text;
  new_id uuid;
  marks integer;
  det text;
begin
  if d <> today then raise exception 'date must be today (%), got %', today, d; end if;
  if exists (select 1 from public.days where date = d) then raise exception 'day % is already published', d; end if;
  if mode not in ('new', 'review') then raise exception 'mode must be "new" or "review", got %', mode; end if;
  plan := private.lesson_plan(today);
  if mode <> plan ->> 'mode' then
    raise exception 'today is a % day (due %, forecast %, limit %), not %; read scheduler_context() -> lesson again and follow its mode',
      plan ->> 'mode', plan ->> 'due', plan ->> 'forecast', plan ->> 'limit', mode;
  end if;
  if mode = 'new' then
    if jsonb_typeof(payload -> 'words') is distinct from 'array' or jsonb_array_length(payload -> 'words') <> 5 then
      raise exception 'words must be an array of exactly 5 word objects';
    end if;
  else
    if coalesce(jsonb_array_length(nullif(payload -> 'words', 'null'::jsonb)), 0) <> 0 then
      raise exception 'a review day has no new words; words must be []';
    end if;
    n_offered := jsonb_array_length(plan -> 'review_words');
    if n_weak < least(6, n_offered) or n_weak > 8 then
      raise exception 'a review day needs % to 8 weak words from lesson.review_words, got %', least(6, n_offered), n_weak;
    end if;
    if exists (select 1 from jsonb_array_elements_text(payload -> 'weak') s
                where not exists (select 1 from public.words w join public.user_cards c on c.word_id = w.id
                                   where w.slug = s and w.owner is null
                                     and c.user_id = (select notify_user from private.app_config limit 1)
                                     and not c.archived and not c.suspended and c.stability is not null)) then
      raise exception 'review-day weak words must be old words the owner is reviewing (use lesson.review_words)';
    end if;
  end if;
  perform private.require_text(payload, 'topic', 'day');
  perform private.require_text(payload, 'passage_en', 'day');
  perform private.require_text(payload, 'passage_zh', 'day');
  perform private.require_text(payload -> 'hook', 'title', 'hook');
  perform private.require_text(payload -> 'hook', 'source', 'hook');
  perform private.check_url(payload -> 'hook' ->> 'url', 'hook.url');
  unlisted := unlisted || private.check_source(payload -> 'hook' ->> 'url', 'hook.url');
  select count(*) into marks from regexp_matches(payload ->> 'passage_en', '\*\*.+?\*\*', 'g');
  if marks < (case when mode = 'new' then 5 else n_weak end) then
    raise exception 'passage_en must mark every target word with **...** (found %)', marks;
  end if;
  if payload ? 'comprehension' and jsonb_typeof(payload -> 'comprehension') <> 'null' then
    perform private.check_comprehension(payload -> 'comprehension', payload ->> 'passage_en',
      array(select w ->> 'slug' from jsonb_array_elements(coalesce(nullif(payload -> 'words', 'null'::jsonb), '[]')) w
            union select s from jsonb_array_elements_text(coalesce(payload -> 'weak', '[]')) s));
  end if;

  for x in select * from jsonb_array_elements(coalesce(nullif(payload -> 'words', 'null'::jsonb), '[]')) loop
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
  if cardinality(weak_ids) <> n_weak then
    raise exception 'weak contains unknown slugs';
  end if;

  insert into public.days (date, new_words, topic, weak, passage_en, passage_zh, hook, comprehension)
  values (d, ids, payload ->> 'topic', weak_ids, payload ->> 'passage_en', payload ->> 'passage_zh', payload -> 'hook',
          nullif(payload -> 'comprehension', 'null'::jsonb));

  unlisted := array(select distinct u from unnest(unlisted) u where u is not null order by 1);
  if dry_run then raise exception using errcode = 'P0001', message = 'dry_run_ok', detail = array_to_string(unlisted, ','); end if;
  return jsonb_build_object('date', d, 'mode', mode,
                            'words', coalesce((select jsonb_agg(w.slug) from public.words w where w.id = any (ids)), '[]'),
                            'weak', jsonb_array_length(coalesce(payload -> 'weak', '[]')),
                            'comprehension', case when jsonb_typeof(payload -> 'comprehension') = 'array'
                              then jsonb_array_length(payload -> 'comprehension') else 0 end,
                            'unlisted_domains', to_jsonb(unlisted));
exception when raise_exception then
  get stacked diagnostics det = pg_exception_detail;
  if sqlerrm = 'dry_run_ok' then
    return jsonb_build_object('dry_run', true, 'valid', true, 'mode', mode,
                              'unlisted_domains', to_jsonb(coalesce(string_to_array(nullif(det, ''), ','), '{}'::text[])));
  end if;
  raise;
end $$;
