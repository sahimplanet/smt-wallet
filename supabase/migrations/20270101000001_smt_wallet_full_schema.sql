-- SMT Wallet extended schema for applications, documents, balances, debt,
-- last seen tracking, registration counts, and form submissions.
-- Run this in Supabase Dashboard -> SQL Editor (after 20270101000000_morrow_account_flows.sql).

-- 1. Extend public.profiles with financial and activity tracking columns
alter table public.profiles
  add column if not exists balance numeric(14, 2) not null default 0,
  add column if not exists debt numeric(14, 2) not null default 0,
  add column if not exists last_seen_at timestamptz,
  add column if not exists registration_count integer not null default 1 check (registration_count >= 1),
  add column if not exists must_change_credentials boolean not null default false,
  add column if not exists kra_pin text,
  add column if not exists certificate_number text,
  add column if not exists gender text,
  add column if not exists home_location text;

-- Update member-safe view so authenticated users can read their own balance, debt, last seen, and registration count
drop view if exists public.account_profile;
create view public.account_profile as
  select
    auth_user_id,
    username,
    full_name,
    member_since,
    balance,
    debt,
    last_seen_at,
    registration_count,
    must_change_credentials
  from public.profiles
  where auth_user_id = (select auth.uid());

alter view public.account_profile set (security_invoker = true);
revoke all on public.account_profile from anon;
grant select on public.account_profile to authenticated;

-- Allow authenticated users to read their own extra profile columns via RLS
grant select (balance, debt, last_seen_at, registration_count, must_change_credentials)
  on public.profiles to authenticated;

-- 2. Applications table (captures every account-opening registration before approval)
create table if not exists public.applications (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid references auth.users(id) on delete set null,
  full_name text not null,
  kra_pin text not null,
  id_number text not null,
  certificate_number text not null,
  phone text not null,
  gender text not null check (gender in ('Female', 'Male', 'Other')),
  home_location text not null,
  email text not null,
  id_front_path text,
  id_back_path text,
  selfie_path text,
  google_form_id text,
  google_drive_folder_url text,
  forwarded_to_email text,
  email_forwarded boolean not null default false,
  registration_attempt integer not null default 1 check (registration_attempt >= 1),
  status text not null default 'pending' check (status in ('pending', 'verified', 'approved', 'rejected')),
  admin_notes text,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_applications_email on public.applications (lower(email));
create index if not exists idx_applications_phone on public.applications (phone);
create index if not exists idx_applications_status on public.applications (status, created_at desc);

alter table public.applications enable row level security;
revoke all on public.applications from public, anon, authenticated;
grant select on public.applications to authenticated;
create policy "Applicants can view their own linked applications"
  on public.applications for select to authenticated
  using (auth_user_id = (select auth.uid()));

-- 3. Application documents table (ID front, ID back, selfie metadata)
create table if not exists public.application_documents (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  document_type text not null check (document_type in ('id_front', 'id_back', 'selfie', 'other')),
  storage_bucket text not null default 'identity-documents',
  storage_path text not null,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_application_documents_app on public.application_documents (application_id);

alter table public.application_documents enable row level security;
revoke all on public.application_documents from public, anon, authenticated;
grant select on public.application_documents to authenticated;
create policy "Applicants can view their own document records"
  on public.application_documents for select to authenticated
  using (
    exists (
      select 1
      from public.applications a
      where a.id = application_documents.application_id
        and a.auth_user_id = (select auth.uid())
    )
  );

-- 4. Registration attempts summary table (tracks how many times each phone/email registered)
create table if not exists public.registration_stats (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique,
  email text,
  registration_count integer not null default 1 check (registration_count >= 1),
  first_registered_at timestamptz not null default now(),
  last_registered_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

alter table public.registration_stats enable row level security;
revoke all on public.registration_stats from public, anon, authenticated;
grant all on public.registration_stats to service_role;

-- 5. Wallet transactions ledger (tracks balance and debt changes)
create table if not exists public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(auth_user_id) on delete cascade,
  direction text not null check (direction in ('credit', 'debit', 'debt_added', 'debt_repaid')),
  amount numeric(14, 2) not null check (amount > 0),
  balance_after numeric(14, 2),
  debt_after numeric(14, 2),
  description text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_wallet_transactions_profile on public.wallet_transactions (profile_id, created_at desc);

alter table public.wallet_transactions enable row level security;
revoke all on public.wallet_transactions from public, anon, authenticated;
grant select on public.wallet_transactions to authenticated;
create policy "Members can view their own transactions"
  on public.wallet_transactions for select to authenticated
  using (profile_id = (select auth.uid()));

-- 6. Form submissions tracker (tracks Google Forms & app submissions count)
create table if not exists public.form_submissions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid references public.profiles(auth_user_id) on delete set null,
  application_id uuid references public.applications(id) on delete set null,
  form_id text,
  respondent_email text,
  submission_source text not null default 'app' check (submission_source in ('app', 'google_form')),
  submitted_at timestamptz not null default now()
);

create index if not exists idx_form_submissions_email on public.form_submissions (lower(respondent_email));
create index if not exists idx_form_submissions_profile on public.form_submissions (profile_id);

alter table public.form_submissions enable row level security;
revoke all on public.form_submissions from public, anon, authenticated;
grant select on public.form_submissions to authenticated;
create policy "Members can view their own form submissions"
  on public.form_submissions for select to authenticated
  using (profile_id = (select auth.uid()));

-- 7. Helper RPC (service_role only) to atomically increment registration count
create or replace function public.record_registration_attempt(
  p_phone text,
  p_email text
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_count integer;
begin
  insert into public.registration_stats as rs (phone, email, registration_count, first_registered_at, last_registered_at, last_seen_at)
  values (p_phone, lower(p_email), 1, now(), now(), now())
  on conflict (phone) do update
    set email = coalesce(nullif(excluded.email, ''), rs.email),
        registration_count = rs.registration_count + 1,
        last_registered_at = now(),
        last_seen_at = now()
  returning registration_count into new_count;

  return new_count;
end;
$$;

revoke all on function public.record_registration_attempt(text, text) from public, anon, authenticated;
grant execute on function public.record_registration_attempt(text, text) to service_role;

-- 8. Private Supabase Storage bucket for ID photos and selfies
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'identity-documents',
  'identity-documents',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
