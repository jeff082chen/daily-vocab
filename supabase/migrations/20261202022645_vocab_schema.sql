-- Baseline: the schema as deployed on 2026-12-02 (reconstructed from the live catalog on 2026-12-09).
-- Kept so that every later migration applies to a known starting point.

create table public.words (
  id text primary key,
  word text not null,
  ipa text,
  pos text,
  zh text,
  en_def text,
  nuance text,
  collocations jsonb not null default '[]'::jsonb,
  examples jsonb not null default '[]'::jsonb,
  context text,
  source jsonb,
  added date not null,
  status text not null default 'learning' check (status in ('learning', 'known')),
  interval_days integer not null default 0,
  ease numeric not null default 2.5,
  reps integer not null default 0,
  lapses integer not null default 0,
  due date not null,
  last_reviewed date,
  last_grade text,
  history jsonb not null default '[]'::jsonb,
  suspended boolean not null default false,
  leech_since date,
  lapses_at_clinic integer not null default 0,
  clinic jsonb,
  clinic_count integer not null default 0,
  updated_at timestamptz not null default now()
);
create index words_due_idx on public.words (due);

create table public.days (
  date date primary key,
  new_words jsonb not null default '[]'::jsonb,
  topic text,
  weak jsonb not null default '[]'::jsonb,
  passage_en text,
  passage_zh text,
  hook jsonb,
  created_at timestamptz not null default now()
);

create table public.clinics (
  date date primary key,
  words jsonb not null default '[]'::jsonb,
  note text,
  created_at timestamptz not null default now()
);

create table public.app_owner (
  singleton boolean primary key default true check (singleton),
  user_id uuid unique references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create schema if not exists private;
grant usage on schema private to authenticated;

create or replace function private.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_owner where user_id = (select auth.uid()));
$$;
revoke all on function private.is_owner() from public;
grant execute on function private.is_owner() to authenticated;

create or replace function private.claim_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.app_owner (user_id) values (new.id) on conflict (singleton) do nothing;
  return new;
end $$;
revoke all on function private.claim_owner() from public;

create trigger on_auth_user_created_claim_owner
  after insert on auth.users for each row execute function private.claim_owner();

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;

create trigger words_touch before update on public.words
  for each row execute function public.touch_updated_at();

alter table public.words enable row level security;
alter table public.days enable row level security;
alter table public.clinics enable row level security;
alter table public.app_owner enable row level security;

revoke all on public.words, public.days, public.clinics, public.app_owner from anon, authenticated;
grant select, update on public.words to authenticated;
grant select on public.days, public.clinics, public.app_owner to authenticated;

create policy "owner reads words" on public.words for select to authenticated using ((select private.is_owner()));
create policy "owner updates words" on public.words for update to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy "owner reads days" on public.days for select to authenticated using ((select private.is_owner()));
create policy "owner reads clinics" on public.clinics for select to authenticated using ((select private.is_owner()));
create policy "user sees own owner row" on public.app_owner for select to authenticated
  using (user_id = (select auth.uid()));
