\ir _helpers.sql
-- Requirement R32/R34: members only ever see their own learning data; clients cannot write derived state.
begin;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a2', 'a2@example.com'),
  ('00000000-0000-0000-0000-0000000000b2', 'b2@example.com');
insert into public.words (id, slug, owner, origin, word, zh, added) values
  ('20000000-0000-0000-0000-000000000001', 'shared-x', null, 'daily', 'x', 'x', pg_temp.today() - 3),
  ('20000000-0000-0000-0000-000000000002', 'private-a', '00000000-0000-0000-0000-0000000000a2', 'user', 'pa', 'pa', pg_temp.today() - 3);
insert into public.user_cards (user_id, word_id, introduced_on, due) values
  ('00000000-0000-0000-0000-0000000000a2', '20000000-0000-0000-0000-000000000001', pg_temp.today() - 3, pg_temp.today() - 2),
  ('00000000-0000-0000-0000-0000000000a2', '20000000-0000-0000-0000-000000000002', pg_temp.today() - 3, pg_temp.today() - 2);
insert into public.review_log (id, user_id, word_id, kind, grade, reviewed_at) values
  ('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a2', '20000000-0000-0000-0000-000000000001',
   'grade', 3, pg_temp.at(-2));
insert into public.user_settings (user_id, daily_new_max) values ('00000000-0000-0000-0000-0000000000a2', 7);

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b2';
do $$
begin
  perform pg_temp.check((select count(*) from public.user_cards) = 0, 'B sees no cards of A');
  perform pg_temp.check((select count(*) from public.my_cards) = 0, 'my_cards is empty for B');
  perform pg_temp.check((select count(*) from public.review_log) = 0, 'B sees no events of A');
  perform pg_temp.check((select count(*) from public.user_settings) = 0, 'B sees no settings of A');
  perform pg_temp.check(not exists (select 1 from public.words where slug = 'private-a'), 'personal word hidden');
  perform pg_temp.check(exists (select 1 from public.words where slug = 'shared-x'), 'shared word visible');

  delete from public.review_log where id = '30000000-0000-0000-0000-000000000001';
  perform pg_temp.check(not found, 'B cannot delete A''s event');

  begin
    insert into public.review_log (id, word_id, kind, grade, reviewed_at)
    values (gen_random_uuid(), '20000000-0000-0000-0000-000000000001', 'grade', 3, now());
    raise exception 'event without a card accepted';
  exception when insufficient_privilege then null; end;

  begin
    insert into public.review_log (id, user_id, word_id, kind, grade, reviewed_at)
    values (gen_random_uuid(), '00000000-0000-0000-0000-0000000000a2', '20000000-0000-0000-0000-000000000001', 'grade', 1, now());
    raise exception 'event for another user accepted';
  exception when insufficient_privilege then null; end;

  begin
    update public.user_cards set due = current_date;
    raise exception 'user_cards writable';
  exception when insufficient_privilege then null; end;

  begin
    insert into public.words (slug, word, zh, added) values ('sneaky', 's', 's', current_date);
    raise exception 'words writable';
  exception when insufficient_privilege then null; end;

  begin
    perform private.publish_day('{}'::jsonb);
    raise exception 'scheduler function callable';
  exception when insufficient_privilege then null; end;

  begin
    perform private.save_clinic('{}'::jsonb);
    raise exception 'clinic function callable';
  exception when insufficient_privilege then null; end;

  begin
    perform private.recompute_card('00000000-0000-0000-0000-0000000000a2', '20000000-0000-0000-0000-000000000001');
    raise exception 'recompute callable';
  exception when insufficient_privilege then null; end;

  begin
    perform count(*) from public.legacy_words;
    raise exception 'legacy table readable';
  exception when insufficient_privilege then null; end;

  begin
    insert into public.user_settings (user_id, daily_new_max) values ('00000000-0000-0000-0000-0000000000a2', 1);
    raise exception 'settings for another user accepted';
  exception when insufficient_privilege or unique_violation then null; end;
  perform pg_temp.check((select daily_new_max from public.user_settings) is null, 'B settings untouched');
end $$;

reset role;
set local role anon;
do $$
begin
  begin
    perform count(*) from public.words;
    raise exception 'anon can read words';
  exception when insufficient_privilege then null; end;
  begin
    perform public.start_todays_words();
    raise exception 'anon can call start_todays_words';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  perform pg_temp.check((select daily_new_max from public.user_settings
                          where user_id = '00000000-0000-0000-0000-0000000000a2') = 7, 'A settings unchanged');
end $$;
rollback;
