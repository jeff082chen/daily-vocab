-- v2: shared word catalogue + per-user learning state, FSRS-6 scheduling computed in the database
-- by replaying an append-only event log, invite-only multi-user access.
--
-- The previous tables are renamed to legacy_* and kept read-only; the data migration that fills the new
-- tables from them lives in 20261210000100_v2_data.sql so that it can be rehearsed separately.

------------------------------------------------------------------------------------------------------
-- 0. Retire the v1 objects
------------------------------------------------------------------------------------------------------
drop trigger if exists on_auth_user_created_claim_owner on auth.users;
drop function if exists private.claim_owner();

drop policy if exists "owner reads words" on public.words;
drop policy if exists "owner updates words" on public.words;
drop policy if exists "owner reads days" on public.days;
drop policy if exists "owner reads clinics" on public.clinics;
drop policy if exists "user sees own owner row" on public.app_owner;
drop trigger if exists words_touch on public.words;

alter table public.words rename to legacy_words;
alter table public.days rename to legacy_days;
alter table public.clinics rename to legacy_clinics;
alter table public.app_owner rename to legacy_app_owner;
alter index if exists public.words_due_idx rename to legacy_words_due_idx;
revoke all on public.legacy_words, public.legacy_days, public.legacy_clinics, public.legacy_app_owner
  from anon, authenticated;
-- RLS stays enabled with no policies: invisible to every client role.

drop function if exists private.is_owner();

------------------------------------------------------------------------------------------------------
-- 1. Helpers
------------------------------------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- The learning day boundary is midnight Asia/Taipei for every user (requirements A3).
create or replace function private.taipei_day(ts timestamptz) returns date
language sql immutable set search_path = '' as $$ select (ts at time zone 'Asia/Taipei')::date $$;

create or replace function private.taipei_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Asia/Taipei')::date $$;

-- Who receives the scheduled notification (the account that owns the Claude scheduled task).
create table private.app_config (
  singleton boolean primary key default true check (singleton),
  notify_user uuid references auth.users (id) on delete set null
);

------------------------------------------------------------------------------------------------------
-- 2. FSRS-6 (port of ts-fsrs 6.0.1 FSRS6Algorithm with enableShortTerm = false, no fuzz)
--    Weights are 1-indexed here: w[i + 1] is FSRS's w_i.
------------------------------------------------------------------------------------------------------
create or replace function private.fsrs_default_weights() returns float8[]
language sql immutable set search_path = '' as $$
  select array[0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796,
               1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542]::float8[]
$$;

-- roundTo(x, 8) in ts-fsrs is Math.round(x * 1e8) / 1e8; Math.round rounds halves towards +infinity.
create or replace function private.fsrs_r8(x float8) returns float8
language sql immutable set search_path = '' as $$ select floor(x * 1e8 + 0.5) / 1e8 $$;

create or replace function private.fsrs_clamp(x float8, lo float8, hi float8) returns float8
language sql immutable set search_path = '' as $$ select least(greatest(x, lo), hi) $$;

create or replace function private.fsrs_factor(w float8[]) returns float8
language sql immutable set search_path = '' as $$
  select private.fsrs_r8(exp(ln(0.9) / (-w[21])) - 1)
$$;

-- Probability of recall after t days at stability s.
create or replace function private.fsrs_retrievability(t float8, s float8, w float8[]) returns float8
language sql immutable set search_path = '' as $$
  select private.fsrs_r8(power(1 + private.fsrs_factor(w) * t / s, -w[21]))
$$;

create or replace function private.fsrs_interval(s float8, desired_retention float8, w float8[]) returns integer
language sql immutable set search_path = '' as $$
  select least(36500, greatest(1,
    floor(s / private.fsrs_factor(w) * (power(desired_retention, 1 / (-w[21])) - 1) + 0.5)::integer))
$$;

create or replace function private.fsrs_init_difficulty(g integer, w float8[]) returns float8
language sql immutable set search_path = '' as $$ select private.fsrs_r8(w[5] - exp((g - 1) * w[6]) + 1) $$;

-- One review: returns the memory state after grading g (1 again, 2 hard, 3 good, 4 easy)
-- t days after the previous review. s and d are null for a card that was never graded.
create or replace function private.fsrs_step(s float8, d float8, t float8, g integer, w float8[],
  out new_s float8, out new_d float8)
language plpgsql immutable set search_path = '' as $$
declare
  r float8;
  next_d float8;
  s_fail float8;
begin
  if g not between 1 and 4 then raise exception 'invalid grade %', g; end if;
  if s is null or d is null then
    new_d := private.fsrs_clamp(private.fsrs_init_difficulty(g, w), 1, 10);
    new_s := private.fsrs_clamp(w[g], 0.001, 36500);
    return;
  end if;
  if t < 0 then raise exception 'negative elapsed time %', t; end if;
  r := private.fsrs_retrievability(t, s, w);
  if g = 1 then
    s_fail := private.fsrs_r8(private.fsrs_clamp(
      w[12] * power(d, -w[13]) * (power(s + 1, w[14]) - 1) * exp((1 - r) * w[15]), 0.001, 36500));
    new_s := private.fsrs_clamp(private.fsrs_r8(s), 0.001, s_fail);
  else
    new_s := private.fsrs_r8(private.fsrs_clamp(
      s * (1 + exp(w[9]) * (11 - d) * power(s, -w[10]) * (exp((1 - r) * w[11]) - 1)
             * (case when g = 2 then w[16] else 1 end) * (case when g = 4 then w[17] else 1 end)),
      0.001, 36500));
  end if;
  next_d := d + private.fsrs_r8((-w[7] * (g - 3)) * (10 - d) / 9);
  new_d := private.fsrs_clamp(
    private.fsrs_r8(w[8] * private.fsrs_init_difficulty(4, w) + (1 - w[8]) * next_d), 1, 10);
end $$;

------------------------------------------------------------------------------------------------------
-- 3. Tables
------------------------------------------------------------------------------------------------------
create table public.words (
  id uuid primary key default gen_random_uuid(),
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9._-]*$'),
  owner uuid references auth.users (id) on delete cascade,      -- null: shared catalogue word
  origin text not null default 'daily' check (origin in ('daily', 'user')),
  word text not null check (length(btrim(word)) > 0),
  ipa text,
  pos text,
  zh text not null,
  en_def text,
  nuance text,
  collocations jsonb not null default '[]'::jsonb check (jsonb_typeof(collocations) = 'array'),
  examples jsonb not null default '[]'::jsonb check (jsonb_typeof(examples) = 'array'),
  context text,
  source jsonb check (source is null or jsonb_typeof(source) = 'object'),
  added date not null,
  created_at timestamptz not null default now()
);
create unique index words_shared_slug_key on public.words (slug) where owner is null;
create unique index words_owner_slug_key on public.words (owner, slug) where owner is not null;
create index words_added_idx on public.words (added);

create table public.days (
  date date primary key,
  new_words uuid[] not null default '{}',
  topic text check (topic in ('markets', 'tech-stocks', 'taiwan', 'ethics-psych-gender', 'music', 'film',
                              'taiwan-opinion')),
  weak uuid[] not null default '{}',
  passage_en text,
  passage_zh text,
  hook jsonb check (hook is null or jsonb_typeof(hook) = 'object'),
  created_at timestamptz not null default now()
);

create table public.user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade default auth.uid(),
  desired_retention float8 not null default 0.9 check (desired_retention between 0.7 and 0.97),
  daily_new_max integer not null default 5 check (daily_new_max between 0 and 30),
  weights float8[] check (weights is null or cardinality(weights) = 21),   -- null: FSRS-6 defaults
  updated_at timestamptz not null default now()
);

-- Append-only event log; the single source of truth for every card's schedule.
create table public.review_log (
  id uuid primary key,                                            -- generated by the client (idempotent retries)
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  word_id uuid not null references public.words (id) on delete cascade,
  kind text not null check (kind in ('grade', 'known', 'relearn', 'archive', 'unarchive', 'clinic')),
  grade smallint check (grade between 1 and 3),
  hinted boolean not null default false,
  reviewed_at timestamptz not null,
  day date generated always as (private.taipei_day(reviewed_at)) stored,
  created_at timestamptz not null default now(),
  seq bigint generated always as identity,                        -- tie-breaker for equal reviewed_at
  -- filled in by the replay, for analysis (calibration, parameter fitting):
  elapsed_days integer,
  retrievability float8,
  stability_after float8,
  difficulty_after float8,
  check ((kind = 'grade') = (grade is not null)),
  check (not hinted or grade between 1 and 2)
);
create index review_log_card_idx on public.review_log (user_id, word_id, reviewed_at, seq);

-- Cached per-user card state, always recomputable from review_log. Clients cannot write it.
create table public.user_cards (
  user_id uuid not null references auth.users (id) on delete cascade,
  word_id uuid not null references public.words (id) on delete cascade,
  introduced_on date not null,
  stability float8,
  difficulty float8,
  due date not null,
  last_review date,
  last_grade smallint,
  reps integer not null default 0,
  lapses integer not null default 0,
  lapses_at_clinic integer not null default 0,
  suspended boolean not null default false,
  leech_since date,
  archived boolean not null default false,
  manual_known boolean not null default false,
  clinic_count integer not null default 0,
  clinic jsonb,                                                   -- written by the clinic RPC only
  event_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, word_id)
);
create index user_cards_due_idx on public.user_cards (user_id, due);

------------------------------------------------------------------------------------------------------
-- 4. Replay
------------------------------------------------------------------------------------------------------
create or replace function private.user_weights(uid uuid) returns float8[]
language sql stable security definer set search_path = '' as $$
  select coalesce((select weights from public.user_settings where user_id = uid), private.fsrs_default_weights())
$$;

create or replace function private.user_retention(uid uuid) returns float8
language sql stable security definer set search_path = '' as $$
  select coalesce((select desired_retention from public.user_settings where user_id = uid), 0.9)
$$;

-- Leech threshold: this many "again" since the last clinic suspends the card (requirements R18).
create or replace function private.leech_threshold() returns integer
language sql immutable set search_path = '' as $$ select 4 $$;

-- Stability (days) at which a card counts as "known" (requirements R7).
create or replace function private.known_stability() returns float8
language sql immutable set search_path = '' as $$ select 21::float8 $$;

create or replace function private.recompute_card(uid uuid, wid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  w float8[] := private.user_weights(uid);
  ret float8 := private.user_retention(uid);
  c public.user_cards%rowtype;
  ev record;
  t integer;
  r float8;
  g integer;
  st record;
  n integer := 0;
begin
  select * into c from public.user_cards where user_id = uid and word_id = wid for update;
  if not found then
    -- A card is created when the word is introduced; an event for an unknown card introduces it that day.
    select min(day) into c.introduced_on from public.review_log where user_id = uid and word_id = wid;
    if c.introduced_on is null then return; end if;
    c.user_id := uid; c.word_id := wid;
  end if;

  c.stability := null; c.difficulty := null; c.last_review := null; c.last_grade := null;
  c.reps := 0; c.lapses := 0; c.lapses_at_clinic := 0; c.suspended := false; c.leech_since := null;
  c.archived := false; c.manual_known := false; c.clinic_count := 0;
  c.due := c.introduced_on + 1;

  for ev in select * from public.review_log where user_id = uid and word_id = wid order by reviewed_at, seq loop
    n := n + 1;
    t := null; r := null;
    if ev.kind = 'grade' then
      g := ev.grade;
      if c.stability is not null then
        t := greatest(ev.day - c.last_review, 0);
        r := private.fsrs_retrievability(t, c.stability, w);
      end if;
      select * into st from private.fsrs_step(c.stability, c.difficulty, t, g, w);
      c.stability := st.new_s; c.difficulty := st.new_d;
      c.reps := c.reps + 1;
      if g = 1 then c.lapses := c.lapses + 1; end if;
      c.last_review := ev.day; c.last_grade := g;
      c.manual_known := false;
      c.due := ev.day + private.fsrs_interval(c.stability, ret, w);
      if g = 1 and not c.suspended and c.lapses - c.lapses_at_clinic >= private.leech_threshold() then
        c.suspended := true; c.leech_since := ev.day;
      end if;
    elsif ev.kind = 'known' then
      -- "I already know this word": treat as long-term memory without inventing a grade.
      c.stability := greatest(coalesce(c.stability, 0), 60);
      c.difficulty := coalesce(c.difficulty, private.fsrs_clamp(private.fsrs_init_difficulty(3, w), 1, 10));
      c.last_review := ev.day; c.manual_known := true;
      c.due := ev.day + private.fsrs_interval(c.stability, ret, w);
    elsif ev.kind = 'relearn' then
      c.manual_known := false;
      c.due := ev.day + 1;
    elsif ev.kind = 'archive' then
      c.archived := true;
    elsif ev.kind = 'unarchive' then
      c.archived := false;
      c.due := greatest(c.due, ev.day + 1);
    elsif ev.kind = 'clinic' then
      c.suspended := false; c.leech_since := null;
      c.lapses_at_clinic := c.lapses;
      c.clinic_count := c.clinic_count + 1;
      c.due := ev.day + 1;
    end if;
    update public.review_log
       set elapsed_days = t, retrievability = r,
           stability_after = c.stability, difficulty_after = c.difficulty
     where id = ev.id
       and (elapsed_days, retrievability, stability_after, difficulty_after)
           is distinct from (t, r, c.stability, c.difficulty);
  end loop;

  insert into public.user_cards as u (user_id, word_id, introduced_on, stability, difficulty, due, last_review,
    last_grade, reps, lapses, lapses_at_clinic, suspended, leech_since, archived, manual_known, clinic_count,
    event_count, updated_at)
  values (uid, wid, c.introduced_on, c.stability, c.difficulty, c.due, c.last_review, c.last_grade, c.reps,
    c.lapses, c.lapses_at_clinic, c.suspended, c.leech_since, c.archived, c.manual_known, c.clinic_count, n, now())
  on conflict (user_id, word_id) do update set
    stability = excluded.stability, difficulty = excluded.difficulty, due = excluded.due,
    last_review = excluded.last_review, last_grade = excluded.last_grade, reps = excluded.reps,
    lapses = excluded.lapses, lapses_at_clinic = excluded.lapses_at_clinic, suspended = excluded.suspended,
    leech_since = excluded.leech_since, archived = excluded.archived, manual_known = excluded.manual_known,
    clinic_count = excluded.clinic_count, event_count = excluded.event_count, updated_at = now();
end $$;

create or replace function private.review_log_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform private.recompute_card(old.user_id, old.word_id);
    return old;
  end if;
  perform private.recompute_card(new.user_id, new.word_id);
  return new;
end $$;

create trigger review_log_replay after insert or delete on public.review_log
  for each row execute function private.review_log_changed();

-- Events are immutable; an undo deletes the event instead.
create or replace function private.review_log_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.id, new.user_id, new.word_id, new.kind, new.grade, new.hinted, new.reviewed_at)
     is distinct from (old.id, old.user_id, old.word_id, old.kind, old.grade, old.hinted, old.reviewed_at) then
    raise exception 'review_log events cannot be modified';
  end if;
  return new;
end $$;
create trigger review_log_no_edit before update on public.review_log
  for each row execute function private.review_log_immutable();

-- A changed retention target or weight set reschedules all of that user's cards.
create or replace function private.user_settings_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare wid uuid;
begin
  if tg_op = 'INSERT' or new.weights is distinct from old.weights
     or new.desired_retention is distinct from old.desired_retention then
    for wid in select word_id from public.user_cards where user_id = new.user_id loop
      perform private.recompute_card(new.user_id, wid);
    end loop;
  end if;
  return new;
end $$;
create trigger user_settings_reschedule after insert or update on public.user_settings
  for each row execute function private.user_settings_changed();

------------------------------------------------------------------------------------------------------
-- 5. Client API (exposed through PostgREST; runs as the signed-in user)
------------------------------------------------------------------------------------------------------
-- What the button labels need: the due date each grade would produce if the card were graded today.
create or replace function private.card_preview(uid uuid, s float8, d float8, last_review date, today date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  w float8[] := private.user_weights(uid);
  ret float8 := private.user_retention(uid);
  t integer := case when last_review is null then null else greatest(today - last_review, 0) end;
  g integer;
  st record;
  out jsonb := '{}';
begin
  for g in 1..3 loop
    select * into st from private.fsrs_step(s, d, t, g, w);
    out := out || jsonb_build_object(g::text, today + private.fsrs_interval(st.new_s, ret, w));
  end loop;
  return out;
end $$;

create view public.my_cards with (security_invoker = true) as
  select c.word_id, c.introduced_on, c.stability, c.difficulty, c.due, c.last_review, c.last_grade, c.reps,
         c.lapses, c.lapses_at_clinic, c.suspended, c.leech_since, c.archived, c.manual_known, c.clinic_count,
         c.clinic, c.event_count,
         (c.stability is not null and c.stability >= private.known_stability()) as known,
         case when c.stability is null then null
              else private.fsrs_retrievability(greatest(private.taipei_today() - c.last_review, 0),
                                               c.stability, private.user_weights(c.user_id)) end as retrievability,
         private.card_preview(c.user_id, c.stability, c.difficulty, c.last_review, private.taipei_today()) as preview
    from public.user_cards c
   where c.user_id = (select auth.uid());

-- Record one event (idempotent on its id) and return the card as it now stands.
create or replace function public.record_event(p_id uuid, p_word uuid, p_kind text, p_grade integer default null,
  p_hinted boolean default false, p_at timestamptz default now())
returns setof public.my_cards language plpgsql security invoker set search_path = '' as $$
begin
  if p_at > now() + interval '5 minutes' then raise exception 'event time is in the future'; end if;
  insert into public.review_log (id, word_id, kind, grade, hinted, reviewed_at)
  values (p_id, p_word, p_kind,
          case when p_hinted and p_grade = 3 then 2 else p_grade end,  -- a hinted recall counts as hard at most
          coalesce(p_hinted, false), p_at)
  on conflict (id) do nothing;
  return query select * from public.my_cards where word_id = p_word;
end $$;

-- Undo: delete one of your own events and return the card as it now stands.
create or replace function public.undo_event(p_id uuid)
returns setof public.my_cards language plpgsql security invoker set search_path = '' as $$
declare wid uuid;
begin
  delete from public.review_log where id = p_id and user_id = (select auth.uid()) returning word_id into wid;
  return query select * from public.my_cards where word_id = wid;
end $$;

-- Start today's new words: tops up today's intake to daily_new_max from the oldest words the user has
-- not started yet. Safe to call any number of times a day.
create or replace function public.start_todays_words()
returns setof public.my_cards language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  today date := private.taipei_today();
  cap integer;
  started integer;
begin
  if uid is null then raise exception 'not signed in'; end if;
  select coalesce((select daily_new_max from public.user_settings where user_id = uid), 5) into cap;
  select count(*) into started from public.user_cards where user_id = uid and introduced_on = today;
  if cap > started then
    insert into public.user_cards (user_id, word_id, introduced_on, due)
    select uid, w.id, today, today + 1
      from public.words w
     where (w.owner is null or w.owner = uid)
       and w.added <= today
       and not exists (select 1 from public.user_cards c where c.user_id = uid and c.word_id = w.id)
       -- a shared word the user already has as a personal word is skipped
       and not (w.owner is null and exists (select 1 from public.words p where p.owner = uid and p.slug = w.slug))
     order by (w.owner is not null) desc, w.added, w.created_at, w.slug
     limit cap - started;
  end if;
  return query select * from public.my_cards where introduced_on = today;
end $$;

------------------------------------------------------------------------------------------------------
-- 6. Scheduled-task API (private schema: not reachable from clients; called through Supabase MCP)
------------------------------------------------------------------------------------------------------
create or replace function private.require_text(obj jsonb, key text, what text) returns text
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(obj -> key) is distinct from 'string' or length(btrim(obj ->> key)) = 0 then
    raise exception '% needs a non-empty "%"', what, key;
  end if;
  return obj ->> key;
end $$;

create or replace function private.check_url(u text, what text) returns text
language plpgsql immutable set search_path = '' as $$
begin
  if u is null or u !~ '^https://[^/\s]+\.[^/\s]+' then raise exception '% must be an https:// URL, got %', what, u; end if;
  return u;
end $$;

-- Validates one word object in the shape the scheduled task writes; returns the normalised object.
create or replace function private.check_word(x jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  what text := 'word ' || coalesce(x ->> 'slug', x ->> 'id', '?');
  v_slug text := coalesce(x ->> 'slug', x ->> 'id');
  e jsonb;
begin
  if jsonb_typeof(x) <> 'object' then raise exception 'each word must be an object'; end if;
  if v_slug is null or v_slug !~ '^[a-z0-9][a-z0-9._-]*$' then raise exception '%: bad slug', what; end if;
  perform private.require_text(x, 'word', what);
  perform private.require_text(x, 'ipa', what);
  perform private.require_text(x, 'pos', what);
  perform private.require_text(x, 'zh', what);
  perform private.require_text(x, 'en_def', what);
  perform private.require_text(x, 'nuance', what);
  perform private.require_text(x, 'context', what);
  if jsonb_typeof(x -> 'collocations') <> 'array' or jsonb_array_length(x -> 'collocations') not between 2 and 6 then
    raise exception '%: collocations must be an array of 2-6 strings', what;
  end if;
  if jsonb_typeof(x -> 'examples') <> 'array' or jsonb_array_length(x -> 'examples') not between 1 and 4 then
    raise exception '%: examples must be an array of 1-4 {en, zh}', what;
  end if;
  for e in select * from jsonb_array_elements(x -> 'examples') loop
    if jsonb_typeof(e -> 'en') <> 'string' or jsonb_typeof(e -> 'zh') <> 'string' or (e ->> 'en') !~ '\*\*.+?\*\*' then
      raise exception '%: every example needs en (with the word in **...**) and zh', what;
    end if;
  end loop;
  perform private.require_text(x -> 'source', 'title', what || ' source');
  perform private.check_url(x -> 'source' ->> 'url', what || ' source.url');
  return jsonb_set(x, '{slug}', to_jsonb(v_slug));
end $$;

-- Everything the daily run needs to choose words and write the notification, in one call.
create or replace function private.scheduler_context() returns jsonb
language sql stable security definer set search_path = '' as $$
  with today as (select private.taipei_today() as d),
  owner_cards as (
    select c.*, w.slug, w.word, w.zh, w.owner as word_owner
      from public.user_cards c join public.words w on w.id = c.word_id
     where c.user_id = (select notify_user from private.app_config)
  )
  select jsonb_build_object(
    'today', (select d from today),
    'tomorrow', (select d + 1 from today),
    'iso_weekday', extract(isodow from (select d from today)),
    'today_published', exists (select 1 from public.days where date = (select d from today)),
    'existing_slugs', coalesce((select jsonb_agg(slug order by slug) from public.words where owner is null), '[]'),
    'recent_days', coalesce((select jsonb_agg(jsonb_build_object('date', date, 'topic', topic, 'title', hook ->> 'title')
                               order by date desc) from (select * from public.days order by date desc limit 7) d), '[]'),
    'used_urls', coalesce((select jsonb_agg(distinct u) from (
                   select hook ->> 'url' as u from public.days where date > (select d from today) - 90
                   union select source ->> 'url' from public.words where owner is null) x where u is not null), '[]'),
    'weak_words', coalesce((select jsonb_agg(slug) from (
                   select slug from owner_cards
                    where word_owner is null and not archived and stability is not null and stability < private.known_stability()
                      and (lapses >= 1 or last_grade in (1, 2))
                    order by lapses desc, difficulty desc limit 8) x), '[]'),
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
        'total', count(*),
        'known', count(*) filter (where stability >= private.known_stability()),
        'due_today', count(*) filter (where due <= (select d from today) and not suspended and not archived
                                         and introduced_on < (select d from today)),
        'overdue', count(*) filter (where due < (select d from today) and not suspended and not archived),
        'leeches', count(*) filter (where suspended and not archived),
        'most_forgotten', (select jsonb_agg(slug) from (select slug from owner_cards where lapses > 0 and not archived
                                                        order by lapses desc, difficulty desc limit 3) m))
      from owner_cards)
  )
$$;

-- Publish today's shared lesson: five new words plus the passage, atomically.
-- dry_run validates everything and rolls back.
create or replace function private.publish_day(payload jsonb, dry_run boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.taipei_today();
  d date := coalesce((payload ->> 'date')::date, today);
  x jsonb;
  ids uuid[] := '{}';
  weak_ids uuid[] := '{}';
  v_slug text;
  new_id uuid;
  marks integer;
begin
  if d <> today then raise exception 'date must be today (%), got %', today, d; end if;
  if exists (select 1 from public.days where date = d) then raise exception 'day % is already published', d; end if;
  if jsonb_typeof(payload -> 'words') <> 'array' or jsonb_array_length(payload -> 'words') <> 5 then
    raise exception 'words must be an array of exactly 5 word objects';
  end if;
  perform private.require_text(payload, 'topic', 'day');
  perform private.require_text(payload, 'passage_en', 'day');
  perform private.require_text(payload, 'passage_zh', 'day');
  perform private.require_text(payload -> 'hook', 'title', 'hook');
  perform private.require_text(payload -> 'hook', 'source', 'hook');
  perform private.check_url(payload -> 'hook' ->> 'url', 'hook.url');
  select count(*) into marks from regexp_matches(payload ->> 'passage_en', '\*\*.+?\*\*', 'g');
  if marks < 5 then raise exception 'passage_en must mark every target word with **...** (found %)', marks; end if;

  for x in select * from jsonb_array_elements(payload -> 'words') loop
    x := private.check_word(x);
    v_slug := x ->> 'slug';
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

  if dry_run then raise exception using errcode = 'P0001', message = 'dry_run_ok'; end if;
  return jsonb_build_object('date', d, 'words', (select jsonb_agg(w.slug) from public.words w where w.id = any (ids)));
exception when raise_exception then
  if sqlerrm = 'dry_run_ok' then return jsonb_build_object('dry_run', true, 'valid', true); end if;
  raise;
end $$;

-- Save one leech clinic for one user and put the card back into review from tomorrow.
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
  if jsonb_typeof(c) <> 'object' then raise exception 'clinic must be an object'; end if;
  perform private.require_text(c, 'diagnosis', 'clinic');
  if jsonb_typeof(c -> 'contrast') <> 'array' or jsonb_typeof(c -> 'examples') <> 'array'
     or jsonb_typeof(c -> 'quiz') <> 'array' or jsonb_array_length(c -> 'quiz') < 1 then
    raise exception 'clinic needs contrast, examples and quiz arrays';
  end if;
  for q in select * from jsonb_array_elements(c -> 'quiz') loop
    if not (q -> 'options') ? (q ->> 'answer') then
      raise exception 'quiz answer % is not one of its options', q ->> 'answer';
    end if;
  end loop;
  c := c || jsonb_build_object('date', private.taipei_today());
  insert into public.review_log (id, user_id, word_id, kind, reviewed_at)
  values (gen_random_uuid(), uid, wid, 'clinic', now());
  update public.user_cards set clinic = c where user_id = uid and word_id = wid;
  return jsonb_build_object('user_id', uid, 'slug', payload ->> 'slug', 'saved', true);
end $$;

------------------------------------------------------------------------------------------------------
-- 7. Privileges and row level security
------------------------------------------------------------------------------------------------------
alter table public.words enable row level security;
alter table public.days enable row level security;
alter table public.user_settings enable row level security;
alter table public.review_log enable row level security;
alter table public.user_cards enable row level security;
alter table private.app_config enable row level security;

revoke all on public.words, public.days, public.user_settings, public.review_log, public.user_cards, public.my_cards
  from public, anon, authenticated;
grant select on public.words, public.days, public.user_cards, public.my_cards to authenticated;
grant select, insert, delete on public.review_log to authenticated;
grant select, insert, update on public.user_settings to authenticated;

create policy "members read shared and own words" on public.words for select to authenticated
  using (owner is null or owner = (select auth.uid()));
create policy "members read days" on public.days for select to authenticated using (true);
create policy "read own cards" on public.user_cards for select to authenticated
  using (user_id = (select auth.uid()));
create policy "read own events" on public.review_log for select to authenticated
  using (user_id = (select auth.uid()));
create policy "add own events for own cards" on public.review_log for insert to authenticated
  with check (user_id = (select auth.uid())
              and exists (select 1 from public.user_cards c where c.user_id = (select auth.uid()) and c.word_id = review_log.word_id));
create policy "delete own events" on public.review_log for delete to authenticated
  using (user_id = (select auth.uid()));
create policy "read own settings" on public.user_settings for select to authenticated
  using (user_id = (select auth.uid()));
create policy "create own settings" on public.user_settings for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "update own settings" on public.user_settings for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Functions: nothing is executable unless granted here.
revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on function public.record_event(uuid, uuid, text, integer, boolean, timestamptz),
                           public.undo_event(uuid), public.start_todays_words() from public, anon;
grant execute on function public.record_event(uuid, uuid, text, integer, boolean, timestamptz),
                          public.undo_event(uuid), public.start_todays_words() to authenticated;
-- my_cards calls these as the invoking user; they only compute values for rows RLS already allows.
grant usage on schema private to authenticated;
grant execute on function private.card_preview(uuid, float8, float8, date, date), private.taipei_today(),
  private.user_weights(uuid), private.user_retention(uuid), private.fsrs_retrievability(float8, float8, float8[]),
  private.known_stability(), private.fsrs_factor(float8[]), private.fsrs_r8(float8),
  private.taipei_day(timestamptz) to authenticated;
