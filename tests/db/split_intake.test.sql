\ir _helpers.sql
begin;
insert into auth.users(id,email) values ('00000000-0000-0000-0000-0000000000e1','slots@example.com');
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
insert into public.words(slug,word,zh,added)
select 'lesson-'||i, 'lesson '||i,'課',pg_temp.today() from generate_series(1,5) i;
insert into public.words(slug,word,zh,added)
select 'past-'||i, 'past '||i,'舊',pg_temp.today()-1000+i from generate_series(1,16) i;
insert into public.words(slug,word,zh,added,owner,origin)
select 'custom-'||i,'custom '||i,'自',pg_temp.today(),auth.uid(),'user' from generate_series(1,3) i;
insert into public.word_requests(user_id,word_id,input,status)
select auth.uid(),id,word,'done' from public.words where slug in ('past-1','lesson-1');

do $$
declare
  p jsonb;
  u uuid := auth.uid();
  t date := pg_temp.today();
begin
  perform pg_temp.check(not has_function_privilege('authenticated','private.intake_selection(uuid,date)','execute'),
                        'selection is internal');
  perform public.start_todays_words();
  p := public.today_plan();
  perform pg_temp.check(p @> '{"custom":2,"backlog":1,"lesson":0,"started":3}' and not (p ? 'next_ids'),
                        'early load before publication: ' || p::text);
  perform pg_temp.check((select count(*) from public.user_cards c join public.words w on w.id=c.word_id
    where c.user_id=u and w.slug in ('past-1','past-2'))=2, 'requested shared word and oldest backlog');
  insert into public.days(date,new_words)
    select t,array_agg(id order by slug) from public.words where slug like 'lesson-%';
  perform public.start_todays_words();
  perform public.start_todays_words();
  p := public.today_plan();
  perform pg_temp.check(p @> '{"custom":2,"backlog":1,"lesson":5,"started":8,"target":8}',
                        'late lesson fills all five slots once: ' || p::text);
  perform pg_temp.check((select count(*) from public.user_cards where user_id=u and due=t+1)=8,'due tomorrow');
  p := public.set_intake(p_extra => 3);
  perform public.start_todays_words();
  perform pg_temp.check((public.today_plan()->>'started')::int=11, 'manual extra counted once');
  p := public.set_intake(0,true);
  perform pg_temp.check(p @> '{"target":0,"started":0}', 'skip across all groups');
  insert into public.user_settings(user_id,daily_new_max,review_limit) values(u,0,5);
  p := public.set_intake(p_skip => false);
  perform pg_temp.check((p->>'started')::int=0, 'zero pauses all groups');
  update public.user_settings set daily_new_max=5 where user_id=u;
  insert into public.user_cards(user_id,word_id,introduced_on,due)
    select u,id,t-2,t from public.words where slug like 'past-%' order by slug desc limit 10;
  perform public.start_todays_words();
  perform pg_temp.check((public.today_plan()->>'started')::int=0, 'double load pauses everything');
  update public.user_cards set due=t+8 where user_id=u and word_id in
    (select word_id from public.user_cards where user_id=u limit 3);
  perform public.start_todays_words();
  p := public.today_plan();
  perform pg_temp.check(p @> '{"lesson":3,"custom":0,"backlog":0,"due_left":7}', 'load reduces lesson first: '|| p::text);
  -- Reviewing today's cards does not lower the load, so it brings nothing back (2026-12-22).
  update public.user_cards set due=t+3, last_review=t where user_id=u and due=t;
  perform public.start_todays_words();
  p := public.today_plan();
  perform pg_temp.check(p @> '{"lesson":3,"custom":0,"backlog":0,"due_left":7}', 'no refill after reviews: '|| p::text);
  -- A real drop in load (here the reviewed cards are archived) still tops up on the next load.
  update public.user_cards set archived=true where user_id=u and last_review=t;
  perform public.start_todays_words();
  perform pg_temp.check(public.today_plan() @> '{"lesson":5,"custom":2,"backlog":1}', 'recovery after the load drops');
end $$;

-- Cutover from the old shared quota: yesterday's carryover plus four lesson words.
insert into auth.users(id,email) values ('00000000-0000-0000-0000-0000000000e2','cutover@example.com');
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
insert into public.user_cards(user_id,word_id,introduced_on,due)
select auth.uid(), id, pg_temp.today(), pg_temp.today()+1 from public.words
where slug in ('past-2','lesson-1','lesson-2','lesson-3','lesson-4');
set local role authenticated;
do $$
begin
  perform public.start_todays_words();
  perform public.start_todays_words();
  perform pg_temp.check(public.today_plan() @> '{"lesson":5,"custom":0,"backlog":1,"started":6}',
                        'only the missing lesson word is added and another member’s custom words stay private');
end $$;
rollback;
