-- Shared by the *.test.sql files (\ir'd at their top).
create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'assertion failed: %', msg; end if; end $$;
create or replace function pg_temp.today() returns date language sql as $$ select private.taipei_today() $$;
-- A timestamp at noon Taipei, n days from today.
create or replace function pg_temp.at(n integer) returns timestamptz language sql as $$
  select ((private.taipei_today() + n) + time '12:00') at time zone 'Asia/Taipei' $$;
