-- Ajr update 3: worker accounts and profiles, CVs, training certificates, employer verification.
alter table public.accounts drop constraint if exists accounts_kind_check;
alter table public.accounts add constraint accounts_kind_check check (kind in ('emp','par','wrk'));
alter table public.accounts add column if not exists team boolean default false;
insert into public.invites values ('AJR-TEAM') on conflict do nothing;

create or replace function public.new_account() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb := new.raw_user_meta_data;
begin
  if m->>'kind' = 'par' and not exists (select 1 from invites where code = m->>'invite') then
    raise exception 'bad invite code';
  end if;
  if m->>'kind' in ('emp','par','wrk') then
    insert into accounts(user_id, kind, name, licence, role, emp_key, team)
    values (new.id, m->>'kind', left(coalesce(m->>'name','?'),80), m->>'licence', m->>'role', m->>'emp_key',
            m->>'kind' = 'par' and m->>'invite' = 'AJR-TEAM');
  end if;
  return new;
end $$;

create table if not exists public.verifications(
  emp_key text primary key, company text,
  identity boolean default false, licence boolean default false, practices boolean default false,
  verified boolean default false, notes text check (char_length(notes) <= 300), updated_at timestamptz default now()
);
alter table public.verifications add column if not exists wages boolean default false;
alter table public.verifications add column if not exists complaints boolean default false;
alter table public.verifications enable row level security;

create or replace function public.is_team() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from accounts where user_id = auth.uid() and kind = 'par' and team) $$;
create or replace function public.is_verified_emp() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from accounts a join verifications v on v.emp_key = a.emp_key where a.user_id = auth.uid() and a.kind = 'emp' and v.verified) $$;

drop policy if exists "team reads accounts" on public.accounts;
create policy "team reads accounts" on public.accounts for select to authenticated using (public.is_team());

drop policy if exists "read verifications" on public.verifications;
drop policy if exists "team adds verifications" on public.verifications;
drop policy if exists "team edits verifications" on public.verifications;
create policy "read verifications" on public.verifications for select using (true);
create policy "team adds verifications" on public.verifications for insert to authenticated with check (public.is_team());
create policy "team edits verifications" on public.verifications for update to authenticated using (public.is_team());

-- only verified employers can post jobs
drop policy if exists "employer adds jobs" on public.jobs;
create policy "employer adds jobs" on public.jobs for insert to authenticated
  with check (public.is_verified_emp() and exists (select 1 from accounts a where a.user_id = auth.uid() and a.kind = 'emp' and a.emp_key = jobs.emp_key));

create table if not exists public.worker_profiles(
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  name text check (char_length(name) <= 60), phone text check (char_length(phone) <= 20),
  nationality text check (char_length(nationality) <= 40), langs text check (char_length(langs) <= 80),
  pref_lang text check (char_length(pref_lang) <= 10), skills text check (char_length(skills) <= 300),
  quals text check (char_length(quals) <= 300), experience text check (char_length(experience) <= 1200),
  pref_jobs text check (char_length(pref_jobs) <= 200), area text check (char_length(area) <= 40),
  cv_path text, visible boolean default true, updated_at timestamptz default now()
);
alter table public.worker_profiles enable row level security;
drop policy if exists "worker reads own" on public.worker_profiles;
drop policy if exists "worker writes own" on public.worker_profiles;
drop policy if exists "worker updates own" on public.worker_profiles;
create policy "worker reads own" on public.worker_profiles for select to authenticated
  using (auth.uid() = user_id or (visible and (public.is_verified_emp() or public.is_team())));
create policy "worker writes own" on public.worker_profiles for insert to authenticated with check (auth.uid() = user_id);
create policy "worker updates own" on public.worker_profiles for update to authenticated using (auth.uid() = user_id);

create table if not exists public.certificates(
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  course text not null check (char_length(course) <= 40), title text not null check (char_length(title) <= 80),
  score int, code text, issued_at timestamptz default now(), unique (user_id, course)
);
alter table public.certificates enable row level security;
drop policy if exists "read certificates" on public.certificates;
drop policy if exists "worker adds certificates" on public.certificates;
drop policy if exists "worker updates certificates" on public.certificates;
create policy "read certificates" on public.certificates for select to authenticated
  using (auth.uid() = user_id or public.is_verified_emp() or public.is_team());
create policy "worker adds certificates" on public.certificates for insert to authenticated with check (auth.uid() = user_id);
create policy "worker updates certificates" on public.certificates for update to authenticated using (auth.uid() = user_id);

alter table public.applications add column if not exists worker_id uuid;
drop policy if exists "worker applies" on public.applications;
create policy "worker applies" on public.applications for insert to anon, authenticated
  with check (status = 'new' and (worker_id is null or worker_id = auth.uid())
    and exists (select 1 from jobs j where j.id = job_id and j.open and j.emp_key = applications.emp_key));

grant select, insert, update on public.worker_profiles to authenticated;
grant select, insert, update on public.certificates to authenticated;
grant select on public.verifications to anon, authenticated;
grant insert, update on public.verifications to authenticated;
grant execute on function public.is_team(), public.is_verified_emp() to anon, authenticated;

-- private CV storage: a worker reads and writes only their own folder; verified employers and the Ajr team can read
insert into storage.buckets (id, name, public, file_size_limit) values ('cvs', 'cvs', false, 5242880) on conflict (id) do nothing;
drop policy if exists "worker uploads cv" on storage.objects;
drop policy if exists "worker updates cv" on storage.objects;
drop policy if exists "read cvs" on storage.objects;
create policy "worker uploads cv" on storage.objects for insert to authenticated
  with check (bucket_id = 'cvs' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "worker updates cv" on storage.objects for update to authenticated
  using (bucket_id = 'cvs' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "read cvs" on storage.objects for select to authenticated
  using (bucket_id = 'cvs' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_verified_emp() or public.is_team()));

do $$ begin
  begin alter publication supabase_realtime add table public.verifications; exception when others then null; end;
end $$;
