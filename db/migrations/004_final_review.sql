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
