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
