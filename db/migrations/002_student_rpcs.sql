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
