-- Phase 3: member settings go through one validated function (N4) instead of direct table writes.
-- Members could previously insert or update any column of their own user_settings row, including the FSRS
-- weights, which only the optimizer (R36, phase 4) should set. The old policies stay but no longer apply,
-- because the table privileges they guard are revoked here.

revoke insert, update on public.user_settings from authenticated;

-- Save the settings a member can change on the settings page. Null leaves a value unchanged.
-- Changing the retention target reschedules all of the member's cards (user_settings_reschedule trigger).
create or replace function public.save_settings(p_retention float8 default null, p_daily_new_max integer default null,
  p_review_limit integer default null) returns public.user_settings
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  s public.user_settings;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if p_retention is not null and (p_retention < 0.8 or p_retention > 0.95) then
    raise exception 'retention must be between 0.80 and 0.95';
  end if;
  insert into public.user_settings (user_id, desired_retention, daily_new_max, review_limit)
  values (uid, coalesce(p_retention, 0.9), coalesce(p_daily_new_max, 5), coalesce(p_review_limit, 30))
  on conflict (user_id) do update set
    desired_retention = coalesce(p_retention, public.user_settings.desired_retention),
    daily_new_max = coalesce(p_daily_new_max, public.user_settings.daily_new_max),
    review_limit = coalesce(p_review_limit, public.user_settings.review_limit),
    updated_at = now()
  returning * into s;
  return s;
end $$;

revoke execute on function public.save_settings(float8, integer, integer) from public, anon;
grant execute on function public.save_settings(float8, integer, integer) to authenticated;
