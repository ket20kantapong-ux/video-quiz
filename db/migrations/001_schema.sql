-- 001_schema: Video Quiz tables, RLS, owner check.
-- Rules: RLS on every table; anon has nothing; only the owner (allowlisted e-mail) reads;
-- only SECURITY DEFINER functions (later tasks) write students/sessions/progress/answers.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;

-- new objects get no rights for the API roles unless granted explicitly
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

-- ---------------------------------------------------------------- tables
create table public.owner (
  email text primary key check (email = lower(email))
);

create table public.students (
  student_id   text primary key check (student_id ~ '^[0-9]{5}$'),
  name         text not null default '',
  class_label  text not null default '',
  cid_hash     text not null,
  fails        int  not null default 0,
  locked_until timestamptz
);

create table public.lessons (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (length(title) between 1 and 200),
  youtube_id text not null check (youtube_id ~ '^[A-Za-z0-9_-]{6,20}$'),
  duration   int  not null check (duration > 0),
  created_at timestamptz not null default now()
);

create table public.questions (
  id          uuid primary key default gen_random_uuid(),
  lesson_id   uuid not null references public.lessons(id) on delete cascade,
  at_second   int  not null check (at_second >= 0),
  type        text not null check (type in ('mc', 'tf', 'short')),
  text        text not null check (length(text) between 1 and 1000),
  options     jsonb,
  accepted    jsonb,
  points      int  not null default 1 check (points > 0),
  explanation text
);

create table public.rounds (
  id         uuid primary key default gen_random_uuid(),
  lesson_id  uuid not null references public.lessons(id) on delete cascade,
  code       text not null unique,
  opens_at   timestamptz not null default now(),
  closes_at  timestamptz not null,
  closed     boolean not null default false,
  check (closes_at > opens_at)
);

create table public.sessions (
  token      uuid primary key default gen_random_uuid(),
  student_id text not null unique references public.students(student_id) on delete cascade,
  round_id   uuid not null references public.rounds(id) on delete cascade,
  until      timestamptz not null
);

create table public.progress (
  student_id     text not null references public.students(student_id) on delete cascade,
  round_id       uuid not null references public.rounds(id) on delete cascade,
  max_watched    numeric not null default 0 check (max_watched >= 0),
  watch_seconds  numeric not null default 0 check (watch_seconds >= 0),
  status         text not null default 'watching',
  completed_at   timestamptz,
  last_heartbeat timestamptz,
  primary key (student_id, round_id)
);

create table public.answers (
  student_id  text not null references public.students(student_id) on delete cascade,
  round_id    uuid not null references public.rounds(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  attempt     int  not null check (attempt in (1, 2)),
  answer      text not null,
  correct     boolean not null,
  points      numeric not null default 0 check (points >= 0),
  override    boolean not null default false,
  primary key (student_id, round_id, question_id, attempt)
);

-- foreign-key indexes
create index questions_lesson_id_idx on public.questions (lesson_id);
create index rounds_lesson_id_idx    on public.rounds (lesson_id);
create index sessions_round_id_idx   on public.sessions (round_id);
create index progress_round_id_idx   on public.progress (round_id);
create index answers_round_id_idx    on public.answers (round_id);
create index answers_question_id_idx on public.answers (question_id);

-- ---------------------------------------------------------------- RLS on
alter table public.owner     enable row level security;
alter table public.students  enable row level security;
alter table public.lessons   enable row level security;
alter table public.questions enable row level security;
alter table public.rounds    enable row level security;
alter table public.sessions  enable row level security;
alter table public.progress  enable row level security;
alter table public.answers   enable row level security;

-- ---------------------------------------------------------------- privileges
revoke all on public.owner, public.students, public.lessons, public.questions,
              public.rounds, public.sessions, public.progress, public.answers
  from public, anon, authenticated;

-- owner and sessions: no grants at all (definer functions only)
grant select, insert, update, delete on public.lessons, public.questions, public.rounds to authenticated;
-- students: column grant that leaves cid_hash out
grant select (student_id, name, class_label, fails, locked_until) on public.students to authenticated;
grant select on public.progress, public.answers to authenticated;

-- ---------------------------------------------------------------- owner test
-- Definer so policies can read public.owner without giving anyone a grant on it.
create function private.is_owner() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.owner o
    where o.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

revoke all on function private.is_owner() from public, anon, authenticated;
grant execute on function private.is_owner() to authenticated;

revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------- policies
create policy owner_all on public.lessons   for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy owner_all on public.questions for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy owner_all on public.rounds    for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));

create policy owner_read on public.students for select to authenticated
  using ((select private.is_owner()));
create policy owner_read on public.progress for select to authenticated
  using ((select private.is_owner()));
create policy owner_read on public.answers  for select to authenticated
  using ((select private.is_owner()));
-- owner, sessions: RLS on, no policy, no grant = unreachable except through definer functions
