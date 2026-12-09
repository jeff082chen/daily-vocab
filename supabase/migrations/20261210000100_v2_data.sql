-- v2 data migration: legacy_* (v1) -> shared catalogue + the owner's cards and full event history.
-- Every v1 history entry becomes a 'grade' event; the replay trigger then derives the FSRS state.

insert into private.app_config (notify_user)
select user_id from public.legacy_app_owner where user_id is not null;

insert into public.words (slug, owner, origin, word, ipa, pos, zh, en_def, nuance, collocations, examples, context,
                          source, added, created_at)
select id, null, 'daily', word, ipa, pos, coalesce(zh, ''), en_def, nuance, collocations, examples, context, source,
       added, updated_at
  from public.legacy_words;

insert into public.days (date, new_words, topic, weak, passage_en, passage_zh, hook, created_at)
select d.date,
       coalesce((select array_agg(w.id order by s.ord) from jsonb_array_elements_text(d.new_words) with ordinality s(slug, ord)
                   join public.words w on w.slug = s.slug and w.owner is null), '{}'),
       d.topic,
       coalesce((select array_agg(w.id order by s.ord) from jsonb_array_elements_text(d.weak) with ordinality s(slug, ord)
                   join public.words w on w.slug = s.slug and w.owner is null), '{}'),
       d.passage_en, d.passage_zh, d.hook, d.created_at
  from public.legacy_days d;

insert into public.user_cards (user_id, word_id, introduced_on, due)
select o.user_id, w.id, lw.added, lw.added + 1
  from public.legacy_words lw
  join public.words w on w.slug = lw.id and w.owner is null
  cross join (select user_id from public.legacy_app_owner where user_id is not null) o;

-- Grades: v1 kept at most one entry per word per day; noon Taipei keeps them on the right day.
insert into public.review_log (id, user_id, word_id, kind, grade, hinted, reviewed_at)
select gen_random_uuid(), o.user_id, w.id, 'grade',
       case h.e ->> 'g' when 'again' then 1 when 'hard' then 2 when 'good' then 3 end,
       coalesce((h.e ->> 'hint')::boolean, false),
       ((h.e ->> 'd')::date + time '12:00' + h.ord * interval '1 second') at time zone 'Asia/Taipei'
  from public.legacy_words lw
  join public.words w on w.slug = lw.id and w.owner is null
  cross join (select user_id from public.legacy_app_owner where user_id is not null) o
  cross join lateral jsonb_array_elements(lw.history) with ordinality h(e, ord)
 where h.e ->> 'g' in ('again', 'hard', 'good')
 order by w.id, h.ord;

-- "I already knew this word" (v1 wrote last_grade = 'known' and no history entry).
insert into public.review_log (id, user_id, word_id, kind, reviewed_at)
select gen_random_uuid(), o.user_id, w.id, 'known', (lw.last_reviewed + time '13:00') at time zone 'Asia/Taipei'
  from public.legacy_words lw
  join public.words w on w.slug = lw.id and w.owner is null
  cross join (select user_id from public.legacy_app_owner where user_id is not null) o
 where lw.last_grade = 'known' and lw.last_reviewed is not null;
