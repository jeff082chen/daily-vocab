-- Phase 2: backlog-aware intake (R10, R11), self-added words (R13-R17), leech clinic every day (R19, prompt),
-- archive (R21, R30), material feedback (R38), source policy (R25) and a better weak-word pick (R22).

------------------------------------------------------------------------------------------------------
-- 1. Backlog-aware intake
------------------------------------------------------------------------------------------------------
-- review_limit: the daily review load at which new words start to slow down; at twice the limit they stop.
alter table public.user_settings
  add column review_limit integer not null default 30 check (review_limit between 5 and 500);

-- The member's manual choices for one day (R11): learn extra words, or skip new words today.
create table public.intake_days (
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  day date not null,
  extra integer not null default 0 check (extra between 0 and 30),
  skipped boolean not null default false,
  primary key (user_id, day)
);

-- How many new words the member should start today, and why.
--   load = max(reviews still due today, average reviews per day over the next 7 days)
--   auto = cap                         when load <= limit
--        = floor(cap * (2 - load/limit)) between limit and 2 * limit
--        = 0                           from 2 * limit
--   target = 0 when skipped, otherwise min(30, auto + extra)
create or replace function private.intake_plan(uid uuid, today date) returns jsonb
language sql stable security definer set search_path = '' as $$
  with s as (
    select coalesce((select daily_new_max from public.user_settings where user_id = uid), 5) as cap,
           coalesce((select review_limit from public.user_settings where user_id = uid), 30) as lim
  ), c as (
    select * from public.user_cards where user_id = uid and not suspended and not archived
  ), l as (
    select (select count(*) from c where due <= today and introduced_on < today
                                     and last_review is distinct from today)::integer as due_left,
           (select count(*) from c where due > today and due <= today + 7)::float8 / 7 as forecast
  ), o as (
    select coalesce((select extra from public.intake_days where user_id = uid and day = today), 0) as extra,
           coalesce((select skipped from public.intake_days where user_id = uid and day = today), false) as skipped
  ), a as (
    select greatest(0, least(s.cap, floor(s.cap * (2 - greatest(l.due_left, l.forecast) / s.lim))))::integer as auto
      from s, l
  )
  select jsonb_build_object(
    'cap', s.cap, 'limit', s.lim, 'due_left', l.due_left, 'forecast', round(l.forecast::numeric, 1),
    'auto', a.auto, 'extra', o.extra, 'skipped', o.skipped,
    'target', case when o.skipped then 0 else least(30, a.auto + o.extra) end,
    'started', (select count(*) from public.user_cards where user_id = uid and introduced_on = today))
  from s, l, o, a
$$;

-- Tops up today's new words to the plan's target (same signature as before, so older clients keep working).
-- Requested words come first (the member's own words and existing words they asked for, R14/R15), then the
-- oldest shared words. Skipping today removes today's new cards that have not been touched yet.
create or replace function public.start_todays_words() returns setof public.my_cards
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  today date := private.taipei_today();
  plan jsonb;
  target integer;
  started integer;
begin
  if uid is null then raise exception 'not signed in'; end if;
  plan := private.intake_plan(uid, today);
  target := (plan ->> 'target')::integer;
  if (plan ->> 'skipped')::boolean then
    delete from public.user_cards where user_id = uid and introduced_on = today and event_count = 0;
  end if;
  select count(*) into started from public.user_cards where user_id = uid and introduced_on = today;
  if target > started then
    insert into public.user_cards (user_id, word_id, introduced_on, due)
    select uid, w.id, today, today + 1
      from public.words w
     where (w.owner is null or w.owner = uid)
       and w.added <= today
       and not exists (select 1 from public.user_cards c where c.user_id = uid and c.word_id = w.id)
       and not (w.owner is null and exists (select 1 from public.words p where p.owner = uid and p.slug = w.slug))
     order by exists (select 1 from public.word_requests r
                       where r.user_id = uid and r.word_id = w.id and r.status = 'done') desc,
              (w.owner is not null) desc, w.added, w.created_at, w.slug
     limit target - started;
  end if;
  return query select * from public.my_cards where introduced_on = today;
end $$;

-- Today's intake plan for the signed-in member, for the page to explain it.
create or replace function public.today_plan() returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.intake_plan(auth.uid(), private.taipei_today())
$$;

-- Manual intake for today (R11). Null leaves a value unchanged.
create or replace function public.set_intake(p_extra integer default null, p_skip boolean default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  today date := private.taipei_today();
begin
  if uid is null then raise exception 'not signed in'; end if;
  insert into public.intake_days (user_id, day, extra, skipped)
  values (uid, today, greatest(0, least(30, coalesce(p_extra, 0))), coalesce(p_skip, false))
  on conflict (user_id, day) do update
    set extra = case when p_extra is null then public.intake_days.extra else greatest(0, least(30, p_extra)) end,
        skipped = coalesce(p_skip, public.intake_days.skipped);
  perform public.start_todays_words();
  return public.today_plan();
end $$;

------------------------------------------------------------------------------------------------------
-- 2. Self-added words
------------------------------------------------------------------------------------------------------
create table public.word_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  input text not null check (length(btrim(input)) between 1 and 80),
  sentence text check (sentence is null or length(sentence) <= 1000),
  url text check (url is null or url ~ '^https?://'),
  note text check (note is null or length(note) <= 500),
  status text not null default 'pending' check (status in ('pending', 'needs_confirmation', 'done')),
  suggestion text,                                               -- for needs_confirmation (R16)
  word_id uuid references public.words (id) on delete set null,  -- the word it resolved to
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index word_requests_user_idx on public.word_requests (user_id, status);

-- 'Take Stock ' -> 'take-stock'. Returns null when nothing usable is left (e.g. not English).
create or replace function private.slugify(s text) returns text
language sql immutable set search_path = '' as $$
  select nullif(regexp_replace(regexp_replace(lower(btrim(s)), '\s+', '-', 'g'), '[^a-z0-9._-]', '', 'g'), '')
$$;

-- Add a word to my word list (R13). A word that already exists is linked at once (R15); otherwise the
-- request waits for the next scheduled run to write its material (R14).
create or replace function public.add_word(p_input text, p_sentence text default null, p_url text default null,
  p_note text default null) returns public.word_requests
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  v_slug text := private.slugify(p_input);
  wid uuid;
  req public.word_requests;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if v_slug is not null and v_slug ~ '^[a-z0-9][a-z0-9._-]*$' then
    select w.id into wid from public.words w
     where w.slug = v_slug and (w.owner = uid or w.owner is null)
     order by (w.owner is not null) desc limit 1;
  end if;
  insert into public.word_requests (user_id, input, sentence, url, note, status, word_id)
  values (uid, btrim(p_input), nullif(btrim(p_sentence), ''), nullif(btrim(p_url), ''), nullif(btrim(p_note), ''),
          case when wid is null then 'pending' else 'done' end, wid)
  returning * into req;
  return req;
end $$;

------------------------------------------------------------------------------------------------------
-- 3. Material feedback (R38)
------------------------------------------------------------------------------------------------------
create table public.word_feedback (
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  word_id uuid not null references public.words (id) on delete cascade,
  kind text not null check (kind in ('too_easy', 'too_obscure')),
  created_at timestamptz not null default now(),
  primary key (user_id, word_id)
);

------------------------------------------------------------------------------------------------------
-- 4. Source policy (R25)
------------------------------------------------------------------------------------------------------
create table private.source_policy (
  domain text primary key,
  policy text not null check (policy in ('allow', 'block'))
);
insert into private.source_policy (domain, policy) values
  -- markets, tech
  ('reuters.com', 'allow'), ('bloomberg.com', 'allow'), ('wsj.com', 'allow'), ('ft.com', 'allow'),
  ('cnbc.com', 'allow'), ('economist.com', 'allow'), ('apnews.com', 'allow'),
  -- Taiwan
  ('bbc.com', 'allow'), ('bbc.co.uk', 'allow'), ('nytimes.com', 'allow'), ('focustaiwan.tw', 'allow'),
  ('taipeitimes.com', 'allow'), ('cw.com.tw', 'allow'), ('twreporter.org', 'allow'), ('udn.com', 'allow'),
  ('chinatimes.com', 'allow'), ('ltn.com.tw', 'allow'), ('ctee.com.tw', 'allow'), ('storm.mg', 'allow'),
  ('cna.com.tw', 'allow'),
  -- ethics, psychology, gender
  ('theatlantic.com', 'allow'), ('theguardian.com', 'allow'), ('newyorker.com', 'allow'),
  ('scientificamerican.com', 'allow'), ('npr.org', 'allow'), ('nature.com', 'allow'),
  -- music
  ('gramophone.co.uk', 'allow'), ('classical-music.com', 'allow'), ('choirandorgan.com', 'allow'),
  ('billboard.com', 'allow'), ('rollingstone.com', 'allow'), ('pitchfork.com', 'allow'),
  -- film, comics, animation
  ('variety.com', 'allow'), ('hollywoodreporter.com', 'allow'), ('deadline.com', 'allow'), ('vulture.com', 'allow'),
  ('polygon.com', 'allow'), ('avclub.com', 'allow'), ('marvel.com', 'allow'), ('dc.com', 'allow'),
  ('boxofficemojo.com', 'allow'),
  -- official data (government statistics, central banks, regulators)
  ('gov', 'allow'), ('gov.tw', 'allow'), ('federalreserve.gov', 'allow'),
  -- dictionaries (material for self-added words)
  ('merriam-webster.com', 'allow'), ('cambridge.org', 'allow'), ('oxfordlearnersdictionaries.com', 'allow'),
  ('collinsdictionary.com', 'allow'), ('vocabulary.com', 'allow'),
  -- aggregators, syndication and content farms
  ('msn.com', 'block'), ('yahoo.com', 'block'), ('news.google.com', 'block'), ('flipboard.com', 'block'),
  ('newsbreak.com', 'block'), ('ground.news', 'block'), ('inf.news', 'block'), ('kknews.cc', 'block'),
  ('toutiao.com', 'block'), ('sohu.com', 'block'), ('163.com', 'block'), ('prnewswire.com', 'block'),
  ('globenewswire.com', 'block'), ('businesswire.com', 'block');

create or replace function private.url_domain(u text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(lower(substring(u from '^https?://([^/:?#]+)')), '^www\.', '')
$$;

-- 'allow', 'block' or 'unlisted' for a URL; subdomains inherit their parent's policy.
create or replace function private.source_status(u text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.policy from private.source_policy p
                    where private.url_domain(u) = p.domain or private.url_domain(u) like '%.' || p.domain
                    order by length(p.domain) desc limit 1), 'unlisted')
$$;

-- Raises on a blocked source; returns the URL's domain when it is not on the allow list, else null.
create or replace function private.check_source(u text, what text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare st text := private.source_status(u);
begin
  if st = 'block' then
    raise exception '% uses a blocked source (%): use the original publisher instead', what, private.url_domain(u);
  end if;
  return case when st = 'unlisted' then private.url_domain(u) end;
end $$;

-- Share of sources on the allow list, for checking how well the daily run follows the rules.
create or replace function private.source_compliance(since date default null) returns table (policy text, n bigint)
language sql stable security definer set search_path = '' as $$
  select private.source_status(u), count(*) from (
    select hook ->> 'url' as u from public.days where since is null or date >= since
    union all
    select source ->> 'url' from public.words where origin = 'daily' and (since is null or added >= since)) x
  where u is not null group by 1 order by 1
$$;

------------------------------------------------------------------------------------------------------
-- 5. Scheduled-task API
------------------------------------------------------------------------------------------------------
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

-- Publish today's shared lesson (unchanged contract); sources are now checked against the source policy and
-- the result lists any source domains that are not on the allow list.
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
  if jsonb_typeof(payload -> 'words') <> 'array' or jsonb_array_length(payload -> 'words') <> 5 then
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

-- Resolve one pending word request (R14-R16). payload is one of
--   {"request_id": ..., "word": {...word object as in publish_day...}}   write the member's own word
--   {"request_id": ..., "existing_slug": "..."}                          link an existing shared word (R15)
--   {"request_id": ..., "needs_confirmation": "建議的拼法或說明"}           cannot tell what was meant (R16)
create or replace function private.fulfill_request(payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  req public.word_requests;
  x jsonb;
  v_slug text;
  wid uuid;
  unlisted text;
begin
  select * into req from public.word_requests where id = (payload ->> 'request_id')::uuid for update;
  if not found then raise exception 'no request %', payload ->> 'request_id'; end if;
  if req.status <> 'pending' then raise exception 'request % is %, not pending', req.id, req.status; end if;

  if payload ? 'needs_confirmation' then
    perform private.require_text(payload, 'needs_confirmation', 'request');
    update public.word_requests set status = 'needs_confirmation', suggestion = payload ->> 'needs_confirmation',
           updated_at = now() where id = req.id;
    return jsonb_build_object('request_id', req.id, 'status', 'needs_confirmation');
  end if;

  if payload ? 'existing_slug' then
    select w.id into wid from public.words w
     where w.slug = payload ->> 'existing_slug' and (w.owner = req.user_id or w.owner is null)
     order by (w.owner is not null) desc limit 1;
    if wid is null then raise exception 'no word %', payload ->> 'existing_slug'; end if;
  else
    x := private.check_word(payload -> 'word');
    v_slug := x ->> 'slug';
    unlisted := private.check_source(x -> 'source' ->> 'url', 'word ' || v_slug || ' source.url');
    select w.id into wid from public.words w
     where w.slug = v_slug and (w.owner = req.user_id or w.owner is null)
     order by (w.owner is not null) desc limit 1;
    if wid is null then
      insert into public.words (slug, owner, origin, word, ipa, pos, zh, en_def, nuance, collocations, examples,
                                context, source, added)
      values (v_slug, req.user_id, 'user', x ->> 'word', x ->> 'ipa', x ->> 'pos', x ->> 'zh', x ->> 'en_def',
              x ->> 'nuance', x -> 'collocations', x -> 'examples', x ->> 'context', x -> 'source',
              private.taipei_today())
      returning id into wid;
    end if;
  end if;
  update public.word_requests set status = 'done', word_id = wid, suggestion = null, updated_at = now()
   where id = req.id;
  return jsonb_build_object('request_id', req.id, 'status', 'done',
                            'slug', (select slug from public.words where id = wid), 'unlisted_domain', unlisted);
end $$;

------------------------------------------------------------------------------------------------------
-- 6. Privileges and row level security
------------------------------------------------------------------------------------------------------
alter table public.intake_days enable row level security;
alter table public.word_requests enable row level security;
alter table public.word_feedback enable row level security;
alter table private.source_policy enable row level security;

revoke all on public.intake_days, public.word_requests, public.word_feedback from public, anon, authenticated;
grant select on public.intake_days to authenticated;
grant select, delete on public.word_requests to authenticated;
grant update (input, sentence, url, note, status, updated_at) on public.word_requests to authenticated;
grant select, insert, update (kind, created_at), delete on public.word_feedback to authenticated;

create policy "read own intake" on public.intake_days for select to authenticated
  using (user_id = (select auth.uid()));
create policy "read own requests" on public.word_requests for select to authenticated
  using (user_id = (select auth.uid()));
-- Editing a request that is not done yet sends it back to the queue (R17).
create policy "edit own open requests" on public.word_requests for update to authenticated
  using (user_id = (select auth.uid()) and status <> 'done')
  with check (user_id = (select auth.uid()) and status = 'pending' and word_id is null);
create policy "delete own open requests" on public.word_requests for delete to authenticated
  using (user_id = (select auth.uid()) and status <> 'done');
create policy "read own feedback" on public.word_feedback for select to authenticated
  using (user_id = (select auth.uid()));
create policy "give feedback on visible words" on public.word_feedback for insert to authenticated
  with check (user_id = (select auth.uid())
              and exists (select 1 from public.words w where w.id = word_feedback.word_id
                            and (w.owner is null or w.owner = (select auth.uid()))));
create policy "change own feedback" on public.word_feedback for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "withdraw own feedback" on public.word_feedback for delete to authenticated
  using (user_id = (select auth.uid()));

-- New functions are executable by PUBLIC by default; only the client API is opened to members.
revoke execute on function private.intake_plan(uuid, date), private.slugify(text), private.url_domain(text),
  private.source_status(text), private.check_source(text, text), private.source_compliance(date),
  private.fulfill_request(jsonb) from public, anon, authenticated;
revoke execute on function public.today_plan(), public.set_intake(integer, boolean),
  public.add_word(text, text, text, text) from public, anon;
grant execute on function public.today_plan(), public.set_intake(integer, boolean),
  public.add_word(text, text, text, text) to authenticated;
