-- video-quiz: full database setup (generated from db/migrations in order). Paste into Supabase SQL Editor of a NEW project, run once.

-- ================= 001_schema =================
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

-- ================= 001b_hardening =================
-- 001b_hardening: review fixes for 001_schema.
-- (1) new functions are not executable by PUBLIC/anon by default
-- (2) owner identity = confirmed auth.users row (not just a JWT e-mail claim)
-- (3) student results are never deleted by cascade

-- (1) no GLOBAL default acl existed, so PostgreSQL's built-in "EXECUTE to PUBLIC" still applied
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;

-- (2) the caller must be a signed-in user whose e-mail is allowlisted AND confirmed
create or replace function private.is_owner() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.owner o
    join auth.users u on lower(u.email) = o.email
    where u.id = (select auth.uid())
      and u.email_confirmed_at is not null
  );
$$;
revoke all on function private.is_owner() from public, anon, authenticated;
grant execute on function private.is_owner() to authenticated;

-- (3) results survive deletes: restrict instead of cascade (questions.lesson_id stays cascade)
alter table public.rounds   drop constraint rounds_lesson_id_fkey,
  add constraint rounds_lesson_id_fkey   foreign key (lesson_id)   references public.lessons(id)   on delete restrict;
alter table public.progress drop constraint progress_round_id_fkey,
  add constraint progress_round_id_fkey  foreign key (round_id)    references public.rounds(id)    on delete restrict;
alter table public.answers  drop constraint answers_round_id_fkey,
  add constraint answers_round_id_fkey   foreign key (round_id)    references public.rounds(id)    on delete restrict;
alter table public.answers  drop constraint answers_question_id_fkey,
  add constraint answers_question_id_fkey foreign key (question_id) references public.questions(id) on delete restrict;

-- ================= 002_student_rpcs =================
-- 002_student_rpcs: the four student RPCs (anon-callable, session-token keyed) + table shape checks.
-- Every function: SECURITY DEFINER, search_path '', schema-qualified names.
-- Raised errors: errcode P0001, message in invalid|locked|closed|replaced|expired|bad.
-- round_login RETURNS {"error": code} instead of raising (a raise would roll back the
-- wrong-attempt counter / lock in the same transaction); js/api.js maps both forms.

-- ---------------------------------------------------------------- table shape checks
alter table public.rounds add constraint rounds_code_upper check (code = upper(code));

-- Answer keys live in `accepted` only (never inside `options`, which is sent to the browser):
--   mc    : options = array of 2–4 strings, accepted = number = index of the correct option
--   tf    : options null, accepted = boolean
--   short : options null, accepted = array of >= 1 strings
alter table public.questions add constraint questions_shape check (coalesce(
  case type
    when 'mc' then
      jsonb_typeof(options) = 'array'
      and jsonb_array_length(options) between 2 and 4
      and not jsonb_path_exists(options, '$[*] ? (@.type() != "string")')
      and case when jsonb_typeof(accepted) = 'number' then
            (accepted::numeric) = trunc(accepted::numeric)
            and (accepted::numeric) >= 0
            and (accepted::numeric) < jsonb_array_length(options)
          else false end
    when 'tf' then
      options is null and jsonb_typeof(accepted) = 'boolean'
    when 'short' then
      options is null
      and jsonb_typeof(accepted) = 'array'
      and jsonb_array_length(accepted) >= 1
      and not jsonb_path_exists(accepted, '$[*] ? (@.type() != "string")')
  end, false));

alter table public.progress alter column status set default 'new';
alter table public.progress add constraint progress_status_check check (status in ('new', 'watching', 'done'));

-- ---------------------------------------------------------------- replaced tokens
-- Old session tokens are kept here after a new login, so the old device gets `replaced`
-- (not `expired`). Rows are purged a day after their own expiry.
create table private.replaced_tokens (
  token      uuid primary key,
  student_id text not null,
  until      timestamptz not null,
  at         timestamptz not null default now()
);
alter table private.replaced_tokens enable row level security;
revoke all on private.replaced_tokens from public, anon, authenticated;

-- ---------------------------------------------------------------- private helpers
-- Same rules as normalizeAnswer in js/lib/guard.js.
create function private.norm_answer(p text) returns text
language sql immutable security definer set search_path = ''
as $$
  select btrim(lower(regexp_replace(
           regexp_replace(translate(coalesce(p, ''), '๐๑๒๓๔๕๖๗๘๙', '0123456789'),
                          '[' || chr(8203) || '-' || chr(8205) || chr(65279) || ']', '', 'g'),
           '\s+', ' ', 'g')));
$$;

create function private.status_out(p text) returns text
language sql immutable security definer set search_path = ''
as $$
  select case p when 'done' then 'complete' when 'watching' then 'watching' else 'not_started' end;
$$;

create function private.reveal_of(p_q public.questions) returns text
language sql immutable security definer set search_path = ''
as $$
  select case p_q.type
    when 'mc' then p_q.options ->> ((p_q.accepted::numeric)::int)
    when 'tf' then case when p_q.accepted::boolean then 'ถูก' else 'ผิด' end
    else p_q.accepted ->> 0
  end;
$$;

create function private.bad() returns void
language plpgsql security definer set search_path = ''
as $$ begin raise exception using errcode = 'P0001', message = 'bad'; end $$;

-- Student + round of a live session, or raises replaced / expired.
-- A session ends at its stored `until` (closes_at + 3 h at login) and also once the round's
-- current closes_at + 3 h has passed (the owner may move closes_at earlier).
create function private.session_ctx(p_session uuid,
  out o_student text, out o_round uuid, out o_lesson uuid, out o_duration int)
language plpgsql security definer set search_path = ''
as $$
declare
  v_until  timestamptz;
  v_closes timestamptz;
begin
  if p_session is null then
    raise exception using errcode = 'P0001', message = 'expired';
  end if;
  select s.student_id, s.round_id, r.lesson_id, l.duration, s.until, r.closes_at
    into o_student, o_round, o_lesson, o_duration, v_until, v_closes
    from public.sessions s
    join public.rounds r on r.id = s.round_id
    join public.lessons l on l.id = r.lesson_id
   where s.token = p_session;
  if not found then
    if exists (select 1 from private.replaced_tokens t where t.token = p_session and t.until > now()) then
      raise exception using errcode = 'P0001', message = 'replaced';
    end if;
    raise exception using errcode = 'P0001', message = 'expired';
  end if;
  if now() >= v_until or now() >= v_closes + interval '3 hours' then
    raise exception using errcode = 'P0001', message = 'expired';
  end if;
end $$;

-- The progress row, created if missing, locked FOR UPDATE (serialises heartbeat / answer).
create function private.progress_lock(p_student text, p_round uuid) returns public.progress
language plpgsql security definer set search_path = ''
as $$
declare
  v public.progress;
begin
  insert into public.progress (student_id, round_id) values (p_student, p_round)
    on conflict (student_id, round_id) do nothing;
  select * into v from public.progress p
   where p.student_id = p_student and p.round_id = p_round
   for update;
  return v;
end $$;

-- Marks the progress 'done' when max_watched >= duration - 3 and every question of the lesson
-- has a correct answer or 2 attempts. Never goes back. Returns the stored status.
create function private.refresh_done(p_student text, p_round uuid, p_lesson uuid, p_duration int)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
begin
  update public.progress p
     set status = 'done', completed_at = coalesce(p.completed_at, now())
   where p.student_id = p_student and p.round_id = p_round
     and p.status <> 'done'
     and p.max_watched >= p_duration - 3
     and not exists (
       select 1 from public.questions q
        where q.lesson_id = p_lesson
          and not exists (
            select 1 from public.answers a
             where a.student_id = p_student and a.round_id = p_round and a.question_id = q.id
            having bool_or(a.correct) or count(*) >= 2));
  select p.status into v_status from public.progress p
   where p.student_id = p_student and p.round_id = p_round;
  return v_status;
end $$;

-- ---------------------------------------------------------------- round_login
create function public.round_login(p_code text, p_sid text, p_cid text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_code   text := upper(btrim(coalesce(p_code, '')));
  v_sid    text := btrim(translate(coalesce(p_sid, ''), '๐๑๒๓๔๕๖๗๘๙', '0123456789'));
  v_cid    text := regexp_replace(translate(left(coalesce(p_cid, ''), 100), '๐๑๒๓๔๕๖๗๘๙', '0123456789'),
                                  '[\s' || chr(8203) || '-' || chr(8205) || chr(65279) || '-]', '', 'g');
  v_round  public.rounds;
  v_rfound boolean;
  v_st     public.students;
  v_has    boolean := false;
  v_ok     boolean := false;
  v_token  uuid;
  v_until  timestamptz;
  v_title  text;
begin
  select * into v_round from public.rounds r where r.code = v_code;
  v_rfound := found;
  -- 'closed' says nothing about any student, so it is answered first (no attempt counted)
  if v_rfound and (v_round.closed or now() >= v_round.closes_at or now() < v_round.opens_at) then
    return jsonb_build_object('error', 'closed');
  end if;

  if v_sid ~ '^[0-9]{5}$' then
    select * into v_st from public.students s where s.student_id = v_sid for update;
    v_has := found;
  end if;

  if v_has and v_st.locked_until is not null and v_st.locked_until > now() then
    return jsonb_build_object('error', 'locked');
  end if;

  -- exactly one bcrypt run on every remaining path (unknown student / bad format included)
  if v_has and v_cid ~ '^[0-9]{13}$' and v_st.cid_hash like '$2%' then
    v_ok := extensions.crypt(v_cid, v_st.cid_hash) = v_st.cid_hash;
  else
    perform extensions.crypt(v_cid || '#', extensions.gen_salt('bf', 8));
    v_ok := false;
  end if;
  if not v_rfound then
    v_ok := false;
  end if;

  if not v_ok then
    if v_has then
      update public.students s
         set fails = case when s.fails + 1 >= 5 then 0 else s.fails + 1 end,
             locked_until = case when s.fails + 1 >= 5 then now() + interval '15 minutes' else s.locked_until end
       where s.student_id = v_sid;
    end if;
    return jsonb_build_object('error', 'invalid');
  end if;

  update public.students s set fails = 0, locked_until = null where s.student_id = v_sid;

  -- one session per student: the old token is remembered as replaced
  delete from private.replaced_tokens t where t.until < now() - interval '1 day';
  insert into private.replaced_tokens (token, student_id, until)
    select s.token, s.student_id, s.until from public.sessions s where s.student_id = v_sid
    on conflict (token) do nothing;
  delete from public.sessions s where s.student_id = v_sid;

  v_until := v_round.closes_at + interval '3 hours';
  insert into public.sessions (student_id, round_id, until)
    values (v_sid, v_round.id, v_until)
    returning token into v_token;
  insert into public.progress (student_id, round_id) values (v_sid, v_round.id)
    on conflict (student_id, round_id) do nothing;

  select l.title into v_title from public.lessons l where l.id = v_round.lesson_id;
  return jsonb_build_object('session', v_token, 'title', v_title, 'student', v_st.name, 'expires', v_until);
end $$;

-- ---------------------------------------------------------------- lesson_load
create function public.lesson_load(p_session uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c      record;
  v_l    public.lessons;
  v_prog public.progress;
begin
  select * into c from private.session_ctx(p_session);
  select * into v_l from public.lessons l where l.id = c.o_lesson;
  v_prog := private.progress_lock(c.o_student, c.o_round);
  -- the watch clock starts when the lesson is opened (time before this never counts)
  update public.progress p set last_heartbeat = now()
   where p.student_id = c.o_student and p.round_id = c.o_round;

  return jsonb_build_object(
    'lesson', jsonb_build_object('title', v_l.title, 'youtube_id', v_l.youtube_id, 'duration', v_l.duration),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id, 'at_second', q.at_second, 'type', q.type, 'text', q.text,
               'options', case when q.type = 'mc' then q.options end,
               'points', q.points) order by q.at_second, q.id)
        from public.questions q where q.lesson_id = c.o_lesson), '[]'::jsonb),
    'progress', jsonb_build_object('max_watched', v_prog.max_watched, 'status', private.status_out(v_prog.status)),
    'answered', coalesce((
      select jsonb_agg(jsonb_build_object(
               'question_id', q.id, 'correct', a.correct, 'attempt', a.attempt, 'points', a.points,
               'reveal', case when a.correct or a.attempt >= 2 then private.reveal_of(q) end)
               order by q.at_second, q.id)
        from public.questions q
        cross join lateral (
          select bool_or(x.correct) as correct, max(x.attempt) as attempt, max(x.points) as points
            from public.answers x
           where x.student_id = c.o_student and x.round_id = c.o_round and x.question_id = q.id) a
       where q.lesson_id = c.o_lesson and a.attempt is not null), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- heartbeat
-- Advance of max_watched per call: at most min(elapsed, 120) * 1.25 (+ 2 s grace only when
-- elapsed >= 5 s, so rapid repeated calls cannot add 2 s each). Only 'playing' / 'ended' advance.
-- Every call restarts the clock, so paused / ad time is never banked.
create function public.heartbeat(p_session uuid, p_pos numeric, p_state text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c        record;
  v_prog   public.progress;
  v_pos    numeric;
  v_el     numeric := 0;
  v_new    numeric;
  v_play   boolean;
  v_status text;
begin
  select * into c from private.session_ctx(p_session);
  if p_state is null or p_state not in ('playing', 'paused', 'ad', 'ended') then perform private.bad(); end if;
  if p_pos is null or p_pos = 'NaN'::numeric then perform private.bad(); end if;
  v_play := p_state in ('playing', 'ended');
  v_pos := greatest(0, least(p_pos, c.o_duration));

  v_prog := private.progress_lock(c.o_student, c.o_round);
  if v_prog.last_heartbeat is not null then
    v_el := least(120, greatest(0, extract(epoch from (now() - v_prog.last_heartbeat))));
  end if;
  v_new := v_prog.max_watched;
  if v_play then
    v_new := greatest(v_prog.max_watched,
                      least(v_pos, v_prog.max_watched + v_el * 1.25 + case when v_el >= 5 then 2 else 0 end));
  end if;

  update public.progress p
     set max_watched    = v_new,
         watch_seconds  = p.watch_seconds + case when v_play then v_el else 0 end,
         last_heartbeat = now(),
         status         = case when p.status = 'new' and v_play then 'watching' else p.status end
   where p.student_id = c.o_student and p.round_id = c.o_round;

  v_status := private.refresh_done(c.o_student, c.o_round, c.o_lesson, c.o_duration);
  return jsonb_build_object('max_watched', v_new, 'status', private.status_out(v_status));
end $$;

-- ---------------------------------------------------------------- answer_question
-- Wire format: mc = option index as text ('0'…), tf = 'true' / 'false', short = free text.
-- Refused (bad, no attempt used): unknown / other lesson question, not yet reached
-- (at_second > max_watched + 2), already finished (correct or 2 attempts), malformed answer.
create function public.answer_question(p_session uuid, p_question uuid, p_answer text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c         record;
  q         public.questions;
  v_prog    public.progress;
  v_n       int;
  v_done    boolean;
  v_a       text := btrim(coalesce(p_answer, ''));
  v_norm    text;
  v_correct boolean;
  v_attempt int;
  v_points  numeric;
  v_fin     boolean;
  v_status  text;
begin
  select * into c from private.session_ctx(p_session);
  select * into q from public.questions x where x.id = p_question and x.lesson_id = c.o_lesson;
  if not found then perform private.bad(); end if;
  if p_answer is null or length(p_answer) > 500 then perform private.bad(); end if;

  v_prog := private.progress_lock(c.o_student, c.o_round);
  if q.at_second > v_prog.max_watched + 2 then perform private.bad(); end if;

  select count(*), coalesce(bool_or(a.correct), false) into v_n, v_done
    from public.answers a
   where a.student_id = c.o_student and a.round_id = c.o_round and a.question_id = q.id;
  if v_done or v_n >= 2 then perform private.bad(); end if;

  if q.type = 'mc' then
    if v_a !~ '^[0-9]{1,2}$' then perform private.bad(); end if;
    if v_a::int >= jsonb_array_length(q.options) then perform private.bad(); end if;
    v_correct := v_a::int = (q.accepted::numeric)::int;
  elsif q.type = 'tf' then
    if v_a not in ('true', 'false') then perform private.bad(); end if;
    v_correct := v_a::boolean = q.accepted::boolean;
  else
    v_norm := private.norm_answer(p_answer);
    if v_norm = '' then perform private.bad(); end if;
    v_correct := exists (select 1 from jsonb_array_elements_text(q.accepted) e(v)
                          where private.norm_answer(e.v) = v_norm);
  end if;

  v_attempt := v_n + 1;
  v_points := case when not v_correct then 0
                   when v_attempt = 1 then q.points
                   else round(q.points / 2.0, 2) end;
  insert into public.answers (student_id, round_id, question_id, attempt, answer, correct, points)
    values (c.o_student, c.o_round, q.id, v_attempt, p_answer, v_correct, v_points);
  update public.progress p set status = 'watching'
   where p.student_id = c.o_student and p.round_id = c.o_round and p.status = 'new';
  v_status := private.refresh_done(c.o_student, c.o_round, c.o_lesson, c.o_duration);

  v_fin := v_correct or v_attempt >= 2;
  return jsonb_build_object(
    'correct', v_correct, 'attempt', v_attempt, 'points', v_points, 'finished', v_fin,
    'reveal', case when v_fin then private.reveal_of(q) end,
    'explanation', case when v_fin then q.explanation end,
    'status', private.status_out(v_status));
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function public.round_login(text, text, text)       from public, anon, authenticated;
revoke all on function public.lesson_load(uuid)                    from public, anon, authenticated;
revoke all on function public.heartbeat(uuid, numeric, text)       from public, anon, authenticated;
revoke all on function public.answer_question(uuid, uuid, text)    from public, anon, authenticated;
grant execute on function public.round_login(text, text, text)    to anon, authenticated;
grant execute on function public.lesson_load(uuid)                 to anon, authenticated;
grant execute on function public.heartbeat(uuid, numeric, text)    to anon, authenticated;
grant execute on function public.answer_question(uuid, uuid, text) to anon, authenticated;

revoke all on function private.norm_answer(text)                       from public, anon, authenticated;
revoke all on function private.status_out(text)                        from public, anon, authenticated;
revoke all on function private.reveal_of(public.questions)             from public, anon, authenticated;
revoke all on function private.bad()                                   from public, anon, authenticated;
revoke all on function private.session_ctx(uuid)                       from public, anon, authenticated;
revoke all on function private.progress_lock(text, uuid)               from public, anon, authenticated;
revoke all on function private.refresh_done(text, uuid, uuid, int)     from public, anon, authenticated;

-- ================= 002b_login_limits_carryover =================
-- 002b_login_limits_carryover: review fixes for 002_student_rpcs.
-- (A) per-round-code failure limit (spec §9): 100 failures / 15 min per code key, then
--     `invalid` without running bcrypt (the owner opens a fresh round if a real class hits it).
-- (B) unknown well-formed student ids get a phantom counter, so a made-up id locks on the
--     same attempt as a real one (no listing of real ids through `locked`).
-- (b) student counters move only when the round code is valid AND the round is open.
-- (a) a successful login to a new round of the SAME lesson carries over the student's most
--     recent earlier progress row and all its answers (spec: a new round keeps progress).
-- Heartbeat: the +2 s grace now needs >= 8 s since the last heartbeat (was 5 s).

-- ---------------------------------------------------------------- failure counters
-- key = 'code:<CODE>' (window: 15 min from the first failure)
--     | 'sid:<5 digits>' for unknown student ids (n >= 5 and since within 15 min = locked;
--       since = time of the last failure; rows kept 1 day so slow guessing still adds up,
--       like students.fails which has no time window).
create table private.login_fails (
  key   text primary key,
  n     int not null,
  since timestamptz not null
);
alter table private.login_fails enable row level security;
revoke all on private.login_fails from public, anon, authenticated;

-- one failure against a code key (15-minute window from the first failure)
create function private.code_fail(p_key text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  insert into private.login_fails as f (key, n, since) values (p_key, 1, now())
  on conflict (key) do update
    set n     = case when f.since < now() - interval '15 minutes' then 1 else f.n + 1 end,
        since = case when f.since < now() - interval '15 minutes' then now() else f.since end;
end $$;
revoke all on function private.code_fail(text) from public, anon, authenticated;

-- ---------------------------------------------------------------- round_login
create or replace function public.round_login(p_code text, p_sid text, p_cid text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_code   text := left(upper(btrim(coalesce(p_code, ''))), 32);
  v_sid    text := btrim(translate(coalesce(p_sid, ''), '๐๑๒๓๔๕๖๗๘๙', '0123456789'));
  v_cid    text := regexp_replace(translate(left(coalesce(p_cid, ''), 100), '๐๑๒๓๔๕๖๗๘๙', '0123456789'),
                                  '[\s' || chr(8203) || '-' || chr(8205) || chr(65279) || '-]', '', 'g');
  v_ckey   text;
  v_skey   text;
  v_round  public.rounds;
  v_st     public.students;
  v_has    boolean;
  v_ok     boolean := false;
  v_pn     int;
  v_psince timestamptz;
  v_prev   public.progress;
  v_token  uuid;
  v_until  timestamptz;
  v_title  text;
begin
  v_ckey := 'code:' || v_code;
  v_skey := 'sid:' || v_sid;

  -- opportunistic purge (no cron)
  delete from private.login_fails f
   where (f.key like 'code:%' and f.since < now() - interval '15 minutes')
      or (f.key like 'sid:%'  and f.since < now() - interval '1 day');

  -- per-code limit: refused before any lookup or bcrypt
  if exists (select 1 from private.login_fails f
              where f.key = v_ckey and f.n >= 100 and f.since >= now() - interval '15 minutes') then
    return jsonb_build_object('error', 'invalid');
  end if;

  select * into v_round from public.rounds r where r.code = v_code;
  if not found then
    perform private.code_fail(v_ckey);
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_round.closed or now() >= v_round.closes_at or now() < v_round.opens_at then
    perform private.code_fail(v_ckey);
    return jsonb_build_object('error', 'closed');
  end if;

  -- from here the code is valid and the round is open
  if v_sid !~ '^[0-9]{5}$' or v_cid !~ '^[0-9]{13}$' then
    perform private.code_fail(v_ckey);
    return jsonb_build_object('error', 'invalid');
  end if;

  select * into v_st from public.students s where s.student_id = v_sid for update;
  v_has := found;

  if v_has then
    if v_st.locked_until is not null and v_st.locked_until > now() then
      perform private.code_fail(v_ckey);
      return jsonb_build_object('error', 'locked');
    end if;
    if v_st.cid_hash like '$2%' then
      v_ok := extensions.crypt(v_cid, v_st.cid_hash) = v_st.cid_hash;
    else
      -- dummy compare at cost 8 = the cost student_import (Task 6) uses for real hashes
      perform extensions.crypt(v_cid || '#', extensions.gen_salt('bf', 8));
    end if;
  else
    -- phantom counter for an id that does not exist: same answers as a real student
    select f.n, f.since into v_pn, v_psince from private.login_fails f where f.key = v_skey for update;
    if found and v_pn >= 5 and v_psince > now() - interval '15 minutes' then
      perform private.code_fail(v_ckey);
      return jsonb_build_object('error', 'locked');
    end if;
    -- dummy compare at cost 8 = the cost student_import (Task 6) uses for real hashes
    perform extensions.crypt(v_cid || '#', extensions.gen_salt('bf', 8));
  end if;

  if not v_ok then
    perform private.code_fail(v_ckey);
    if v_has then
      update public.students s
         set fails = case when s.fails + 1 >= 5 then 0 else s.fails + 1 end,
             locked_until = case when s.fails + 1 >= 5 then now() + interval '15 minutes' else s.locked_until end
       where s.student_id = v_sid;
    else
      -- a lock that ran out counts as 0, like students.fails reset at lock time
      insert into private.login_fails as f (key, n, since) values (v_skey, 1, now())
      on conflict (key) do update
        set n = case when f.n >= 5 then 1 else f.n + 1 end,
            since = now();
    end if;
    return jsonb_build_object('error', 'invalid');
  end if;

  update public.students s set fails = 0, locked_until = null where s.student_id = v_sid;

  -- one session per student: the old token is remembered as replaced
  delete from private.replaced_tokens t where t.until < now() - interval '1 day';
  insert into private.replaced_tokens (token, student_id, until)
    select s.token, s.student_id, s.until from public.sessions s where s.student_id = v_sid
    on conflict (token) do nothing;
  delete from public.sessions s where s.student_id = v_sid;

  v_until := v_round.closes_at + interval '3 hours';
  insert into public.sessions (student_id, round_id, until)
    values (v_sid, v_round.id, v_until)
    returning token into v_token;

  -- progress for this round; first time here: carry over the most recent earlier round
  -- of the same lesson (progress + all answers), never from another lesson or student
  if not exists (select 1 from public.progress p where p.student_id = v_sid and p.round_id = v_round.id) then
    select p.* into v_prev
      from public.progress p
      join public.rounds r on r.id = p.round_id
     where p.student_id = v_sid
       and r.lesson_id = v_round.lesson_id
       and p.round_id <> v_round.id
     order by r.opens_at desc, r.closes_at desc, r.id
     limit 1;
    if found then
      insert into public.progress (student_id, round_id, max_watched, watch_seconds, status, completed_at, last_heartbeat)
        values (v_sid, v_round.id, v_prev.max_watched, v_prev.watch_seconds, v_prev.status, v_prev.completed_at, null)
        on conflict (student_id, round_id) do nothing;
      insert into public.answers (student_id, round_id, question_id, attempt, answer, correct, points, override)
        select a.student_id, v_round.id, a.question_id, a.attempt, a.answer, a.correct, a.points, a.override
          from public.answers a
         where a.student_id = v_sid and a.round_id = v_prev.round_id
        on conflict do nothing;
    else
      insert into public.progress (student_id, round_id) values (v_sid, v_round.id)
        on conflict (student_id, round_id) do nothing;
    end if;
  end if;

  select l.title into v_title from public.lessons l where l.id = v_round.lesson_id;
  return jsonb_build_object('session', v_token, 'title', v_title, 'student', v_st.name, 'expires', v_until);
end $$;

-- ---------------------------------------------------------------- heartbeat (grace gate 8 s)
create or replace function public.heartbeat(p_session uuid, p_pos numeric, p_state text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c        record;
  v_prog   public.progress;
  v_pos    numeric;
  v_el     numeric := 0;
  v_new    numeric;
  v_play   boolean;
  v_status text;
begin
  select * into c from private.session_ctx(p_session);
  if p_state is null or p_state not in ('playing', 'paused', 'ad', 'ended') then perform private.bad(); end if;
  if p_pos is null or p_pos = 'NaN'::numeric then perform private.bad(); end if;
  v_play := p_state in ('playing', 'ended');
  v_pos := greatest(0, least(p_pos, c.o_duration));

  v_prog := private.progress_lock(c.o_student, c.o_round);
  if v_prog.last_heartbeat is not null then
    v_el := least(120, greatest(0, extract(epoch from (now() - v_prog.last_heartbeat))));
  end if;
  v_new := v_prog.max_watched;
  if v_play then
    -- +2 s grace only after >= 8 s (client beats every 10 s); fastest legal rate stays near 1.5x
    v_new := greatest(v_prog.max_watched,
                      least(v_pos, v_prog.max_watched + v_el * 1.25 + case when v_el >= 8 then 2 else 0 end));
  end if;

  update public.progress p
     set max_watched    = v_new,
         watch_seconds  = p.watch_seconds + case when v_play then v_el else 0 end,
         last_heartbeat = now(),
         status         = case when p.status = 'new' and v_play then 'watching' else p.status end
   where p.student_id = c.o_student and p.round_id = c.o_round;

  v_status := private.refresh_done(c.o_student, c.o_round, c.o_lesson, c.o_duration);
  return jsonb_build_object('max_watched', v_new, 'status', private.status_out(v_status));
end $$;

-- create or replace keeps the grants; restated for clarity
revoke all on function public.round_login(text, text, text)    from public, anon, authenticated;
revoke all on function public.heartbeat(uuid, numeric, text)    from public, anon, authenticated;
grant execute on function public.round_login(text, text, text) to anon, authenticated;
grant execute on function public.heartbeat(uuid, numeric, text) to anon, authenticated;

-- ================= 002c_login_serialise =================
-- 002c_login_serialise: second review fix for round_login.
-- (B) every well-formed student id takes the same transaction advisory lock (namespace 742001,
--     key hashtext(sid)) BEFORE the students / phantom-row lookup, so parallel bursts on a
--     made-up id are serialised exactly like those on a real id (whose row is locked FOR UPDATE).
--     The code-limit refusal and every refusal before the credential path stay lock-free.
-- Minor: a code that is not ^[A-Z0-9]{6}$ after normalisation is refused with invalid and writes
--     no login_fails row; index on login_fails(since) so the per-call purge is an index range scan.

create index login_fails_since on private.login_fails (since);

create or replace function public.round_login(p_code text, p_sid text, p_cid text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_code   text := left(upper(btrim(coalesce(p_code, ''))), 32);
  v_sid    text := btrim(translate(coalesce(p_sid, ''), '๐๑๒๓๔๕๖๗๘๙', '0123456789'));
  v_cid    text := regexp_replace(translate(left(coalesce(p_cid, ''), 100), '๐๑๒๓๔๕๖๗๘๙', '0123456789'),
                                  '[\s' || chr(8203) || '-' || chr(8205) || chr(65279) || '-]', '', 'g');
  v_ckey   text;
  v_skey   text;
  v_round  public.rounds;
  v_st     public.students;
  v_has    boolean;
  v_ok     boolean := false;
  v_pn     int;
  v_psince timestamptz;
  v_prev   public.progress;
  v_token  uuid;
  v_until  timestamptz;
  v_title  text;
begin
  -- a code that is not 6 letters / digits can never match a round: refuse without
  -- touching any table (attacker text never creates login_fails rows)
  if v_code !~ '^[A-Z0-9]{6}$' then
    return jsonb_build_object('error', 'invalid');
  end if;

  v_ckey := 'code:' || v_code;
  v_skey := 'sid:' || v_sid;

  -- opportunistic purge (no cron)
  delete from private.login_fails f
   where (f.key like 'code:%' and f.since < now() - interval '15 minutes')
      or (f.key like 'sid:%'  and f.since < now() - interval '1 day');

  -- per-code limit: refused before any lookup or bcrypt
  if exists (select 1 from private.login_fails f
              where f.key = v_ckey and f.n >= 100 and f.since >= now() - interval '15 minutes') then
    return jsonb_build_object('error', 'invalid');
  end if;

  select * into v_round from public.rounds r where r.code = v_code;
  if not found then
    perform private.code_fail(v_ckey);
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_round.closed or now() >= v_round.closes_at or now() < v_round.opens_at then
    perform private.code_fail(v_ckey);
    return jsonb_build_object('error', 'closed');
  end if;

  -- from here the code is valid and the round is open
  if v_sid !~ '^[0-9]{5}$' or v_cid !~ '^[0-9]{13}$' then
    perform private.code_fail(v_ckey);
    return jsonb_build_object('error', 'invalid');
  end if;

  -- serialise every attempt on this student id, real or made-up, at the same point and
  -- before the existence lookup: parallel bursts run one after another on both paths, so
  -- the answers (5 x invalid, then locked) and the timing cannot tell real ids apart
  perform pg_advisory_xact_lock(742001, hashtext(v_sid));

  select * into v_st from public.students s where s.student_id = v_sid for update;
  v_has := found;

  if v_has then
    if v_st.locked_until is not null and v_st.locked_until > now() then
      perform private.code_fail(v_ckey);
      return jsonb_build_object('error', 'locked');
    end if;
    if v_st.cid_hash like '$2%' then
      v_ok := extensions.crypt(v_cid, v_st.cid_hash) = v_st.cid_hash;
    else
      -- dummy compare at cost 8 = the cost student_import (Task 6) uses for real hashes
      perform extensions.crypt(v_cid || '#', extensions.gen_salt('bf', 8));
    end if;
  else
    -- phantom counter for an id that does not exist: same answers as a real student
    select f.n, f.since into v_pn, v_psince from private.login_fails f where f.key = v_skey for update;
    if found and v_pn >= 5 and v_psince > now() - interval '15 minutes' then
      perform private.code_fail(v_ckey);
      return jsonb_build_object('error', 'locked');
    end if;
    -- dummy compare at cost 8 = the cost student_import (Task 6) uses for real hashes
    perform extensions.crypt(v_cid || '#', extensions.gen_salt('bf', 8));
  end if;

  if not v_ok then
    perform private.code_fail(v_ckey);
    if v_has then
      update public.students s
         set fails = case when s.fails + 1 >= 5 then 0 else s.fails + 1 end,
             locked_until = case when s.fails + 1 >= 5 then now() + interval '15 minutes' else s.locked_until end
       where s.student_id = v_sid;
    else
      -- a lock that ran out counts as 0, like students.fails reset at lock time
      insert into private.login_fails as f (key, n, since) values (v_skey, 1, now())
      on conflict (key) do update
        set n = case when f.n >= 5 then 1 else f.n + 1 end,
            since = now();
    end if;
    return jsonb_build_object('error', 'invalid');
  end if;

  update public.students s set fails = 0, locked_until = null where s.student_id = v_sid;

  -- one session per student: the old token is remembered as replaced
  delete from private.replaced_tokens t where t.until < now() - interval '1 day';
  insert into private.replaced_tokens (token, student_id, until)
    select s.token, s.student_id, s.until from public.sessions s where s.student_id = v_sid
    on conflict (token) do nothing;
  delete from public.sessions s where s.student_id = v_sid;

  v_until := v_round.closes_at + interval '3 hours';
  insert into public.sessions (student_id, round_id, until)
    values (v_sid, v_round.id, v_until)
    returning token into v_token;

  -- progress for this round; first time here: carry over the most recent earlier round
  -- of the same lesson (progress + all answers), never from another lesson or student
  if not exists (select 1 from public.progress p where p.student_id = v_sid and p.round_id = v_round.id) then
    select p.* into v_prev
      from public.progress p
      join public.rounds r on r.id = p.round_id
     where p.student_id = v_sid
       and r.lesson_id = v_round.lesson_id
       and p.round_id <> v_round.id
     order by r.opens_at desc, r.closes_at desc, r.id
     limit 1;
    if found then
      insert into public.progress (student_id, round_id, max_watched, watch_seconds, status, completed_at, last_heartbeat)
        values (v_sid, v_round.id, v_prev.max_watched, v_prev.watch_seconds, v_prev.status, v_prev.completed_at, null)
        on conflict (student_id, round_id) do nothing;
      insert into public.answers (student_id, round_id, question_id, attempt, answer, correct, points, override)
        select a.student_id, v_round.id, a.question_id, a.attempt, a.answer, a.correct, a.points, a.override
          from public.answers a
         where a.student_id = v_sid and a.round_id = v_prev.round_id
        on conflict do nothing;
    else
      insert into public.progress (student_id, round_id) values (v_sid, v_round.id)
        on conflict (student_id, round_id) do nothing;
    end if;
  end if;

  select l.title into v_title from public.lessons l where l.id = v_round.lesson_id;
  return jsonb_build_object('session', v_token, 'title', v_title, 'student', v_st.name, 'expires', v_until);
end $$;

-- create or replace keeps the grants; restated for clarity
revoke all on function public.round_login(text, text, text) from public, anon, authenticated;
grant execute on function public.round_login(text, text, text) to anon, authenticated;

-- ================= 003_owner_rpcs =================
-- 003_owner_rpcs: the six owner RPCs + question-time guard.
-- Every function: SECURITY DEFINER, search_path '', first statement = owner check (42501 'forbidden'),
-- EXECUTE granted to `authenticated` only (never anon / public).
-- Errors: forbidden = 42501; every other refusal = P0001 'bad' (private.bad()).
-- Nothing here ever returns, logs or stores a plaintext national id or anything derived from it
-- except the bcrypt hash (cost EXACTLY 8: round_login's dummy compare uses cost 8, so a real
-- compare and a made-up one cost the same time — change both together or not at all).

-- ---------------------------------------------------------------- question time guard
-- A question later than the end of the video can never be answered (answer_question needs
-- at_second <= max_watched + 2 and max_watched <= duration).
create function private.question_time_ok() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_dur int;
begin
  select l.duration into v_dur from public.lessons l where l.id = new.lesson_id;
  if v_dur is not null and new.at_second > v_dur + 2 then
    raise exception using errcode = '23514', message = 'question_after_end';
  end if;
  return new;
end $$;

create function private.lesson_duration_ok() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.questions q
              where q.lesson_id = new.id and q.at_second > new.duration + 2) then
    raise exception using errcode = '23514', message = 'question_after_end';
  end if;
  return new;
end $$;

create trigger questions_time_ok before insert or update of at_second, lesson_id on public.questions
  for each row execute function private.question_time_ok();
create trigger lessons_duration_ok before update of duration on public.lessons
  for each row execute function private.lesson_duration_ok();

-- ---------------------------------------------------------------- student_import
-- rows = [{sid, name, class, cid}]. ALL-OR-NOTHING: any bad row -> {"bad":[{row, reason}]} and nothing
-- is written. reasons: sid | name | class | cid | duplicate (one per row, first failing check;
-- never row contents). A file holds up to 2000 rows, but bcrypt cost 8 is ~15 ms per row and an API
-- call has an 8 s statement timeout, so:
--   p_dry = true  -> validate the whole file (<= 2000 rows), hash nothing, write nothing:
--                    {"valid": n} or {"bad": [...]}
--   p_dry = false -> validate + hash + upsert, at most 300 rows per call: {"imported": n}
-- The client validates the whole file with a dry run, then sends chunks of <= 300.
create function public.student_import(p_rows jsonb, p_dry boolean default false) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_digits constant text := '๐๑๒๓๔๕๖๗๘๙';
  v_n      int;
  v_i      int;
  v_el     jsonb;
  v_sid    text;
  v_name   text;
  v_cls    text;
  v_cid    text;
  v_reason text;
  v_bad    jsonb := '[]'::jsonb;
  v_ok     jsonb := '[]'::jsonb;
  v_seen   text[] := '{}';
begin
  if not (select private.is_owner()) then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then perform private.bad(); end if;
  v_n := jsonb_array_length(p_rows);
  if v_n < 1 or v_n > 2000 then perform private.bad(); end if;
  if not coalesce(p_dry, false) and v_n > 300 then perform private.bad(); end if;

  for v_i in 0 .. v_n - 1 loop
    v_el := p_rows -> v_i;
    v_reason := null;
    if jsonb_typeof(v_el) <> 'object' then
      v_reason := 'sid';
    else
      v_sid  := btrim(translate(left(coalesce(v_el ->> 'sid', ''), 50), v_digits, '0123456789'));
      v_name := btrim(coalesce(v_el ->> 'name', ''));
      v_cls  := btrim(coalesce(v_el ->> 'class', ''));
      -- same normalisation as round_login
      v_cid  := regexp_replace(translate(left(coalesce(v_el ->> 'cid', ''), 100), v_digits, '0123456789'),
                               '[\s' || chr(8203) || '-' || chr(8205) || chr(65279) || '-]', '', 'g');
      if v_sid !~ '^[0-9]{5}$' then
        v_reason := 'sid';
      elsif v_name = '' or length(v_name) > 120 then
        v_reason := 'name';
      elsif length(v_cls) > 40 then
        v_reason := 'class';
      elsif v_cid !~ '^[0-9]{13}$' then
        v_reason := 'cid';
      elsif v_sid = any (v_seen) then
        v_reason := 'duplicate';
      end if;
      -- a valid sid is remembered even when another column of that row is bad
      if v_sid ~ '^[0-9]{5}$' and not (v_sid = any (v_seen)) then
        v_seen := v_seen || v_sid;
      end if;
    end if;

    if v_reason is not null then
      v_bad := v_bad || jsonb_build_array(jsonb_build_object('row', v_i + 1, 'reason', v_reason));
    else
      v_ok := v_ok || jsonb_build_array(jsonb_build_object('sid', v_sid, 'name', v_name, 'cls', v_cls, 'cid', v_cid));
    end if;
  end loop;

  if jsonb_array_length(v_bad) > 0 then
    return jsonb_build_object('bad', v_bad);
  end if;
  if coalesce(p_dry, false) then
    return jsonb_build_object('valid', v_n);
  end if;

  insert into public.students (student_id, name, class_label, cid_hash)
    select x.sid, x.name, x.cls, extensions.crypt(x.cid, extensions.gen_salt('bf', 8))
      from jsonb_to_recordset(v_ok) as x(sid text, name text, cls text, cid text)
  on conflict (student_id) do update
    set name = excluded.name,
        class_label = excluded.class_label,
        cid_hash = excluded.cid_hash,
        fails = 0,
        locked_until = null;

  -- a made-up-id lock on one of these ids no longer means anything
  delete from private.login_fails f
   where f.key in (select 'sid:' || x.sid
                     from jsonb_to_recordset(v_ok) as x(sid text, name text, cls text, cid text));

  return jsonb_build_object('imported', v_n);
end $$;

-- ---------------------------------------------------------------- student_unlock
-- Clears the 5-wrong lock (real student row and the made-up-id counter) and ends the student's
-- session so the next use needs a fresh login.
create function public.student_unlock(p_sid text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_sid text := btrim(translate(left(coalesce(p_sid, ''), 50), '๐๑๒๓๔๕๖๗๘๙', '0123456789'));
begin
  if not (select private.is_owner()) then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  if v_sid !~ '^[0-9]{5}$' then perform private.bad(); end if;
  -- same lock round_login takes, so an unlock cannot interleave with an attempt on this id
  perform pg_advisory_xact_lock(742001, hashtext(v_sid));
  update public.students s set fails = 0, locked_until = null where s.student_id = v_sid;
  delete from private.login_fails f where f.key = 'sid:' || v_sid;
  delete from public.sessions x where x.student_id = v_sid;
end $$;

-- ---------------------------------------------------------------- round_open
-- Code = 6 chars of the 31-char alphabet, drawn from gen_random_bytes with rejection sampling
-- (bytes >= 248 are skipped, so every char is equally likely: 248 = 8 * 31).
create function public.round_open(p_lesson uuid, p_minutes int) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_alpha  constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code   text;
  v_bytes  bytea;
  v_b      int;
  v_try    int := 0;
  v_i      int;
  v_id     uuid;
  v_closes timestamptz;
begin
  if not (select private.is_owner()) then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  if p_lesson is null or p_minutes is null or p_minutes < 5 or p_minutes > 10080 then
    perform private.bad();
  end if;
  if not exists (select 1 from public.lessons l where l.id = p_lesson) then
    perform private.bad();
  end if;

  while v_try < 20 loop
    v_try := v_try + 1;
    v_code := '';
    while length(v_code) < 6 loop
      v_bytes := extensions.gen_random_bytes(16);
      for v_i in 0 .. 15 loop
        v_b := get_byte(v_bytes, v_i);
        if v_b < 248 and length(v_code) < 6 then
          v_code := v_code || substr(v_alpha, (v_b % 31) + 1, 1);
        end if;
      end loop;
    end loop;
    begin
      insert into public.rounds (lesson_id, code, closes_at)
        values (p_lesson, v_code, now() + make_interval(mins => p_minutes))
        returning id, closes_at into v_id, v_closes;
      return jsonb_build_object('id', v_id, 'code', v_code, 'closes_at', v_closes);
    exception when unique_violation then
      null; -- collision: draw again
    end;
  end loop;
  perform private.bad();
  return null;
end $$;

-- ---------------------------------------------------------------- round_close
-- Stops new logins. closes_at is pulled back to now (never later), because the 3 h grace of
-- existing sessions is counted from closes_at (session_ctx); sessions rows are NOT touched.
create function public.round_close(p_round uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not (select private.is_owner()) then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  update public.rounds r
     set closed = true,
         closes_at = greatest(least(r.closes_at, now()), r.opens_at + interval '1 second')
   where r.id = p_round;
  if not found then perform private.bad(); end if;
end $$;

-- ---------------------------------------------------------------- round_results
-- Every student of the roster (optionally one class); no progress row = status 'new', 0 / 0.
-- score_percent = best points per question / max points of the lesson (null when it has no questions).
-- wrong_percent = students whose FIRST attempt was wrong / students who answered the question.
create function public.round_results(p_round uuid, p_class text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_lesson uuid;
  v_dur    int;
  v_max    numeric;
  v_class  text := nullif(btrim(coalesce(p_class, '')), '');
begin
  if not (select private.is_owner()) then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  select r.lesson_id, l.duration into v_lesson, v_dur
    from public.rounds r join public.lessons l on l.id = r.lesson_id
   where r.id = p_round;
  if not found then perform private.bad(); end if;
  select coalesce(sum(q.points), 0) into v_max from public.questions q where q.lesson_id = v_lesson;

  return jsonb_build_object(
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
               'sid', s.student_id,
               'name', s.name,
               'class', s.class_label,
               'percent_watched', least(100, coalesce(round(100 * p.max_watched / v_dur), 0)),
               'score_percent', case when v_max > 0 then round(100 * coalesce(e.earned, 0) / v_max) end,
               'status', coalesce(p.status, 'new'),
               'completed_at', p.completed_at)
             order by s.class_label, s.student_id)
        from public.students s
        left join public.progress p on p.student_id = s.student_id and p.round_id = p_round
        left join lateral (
          select sum(b.best) as earned
            from (select max(a.points) as best
                    from public.answers a
                    join public.questions q on q.id = a.question_id and q.lesson_id = v_lesson
                   where a.student_id = s.student_id and a.round_id = p_round
                   group by a.question_id) b) e on true
       where v_class is null or s.class_label = v_class), '[]'::jsonb),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id,
               'text', q.text,
               'at_second', q.at_second,
               'wrong_percent', coalesce(w.pct, 0))
             order by q.at_second, q.id)
        from public.questions q
        left join lateral (
          select round(100.0 * count(*) filter (where not a.correct) / nullif(count(*), 0)) as pct
            from public.answers a
            join public.students s on s.student_id = a.student_id
           where a.round_id = p_round and a.question_id = q.id and a.attempt = 1
             and (v_class is null or s.class_label = v_class)) w on true
       where q.lesson_id = v_lesson), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- answer_override
-- Short questions only. The student's latest attempt row gets the owner's verdict; points = the
-- question's full points when correct, 0 when not. Then the same completion refresh as the
-- student RPCs. (A student already 'done' stays done: status never goes back.)
create function public.answer_override(p_round uuid, p_student text, p_question uuid, p_correct boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_sid     text := btrim(translate(left(coalesce(p_student, ''), 50), '๐๑๒๓๔๕๖๗๘๙', '0123456789'));
  v_lesson  uuid;
  v_dur     int;
  q         public.questions;
  v_attempt int;
begin
  if not (select private.is_owner()) then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  if p_round is null or p_question is null or p_correct is null or v_sid !~ '^[0-9]{5}$' then
    perform private.bad();
  end if;
  select r.lesson_id, l.duration into v_lesson, v_dur
    from public.rounds r join public.lessons l on l.id = r.lesson_id
   where r.id = p_round;
  if not found then perform private.bad(); end if;
  select * into q from public.questions x where x.id = p_question and x.lesson_id = v_lesson;
  if not found or q.type <> 'short' then perform private.bad(); end if;

  -- serialise with the student's own heartbeat / answer calls (they lock this row first too)
  perform 1 from public.progress p where p.student_id = v_sid and p.round_id = p_round for update;

  select a.attempt into v_attempt from public.answers a
   where a.student_id = v_sid and a.round_id = p_round and a.question_id = q.id
   order by a.attempt desc limit 1
   for update;
  if not found then perform private.bad(); end if;

  update public.answers a
     set correct = p_correct,
         override = true,
         points = case when p_correct then q.points else 0 end
   where a.student_id = v_sid and a.round_id = p_round and a.question_id = q.id and a.attempt = v_attempt;

  perform private.refresh_done(v_sid, p_round, v_lesson, v_dur);
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function public.student_import(jsonb, boolean)              from public, anon, authenticated;
revoke all on function public.student_unlock(text)                        from public, anon, authenticated;
revoke all on function public.round_open(uuid, int)                       from public, anon, authenticated;
revoke all on function public.round_close(uuid)                           from public, anon, authenticated;
revoke all on function public.round_results(uuid, text)                   from public, anon, authenticated;
revoke all on function public.answer_override(uuid, text, uuid, boolean)  from public, anon, authenticated;
grant execute on function public.student_import(jsonb, boolean)              to authenticated;
grant execute on function public.student_unlock(text)                        to authenticated;
grant execute on function public.round_open(uuid, int)                       to authenticated;
grant execute on function public.round_close(uuid)                           to authenticated;
grant execute on function public.round_results(uuid, text)                   to authenticated;
grant execute on function public.answer_override(uuid, text, uuid, boolean)  to authenticated;

revoke all on function private.question_time_ok()   from public, anon, authenticated;
revoke all on function private.lesson_duration_ok() from public, anon, authenticated;

-- ================= 004_final_review =================
-- 004_final_review: round_login after the whole-branch review.
-- (I-2) Spec §5 / §6: students already in a round may continue for 3 hours after it closes. The session
--     token lives only in the tab, so a student who left (or whose tab was closed) must be able to sign in
--     again. Now: a closed round, still inside closes_at + 3 h, runs the normal credential path; right
--     credentials + an existing progress row for THIS round -> a new session (until closes_at + 3 h);
--     right credentials without progress -> closed; wrong credentials -> invalid and counted exactly like an
--     open round (student fails / lock, phantom counter, code counter), with the same dummy bcrypt. Before
--     opens_at or after the grace: closed for everyone, before any credential check, not counted.
-- (I-3) A refusal that is "locked" (real or made-up id) or "closed" no longer counts toward the 100-failure
--     limit of the round code: one locked student tapping again cannot lock the class out.
-- Everything else is the 002c function unchanged. Rollback: re-apply db/migrations/002c_login_serialise.sql
-- (its round_login part).

create or replace function public.round_login(p_code text, p_sid text, p_cid text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_code   text := left(upper(btrim(coalesce(p_code, ''))), 32);
  v_sid    text := btrim(translate(coalesce(p_sid, ''), '๐๑๒๓๔๕๖๗๘๙', '0123456789'));
  v_cid    text := regexp_replace(translate(left(coalesce(p_cid, ''), 100), '๐๑๒๓๔๕๖๗๘๙', '0123456789'),
                                  '[\s' || chr(8203) || '-' || chr(8205) || chr(65279) || '-]', '', 'g');
  v_ckey   text;
  v_skey   text;
  v_round  public.rounds;
  v_st     public.students;
  v_has    boolean;
  v_ok     boolean := false;
  v_pn     int;
  v_psince timestamptz;
  v_prev   public.progress;
  v_token  uuid;
  v_until  timestamptz;
  v_title  text;
  v_grace  boolean := false;
begin
  -- a code that is not 6 letters / digits can never match a round: refuse without
  -- touching any table (attacker text never creates login_fails rows)
  if v_code !~ '^[A-Z0-9]{6}$' then
    return jsonb_build_object('error', 'invalid');
  end if;

  v_ckey := 'code:' || v_code;
  v_skey := 'sid:' || v_sid;

  -- opportunistic purge (no cron)
  delete from private.login_fails f
   where (f.key like 'code:%' and f.since < now() - interval '15 minutes')
      or (f.key like 'sid:%'  and f.since < now() - interval '1 day');

  -- per-code limit: refused before any lookup or bcrypt
  if exists (select 1 from private.login_fails f
              where f.key = v_ckey and f.n >= 100 and f.since >= now() - interval '15 minutes') then
    return jsonb_build_object('error', 'invalid');
  end if;

  select * into v_round from public.rounds r where r.code = v_code;
  if not found then
    perform private.code_fail(v_ckey);
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_round.closed or now() >= v_round.closes_at or now() < v_round.opens_at then
    -- not open yet, or the 3 h grace after closing is over: closed for everyone, before any
    -- credential check, and not counted against the code (nobody can sign in anyway)
    if now() < v_round.opens_at or now() >= v_round.closes_at + interval '3 hours' then
      return jsonb_build_object('error', 'closed');
    end if;
    -- closed, inside the grace: only a student who already started this round may come back
    -- (decided below, AFTER the credentials verify); the credential path is the open one
    v_grace := true;
  end if;

  -- from here the code is valid and the round is open (or closed inside the grace)
  if v_sid !~ '^[0-9]{5}$' or v_cid !~ '^[0-9]{13}$' then
    perform private.code_fail(v_ckey);
    return jsonb_build_object('error', 'invalid');
  end if;

  -- serialise every attempt on this student id, real or made-up, at the same point and
  -- before the existence lookup: parallel bursts run one after another on both paths, so
  -- the answers (5 x invalid, then locked) and the timing cannot tell real ids apart
  perform pg_advisory_xact_lock(742001, hashtext(v_sid));

  select * into v_st from public.students s where s.student_id = v_sid for update;
  v_has := found;

  if v_has then
    if v_st.locked_until is not null and v_st.locked_until > now() then
      return jsonb_build_object('error', 'locked'); -- not counted against the code (a locked student tapping again)
    end if;
    if v_st.cid_hash like '$2%' then
      v_ok := extensions.crypt(v_cid, v_st.cid_hash) = v_st.cid_hash;
    else
      -- dummy compare at cost 8 = the cost student_import (Task 6) uses for real hashes
      perform extensions.crypt(v_cid || '#', extensions.gen_salt('bf', 8));
    end if;
  else
    -- phantom counter for an id that does not exist: same answers as a real student
    select f.n, f.since into v_pn, v_psince from private.login_fails f where f.key = v_skey for update;
    if found and v_pn >= 5 and v_psince > now() - interval '15 minutes' then
      return jsonb_build_object('error', 'locked'); -- same as a real locked id: not counted
    end if;
    -- dummy compare at cost 8 = the cost student_import (Task 6) uses for real hashes
    perform extensions.crypt(v_cid || '#', extensions.gen_salt('bf', 8));
  end if;

  if not v_ok then
    perform private.code_fail(v_ckey);
    if v_has then
      update public.students s
         set fails = case when s.fails + 1 >= 5 then 0 else s.fails + 1 end,
             locked_until = case when s.fails + 1 >= 5 then now() + interval '15 minutes' else s.locked_until end
       where s.student_id = v_sid;
    else
      -- a lock that ran out counts as 0, like students.fails reset at lock time
      insert into private.login_fails as f (key, n, since) values (v_skey, 1, now())
      on conflict (key) do update
        set n = case when f.n >= 5 then 1 else f.n + 1 end,
            since = now();
    end if;
    return jsonb_build_object('error', 'invalid');
  end if;

  update public.students s set fails = 0, locked_until = null where s.student_id = v_sid;

  -- closed round inside the grace: right credentials, but never started this round -> closed
  if v_grace and not exists (select 1 from public.progress p where p.student_id = v_sid and p.round_id = v_round.id) then
    return jsonb_build_object('error', 'closed');
  end if;

  -- one session per student: the old token is remembered as replaced
  delete from private.replaced_tokens t where t.until < now() - interval '1 day';
  insert into private.replaced_tokens (token, student_id, until)
    select s.token, s.student_id, s.until from public.sessions s where s.student_id = v_sid
    on conflict (token) do nothing;
  delete from public.sessions s where s.student_id = v_sid;

  v_until := v_round.closes_at + interval '3 hours';
  insert into public.sessions (student_id, round_id, until)
    values (v_sid, v_round.id, v_until)
    returning token into v_token;

  -- progress for this round; first time here: carry over the most recent earlier round
  -- of the same lesson (progress + all answers), never from another lesson or student
  if not exists (select 1 from public.progress p where p.student_id = v_sid and p.round_id = v_round.id) then
    select p.* into v_prev
      from public.progress p
      join public.rounds r on r.id = p.round_id
     where p.student_id = v_sid
       and r.lesson_id = v_round.lesson_id
       and p.round_id <> v_round.id
     order by r.opens_at desc, r.closes_at desc, r.id
     limit 1;
    if found then
      insert into public.progress (student_id, round_id, max_watched, watch_seconds, status, completed_at, last_heartbeat)
        values (v_sid, v_round.id, v_prev.max_watched, v_prev.watch_seconds, v_prev.status, v_prev.completed_at, null)
        on conflict (student_id, round_id) do nothing;
      insert into public.answers (student_id, round_id, question_id, attempt, answer, correct, points, override)
        select a.student_id, v_round.id, a.question_id, a.attempt, a.answer, a.correct, a.points, a.override
          from public.answers a
         where a.student_id = v_sid and a.round_id = v_prev.round_id
        on conflict do nothing;
    else
      insert into public.progress (student_id, round_id) values (v_sid, v_round.id)
        on conflict (student_id, round_id) do nothing;
    end if;
  end if;

  select l.title into v_title from public.lessons l where l.id = v_round.lesson_id;
  return jsonb_build_object('session', v_token, 'title', v_title, 'student', v_st.name, 'expires', v_until);
end $$;

-- create or replace keeps the grants; restated for clarity
revoke all on function public.round_login(text, text, text) from public, anon, authenticated;
grant execute on function public.round_login(text, text, text) to anon, authenticated;

-- ================= 004b_question_at_end =================
-- 004b_question_at_end (final review I-1): a question may sit at most AT the stored end of the clip
-- (was end + 2). The owner editor stores the floor of the player's duration (never after the real end)
-- and allows questions up to end - 1; the database refuses anything after the stored end. A question
-- the page clock never reaches (an older lesson stored rounded up) is opened by the page when the video
-- ends, and answer_question accepts it (at_second <= max_watched + 2, max_watched reaches the real end).
-- No existing rows were affected (the tables were empty when this was applied, 20 Dec 2026).
-- Rollback: re-apply the two functions from db/migrations/003_owner_rpcs.sql.

create or replace function private.question_time_ok() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_dur int;
begin
  select l.duration into v_dur from public.lessons l where l.id = new.lesson_id;
  if v_dur is not null and new.at_second > v_dur then
    raise exception using errcode = '23514', message = 'question_after_end';
  end if;
  return new;
end $$;

create or replace function private.lesson_duration_ok() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.questions q
              where q.lesson_id = new.id and q.at_second > new.duration) then
    raise exception using errcode = '23514', message = 'question_after_end';
  end if;
  return new;
end $$;

revoke all on function private.question_time_ok()   from public, anon, authenticated;
revoke all on function private.lesson_duration_ok() from public, anon, authenticated;
