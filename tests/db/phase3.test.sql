\ir _helpers.sql
-- Phase 3: settings only through save_settings (N4).
begin;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'e1@example.com'),
  ('00000000-0000-0000-0000-0000000000f1', 'f1@example.com');
insert into public.words (slug, word, zh, added) values ('p3-alpha', 'p3-alpha', '甲', pg_temp.today() - 10);
insert into public.user_cards (user_id, word_id, introduced_on, due)
select '00000000-0000-0000-0000-0000000000e1', id, pg_temp.today() - 5, pg_temp.today() - 4 from public.words where slug = 'p3-alpha';
insert into public.review_log (id, user_id, word_id, kind, grade, reviewed_at)
select gen_random_uuid(), '00000000-0000-0000-0000-0000000000e1', id, 'grade', 3, pg_temp.at(-4) from public.words where slug = 'p3-alpha';
insert into public.user_settings (user_id, daily_new_max) values ('00000000-0000-0000-0000-0000000000f1', 9);

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true);
set local role authenticated;
do $$
declare
  s public.user_settings;
  due_before date := (select due from public.my_cards);
  n int;
begin
  -- First save creates the row with defaults for the values not given.
  s := public.save_settings(p_daily_new_max => 8);
  perform pg_temp.check(s.daily_new_max = 8 and s.desired_retention = 0.9 and s.review_limit = 30, 'created: ' || row_to_json(s)::text);
  -- Null keeps a value; a lower retention target spaces the reviews further apart.
  s := public.save_settings(p_retention => 0.8);
  perform pg_temp.check(s.daily_new_max = 8 and s.desired_retention = 0.8, 'retention saved: ' || row_to_json(s)::text);
  perform pg_temp.check((select due from public.my_cards) > due_before, 'lower retention reschedules later');
  s := public.save_settings(p_review_limit => 50);
  perform pg_temp.check(s.review_limit = 50 and s.desired_retention = 0.8, 'review limit saved');

  begin
    perform public.save_settings(p_retention => 0.99);
    raise exception 'retention 0.99 accepted';
  exception when raise_exception then
    if sqlerrm = 'retention 0.99 accepted' then raise; end if;
  end;
  begin
    perform public.save_settings(p_daily_new_max => 31);
    raise exception 'daily max 31 accepted';
  exception when check_violation then null; end;

  -- Direct writes are no longer allowed, so members cannot set their own FSRS weights.
  begin
    update public.user_settings set weights = array_fill(1::float8, array[21]);
    raise exception 'direct update accepted';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.user_settings (user_id) values ('00000000-0000-0000-0000-0000000000e1');
    raise exception 'direct insert accepted';
  exception when insufficient_privilege then null; end;

  select count(*) into n from public.user_settings;
  perform pg_temp.check(n = 1, 'sees only own settings');
end $$;
reset role;

do $$ begin
  perform pg_temp.check((select daily_new_max from public.user_settings
                          where user_id = '00000000-0000-0000-0000-0000000000f1') = 9, 'other member untouched');
end $$;

set local role anon;
do $$ begin
  begin
    perform public.save_settings(p_daily_new_max => 1);
    raise exception 'anon can save settings';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
