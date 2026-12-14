-- Ajr update 2: "would recommend" answers, jobs and applications. Run once after schema.sql.
alter table public.payreports add column if not exists happy boolean;

create table if not exists public.jobs(
  id uuid primary key default gen_random_uuid(),
  emp_key text not null, company text not null check (char_length(company) <= 80),
  title text not null check (char_length(title) between 2 and 80),
  sector text check (char_length(sector) <= 40), area text check (char_length(area) <= 40),
  salary int not null default 0 check (salary between 0 and 100000),
  housing boolean default false, positions int default 1 check (positions between 1 and 500),
  details text check (char_length(details) <= 400), open boolean default true,
  created_at timestamptz default now()
);
alter table public.jobs enable row level security;
drop policy if exists "read jobs" on public.jobs;
drop policy if exists "employer adds jobs" on public.jobs;
drop policy if exists "employer edits jobs" on public.jobs;
create policy "read jobs" on public.jobs for select using (true);
create policy "employer adds jobs" on public.jobs for insert to authenticated
  with check (exists (select 1 from accounts a where a.user_id = auth.uid() and a.kind = 'emp' and a.emp_key = jobs.emp_key));
create policy "employer edits jobs" on public.jobs for update to authenticated
  using (exists (select 1 from accounts a where a.user_id = auth.uid() and a.kind = 'emp' and a.emp_key = jobs.emp_key));

create table if not exists public.applications(
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs on delete cascade,
  emp_key text not null,
  name text not null check (char_length(name) between 1 and 60),
  phone text not null check (char_length(phone) between 7 and 20),
  langs text check (char_length(langs) <= 60), experience text check (char_length(experience) <= 200),
  status text not null default 'new' check (status in ('new','interview','hired','rejected')),
  created_at timestamptz default now(), updated_at timestamptz
);
alter table public.applications enable row level security;
drop policy if exists "worker applies" on public.applications;
drop policy if exists "employer reads applicants" on public.applications;
drop policy if exists "employer updates applicants" on public.applications;
-- anyone may apply, only to an open job, and only as a new application for that job's company
create policy "worker applies" on public.applications for insert to anon, authenticated
  with check (status = 'new' and exists (select 1 from jobs j where j.id = job_id and j.open and j.emp_key = applications.emp_key));
-- only the company that posted the job sees applicants' contact details
create policy "employer reads applicants" on public.applications for select to authenticated
  using (exists (select 1 from accounts a where a.user_id = auth.uid() and a.kind = 'emp' and a.emp_key = applications.emp_key));
create policy "employer updates applicants" on public.applications for update to authenticated
  using (exists (select 1 from accounts a where a.user_id = auth.uid() and a.kind = 'emp' and a.emp_key = applications.emp_key));

grant select on public.jobs to anon, authenticated;
grant insert, update on public.jobs to authenticated;
grant insert on public.applications to anon, authenticated;
grant select, update on public.applications to authenticated;

do $$ begin
  begin alter publication supabase_realtime add table public.jobs; exception when others then null; end;
  begin alter publication supabase_realtime add table public.applications; exception when others then null; end;
end $$;
