-- Compute the plan and its pending IDs together. Only the public summary leaves private.
-- Today's cards participate in ranking, so reloading cannot refill a consumed allowance.
create or replace function private.intake_selection(uid uuid, today date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with settings as (
    select least(5, coalesce(s.daily_new_max, 5)) as cap, coalesce(s.review_limit, 30) as lim,
           coalesce(i.extra, 0) as extra, coalesce(i.skipped, false) as skipped
    from (values (uid)) u(id)
    left join public.user_settings s on s.user_id = u.id
    left join public.intake_days i on i.user_id = u.id and i.day = today
  ), load as (
    select count(*) filter (where due <= today and introduced_on < today
                                  and last_review is distinct from today) as due_left,
           count(*) filter (where due > today and due <= today + 7)::float8 / 7 as forecast
    from public.user_cards where user_id = uid and not archived and not suspended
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
    'next_ids', array(
      select id from slots where not slots.started
      order by automatic desc, kind, n
      limit case when skipped then 0 else greatest(0, least(30, base + greatest(extra, overage)) - plan.started) end
    ))
  from plan
$$;
revoke execute on function private.intake_selection(uuid, date) from public, anon, authenticated, service_role;

create or replace function private.intake_plan(uid uuid, today date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.intake_selection(uid, today) - 'next_ids'
$$;

create or replace function public.start_todays_words() returns setof public.my_cards
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  today date := private.taipei_today();
  plan jsonb;
begin
  if uid is null then raise exception 'not signed in'; end if;
  -- Serialize concurrent phone, tablet and desktop loads for this member.
  perform pg_advisory_xact_lock(hashtextextended('daily-vocab:intake:' || uid::text, 0));
  plan := private.intake_selection(uid, today);
  if (plan ->> 'skipped')::boolean then
    delete from public.user_cards where user_id = uid and introduced_on = today and event_count = 0;
  else
    insert into public.user_cards (user_id, word_id, introduced_on, due)
      select uid, id::uuid, today, today + 1 from jsonb_array_elements_text(plan -> 'next_ids') as ids(id)
      on conflict (user_id, word_id) do nothing;
  end if;
  return query select * from public.my_cards where introduced_on = today;
end $$;
