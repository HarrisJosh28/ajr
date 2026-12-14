-- Ajr database (Supabase). Run once in the SQL editor.
create table if not exists public.payreports(
  id bigint generated always as identity primary key,
  emp text not null check (char_length(emp) between 1 and 80),
  emp_key text not null check (char_length(emp_key) <= 80),
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  status text not null check (status in ('unpaid','late','ontime')),
  days int not null check (days between 0 and 365),
  area text check (char_length(area) <= 40),
  sector text check (char_length(sector) <= 40)
); -- no names, contacts or report times are stored, to keep workers anonymous
alter table public.payreports enable row level security;
drop policy if exists "read reports" on public.payreports;
drop policy if exists "add reports" on public.payreports;
create policy "read reports" on public.payreports for select using (true);
create policy "add reports" on public.payreports for insert with check (true);

create table if not exists public.accounts(
  user_id uuid primary key references auth.users on delete cascade,
  kind text not null check (kind in ('emp','par')),
  name text not null check (char_length(name) between 1 and 80),
  licence text, role text, emp_key text
);
alter table public.accounts enable row level security;
drop policy if exists "own account" on public.accounts;
create policy "own account" on public.accounts for select using (auth.uid() = user_id);

create table if not exists public.invites(code text primary key);
alter table public.invites enable row level security; -- nobody can read invite codes from the site
insert into public.invites values ('AJR-PARTNER') on conflict do nothing;

create or replace function public.new_account() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb := new.raw_user_meta_data;
begin
  if m->>'kind' = 'par' and not exists (select 1 from invites where code = m->>'invite') then
    raise exception 'bad invite code';
  end if;
  if m->>'kind' in ('emp','par') then
    insert into accounts(user_id, kind, name, licence, role, emp_key)
    values (new.id, m->>'kind', left(coalesce(m->>'name','?'),80), m->>'licence', m->>'role', m->>'emp_key');
  end if;
  return new;
end $$;
drop trigger if exists on_new_user on auth.users;
create trigger on_new_user after insert on auth.users for each row execute function public.new_account();

create table if not exists public.replies(
  emp_key text not null, month text not null check (month ~ '^\d{4}-\d{2}$'),
  pay_date text, msg text check (char_length(msg) <= 200), done boolean default false,
  updated_at timestamptz default now(), primary key (emp_key, month)
);
alter table public.replies enable row level security;
drop policy if exists "read replies" on public.replies;
drop policy if exists "employer writes" on public.replies;
drop policy if exists "employer updates" on public.replies;
create policy "read replies" on public.replies for select using (true);
create policy "employer writes" on public.replies for insert to authenticated
  with check (exists (select 1 from accounts a where a.user_id = auth.uid() and a.kind = 'emp' and a.emp_key = replies.emp_key));
create policy "employer updates" on public.replies for update to authenticated
  using (exists (select 1 from accounts a where a.user_id = auth.uid() and a.kind = 'emp' and a.emp_key = replies.emp_key));

do $$ begin
  begin alter publication supabase_realtime add table public.payreports; exception when others then null; end;
  begin alter publication supabase_realtime add table public.replies; exception when others then null; end;
end $$;

-- table access for the website (row level security above still decides which rows)
grant usage on schema public to anon, authenticated;
grant select, insert on public.payreports to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;
grant select on public.accounts to authenticated;
grant select on public.replies to anon, authenticated;
grant insert, update on public.replies to authenticated;
