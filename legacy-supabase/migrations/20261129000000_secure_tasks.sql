-- =============================================================================
-- Student Task Web App - database hardening for the Supabase migration.
--
-- Run this ONCE in Supabase Dashboard -> SQL Editor -> New query -> Run.
-- It is idempotent: running it again is safe.
--
-- What it does (mirrors the old Firestore Security Rules design):
--   * Keeps Row Level Security ENABLED on public.tasks.
--   * Browser (authenticated role) may only SELECT its own rows.
--   * Browser may NOT insert / update / delete directly. All writes go through
--     the Edge Functions, which validate input and ownership server-side.
--   * Database-level constraints as defence in depth (title length, not null).
--   * Hard cap on tasks per user, enforced atomically by a trigger.
--   * A per-user rate-limit table + function used only by the Edge Functions.
-- =============================================================================

-- ---------- 1. Column defaults and constraints ----------
alter table public.tasks alter column id         set default gen_random_uuid();
alter table public.tasks alter column user_id    set not null;
alter table public.tasks alter column title      set not null;
alter table public.tasks alter column completed  set default false;
alter table public.tasks alter column completed  set not null;
alter table public.tasks alter column created_at set default now();
alter table public.tasks alter column created_at set not null;
alter table public.tasks alter column updated_at set default now();
alter table public.tasks alter column updated_at set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_title_length') then
    alter table public.tasks
      add constraint tasks_title_length
      check (char_length(btrim(title)) between 1 and 100);
  end if;
end $$;

create index if not exists tasks_user_created_idx
  on public.tasks (user_id, created_at desc);

-- Keep updated_at correct even if a row is changed outside the Edge Functions.
create or replace function public.tasks_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists tasks_touch_updated_at on public.tasks;
create trigger tasks_touch_updated_at
  before update on public.tasks
  for each row execute function public.tasks_touch_updated_at();

-- ---------- 2. Row Level Security: read-only for the browser ----------
alter table public.tasks enable row level security;

-- Drop every existing policy on public.tasks (names vary between setups),
-- then recreate exactly one: users can read only their own tasks.
do $$
declare p record;
begin
  for p in select policyname from pg_policies
           where schemaname = 'public' and tablename = 'tasks'
  loop
    execute format('drop policy %I on public.tasks', p.policyname);
  end loop;
end $$;

create policy "tasks_select_own"
  on public.tasks
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Table privileges: browser roles can only read; the server role can write.
revoke all on public.tasks from anon;
revoke insert, update, delete, truncate on public.tasks from authenticated;
grant select on public.tasks to authenticated;
grant select, insert, update, delete on public.tasks to service_role;

-- ---------- 3. Task cap (max 100 tasks per user), race-free ----------
create or replace function public.tasks_enforce_cap()
returns trigger
language plpgsql
set search_path = ''
as $$
declare v_count integer;
begin
  -- Serialise inserts for the same user so parallel requests cannot exceed the cap.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  select count(*) into v_count from public.tasks where user_id = new.user_id;
  if v_count >= 100 then
    raise exception 'task_cap_reached' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists tasks_enforce_cap on public.tasks;
create trigger tasks_enforce_cap
  before insert on public.tasks
  for each row execute function public.tasks_enforce_cap();

-- ---------- 4. Rate limiting (used only by the Edge Functions) ----------
create table if not exists public.task_rate_limits (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  window_start timestamptz not null default now(),
  window_count integer     not null default 0
);

alter table public.task_rate_limits enable row level security;
-- No policies on purpose: the browser can never read or write this table.
revoke all on public.task_rate_limits from anon, authenticated;
grant select, insert, update, delete on public.task_rate_limits to service_role;

-- Atomically counts one write for the user in a fixed window.
-- Returns true when the request is allowed, false when over the limit.
create or replace function public.consume_task_rate_limit(
  p_user_id uuid,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare v_count integer;
begin
  insert into public.task_rate_limits as r (user_id, window_start, window_count)
  values (p_user_id, now(), 1)
  on conflict (user_id) do update set
    window_start = case
      when r.window_start <= now() - make_interval(secs => p_window_seconds) then now()
      else r.window_start end,
    window_count = case
      when r.window_start <= now() - make_interval(secs => p_window_seconds) then 1
      else r.window_count + 1 end
  returning window_count into v_count;
  return v_count <= p_limit;
end $$;

revoke execute on function public.consume_task_rate_limit(uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_task_rate_limit(uuid, integer, integer)
  to service_role;

-- ---------- 5. Realtime ----------
-- Make sure the table is in the realtime publication (no-op if already added).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tasks'
  ) then
    alter publication supabase_realtime add table public.tasks;
  end if;
end $$;
