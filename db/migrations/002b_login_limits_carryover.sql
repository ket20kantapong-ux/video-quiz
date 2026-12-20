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
