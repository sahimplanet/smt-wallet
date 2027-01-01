create schema if not exists app_private;

create table public.profiles (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username = lower(username)),
  email text not null unique,
  full_name text not null,
  phone text not null,
  government_id text not null,
  account_number text not null unique,
  date_of_birth date not null,
  member_since date not null default current_date,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
grant select (auth_user_id, full_name, member_since)
  on public.profiles to authenticated;
create policy "Members can view their own profile"
  on public.profiles for select to authenticated
  using (auth_user_id = (select auth.uid()));

create view public.account_profile as
  select auth_user_id, username, full_name, member_since
  from public.profiles
  where auth_user_id = (select auth.uid());

alter view public.account_profile set (security_invoker = true);
revoke all on public.account_profile from anon;
grant select on public.account_profile to authenticated;

create table public.loan_requests (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(auth_user_id) on delete cascade,
  requested_amount numeric(12, 2) not null check (requested_amount > 0),
  purpose text not null check (char_length(purpose) between 5 and 500),
  status text not null default 'pending' check (status in ('pending', 'under_review', 'approved', 'declined', 'withdrawn')),
  created_at timestamptz not null default now()
);

alter table public.loan_requests enable row level security;
revoke all on public.loan_requests from anon, authenticated;
grant select on public.loan_requests to authenticated;
create policy "Members can view their own loan requests"
  on public.loan_requests for select to authenticated
  using (profile_id = (select auth.uid()));

create table public.support_requests (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(auth_user_id) on delete cascade,
  request_type text not null check (request_type in ('account_help', 'account_closure')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved', 'cancelled')),
  created_at timestamptz not null default now()
);

alter table public.support_requests enable row level security;
revoke all on public.support_requests from anon, authenticated;
grant select on public.support_requests to authenticated;
create policy "Members can view their own support requests"
  on public.support_requests for select to authenticated
  using (profile_id = (select auth.uid()));

create table public.username_recovery_requests (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(auth_user_id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'resolved', 'closed')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.username_recovery_requests enable row level security;
revoke all on public.username_recovery_requests from anon, authenticated;

create table app_private.rate_limit_buckets (
  bucket text primary key,
  window_started_at timestamptz not null,
  attempts integer not null check (attempts > 0)
);

revoke all on app_private.rate_limit_buckets from public, anon, authenticated;
grant all on app_private.rate_limit_buckets to service_role;

create or replace function public.consume_rate_limit(
  p_bucket text,
  p_limit integer,
  p_window_seconds integer
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_attempts integer;
begin
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'Invalid rate limit';
  end if;

  insert into app_private.rate_limit_buckets as buckets (bucket, window_started_at, attempts)
  values (p_bucket, now(), 1)
  on conflict (bucket) do update
    set window_started_at = case
          when buckets.window_started_at <= now() - make_interval(secs => p_window_seconds) then now()
          else buckets.window_started_at
        end,
        attempts = case
          when buckets.window_started_at <= now() - make_interval(secs => p_window_seconds) then 1
          else buckets.attempts + 1
        end
  returning attempts into current_attempts;

  return current_attempts <= p_limit;
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;
