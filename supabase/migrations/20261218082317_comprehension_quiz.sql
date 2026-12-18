-- Reading comprehension items (R43): one three-choice question per target word of a lesson.
-- The member reads the original sentence and picks the Chinese rendering of the part the
-- target word carries. Answers stay on the device; nothing here touches review scheduling.
alter table public.days add column comprehension jsonb
  check (comprehension is null or jsonb_typeof(comprehension) = 'array');

comment on column public.days.comprehension is
  'Array of {slug, sentence, stem, answer, distractors[2], why}. sentence is copied verbatim from passage_en.';

-- Validates the items of one lesson. slugs are the lesson's new and weak words; each gets exactly one item.
create or replace function private.check_comprehension(items jsonb, passage text, slugs text[]) returns void
language plpgsql immutable set search_path = '' as $$
declare
  q jsonb;
  seen text[] := '{}';
  s text;
  choices text[];
  what text;
begin
  if jsonb_typeof(items) is distinct from 'array' then raise exception 'comprehension must be an array'; end if;
  for q in select * from jsonb_array_elements(items) loop
    if jsonb_typeof(q) is distinct from 'object' then raise exception 'every comprehension item must be an object'; end if;
    s := private.require_text(q, 'slug', 'comprehension item');
    what := 'comprehension ' || s;
    if not s = any (slugs) then raise exception '% is not a word of this lesson', what; end if;
    if s = any (seen) then raise exception '% appears more than once', what; end if;
    seen := seen || s;
    perform private.require_text(q, 'sentence', what);
    if (q ->> 'sentence') !~ '\*\*.+?\*\*' then raise exception '% sentence must mark the target word with **...**', what; end if;
    if strpos(passage, q ->> 'sentence') = 0 then
      raise exception '% sentence must be copied verbatim from passage_en', what;
    end if;
    perform private.require_text(q, 'stem', what);
    if (q ->> 'stem') !~ '(＿|_){2,}' then raise exception '% stem needs a blank written as ＿＿', what; end if;
    perform private.require_text(q, 'answer', what);
    perform private.require_text(q, 'why', what);
    if jsonb_typeof(q -> 'distractors') is distinct from 'array' or jsonb_array_length(q -> 'distractors') <> 2
       or exists (select 1 from jsonb_array_elements(q -> 'distractors') x
                   where jsonb_typeof(x) <> 'string' or length(btrim(x #>> '{}')) = 0) then
      raise exception '% needs exactly 2 non-empty distractors', what;
    end if;
    choices := array[btrim(q ->> 'answer'), btrim(q -> 'distractors' ->> 0), btrim(q -> 'distractors' ->> 1)];
    if (select count(distinct c) from unnest(choices) c) <> 3 then
      raise exception '% options must all differ', what;
    end if;
  end loop;
  if cardinality(seen) <> (select count(distinct x) from unnest(slugs) x) then
    raise exception 'comprehension needs one item per target word (% of %)', cardinality(seen),
      (select count(distinct x) from unnest(slugs) x);
  end if;
end $$;

-- Adds (or with replace => true, rewrites) the items of an already published lesson.
create or replace function private.save_comprehension(p_date date, items jsonb, replace boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d public.days;
  slugs text[];
begin
  select * into d from public.days where date = p_date for update;
  if not found then raise exception 'no lesson on %', p_date; end if;
  if d.comprehension is not null and not replace then
    raise exception 'lesson % already has comprehension items', p_date;
  end if;
  select array_agg(w.slug) into slugs from public.words w where w.id = any (d.new_words || d.weak);
  perform private.check_comprehension(items, d.passage_en, slugs);
  update public.days set comprehension = items where date = p_date;
  return jsonb_build_object('date', p_date, 'items', jsonb_array_length(items), 'saved', true);
end $$;

-- publish_day now accepts an optional "comprehension" array, validated before anything is written.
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
  if payload ? 'comprehension' and jsonb_typeof(payload -> 'comprehension') <> 'null' then
    perform private.check_comprehension(payload -> 'comprehension', payload ->> 'passage_en',
      array(select w ->> 'slug' from jsonb_array_elements(payload -> 'words') w
            union select s from jsonb_array_elements_text(coalesce(payload -> 'weak', '[]')) s));
  end if;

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

  insert into public.days (date, new_words, topic, weak, passage_en, passage_zh, hook, comprehension)
  values (d, ids, payload ->> 'topic', weak_ids, payload ->> 'passage_en', payload ->> 'passage_zh', payload -> 'hook',
          nullif(payload -> 'comprehension', 'null'::jsonb));

  unlisted := array(select distinct u from unnest(unlisted) u where u is not null order by 1);
  if dry_run then raise exception using errcode = 'P0001', message = 'dry_run_ok', detail = array_to_string(unlisted, ','); end if;
  return jsonb_build_object('date', d, 'words', (select jsonb_agg(w.slug) from public.words w where w.id = any (ids)),
                            'comprehension', case when jsonb_typeof(payload -> 'comprehension') = 'array'
                              then jsonb_array_length(payload -> 'comprehension') else 0 end,
                            'unlisted_domains', to_jsonb(unlisted));
exception when raise_exception then
  get stacked diagnostics det = pg_exception_detail;
  if sqlerrm = 'dry_run_ok' then
    return jsonb_build_object('dry_run', true, 'valid', true,
                              'unlisted_domains', to_jsonb(coalesce(string_to_array(nullif(det, ''), ','), '{}'::text[])));
  end if;
  raise;
end $$;

revoke execute on function private.check_comprehension(jsonb, text, text[]), private.save_comprehension(date, jsonb, boolean)
  from public, anon, authenticated;
