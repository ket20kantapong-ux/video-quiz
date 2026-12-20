-- 004_final_review check: one block, collects PASS/FAIL, ends with a deliberate rollback (nothing persists).
-- Covers the final-review fixes in db/migrations/004_final_review.sql and 004b_question_at_end.sql:
--   I-1 a question at the stored end is answerable once the video ended at a real end 0.4 s earlier,
--       and the student completes; nothing after the stored end can be created.
--   I-2 a closed round, inside closes_at + 3 h: started student -> new session; never started -> closed;
--       wrong cid -> invalid (counted); after the grace -> closed.
--   I-3 taps of a locked student (real or made-up id) and closed refusals do not count toward the code limit.
-- Fixture ids 77701-77704 and codes ZZFRV1 / ZZFRV2 must be free (first line checks).
do $$
declare
  r text := '';
  v_l uuid; v_r1 uuid; v_r2 uuid; q1 uuid; q2 uuid;
  j jsonb; j2 jsonb; tok uuid; e text; k int; v_n0 int;
  inv jsonb := '{"error":"invalid"}';
  cls jsonb := '{"error":"closed"}';
  lck jsonb := '{"error":"locked"}';
begin
  create function pg_temp.err(q text) returns text language plpgsql as $f$
  begin execute q; return 'ok'; exception when others then return sqlstate || ':' || sqlerrm; end $f$;
  create function pg_temp.ln(ok boolean, msg text) returns text language sql as
    $f$ select case when coalesce(ok, false) then 'PASS ' else 'FAIL ' end || msg || E'\n' $f$;
  create function pg_temp.code_n(c text) returns int language sql as
    $f$ select coalesce((select n from private.login_fails where key = 'code:' || c), 0) $f$;

  r := r || pg_temp.ln(not exists (select 1 from public.students where student_id between '77701' and '77704')
                       and not exists (select 1 from public.rounds where code in ('ZZFRV1', 'ZZFRV2')),
                       'fixture ids 77701-77704 and codes ZZFRV1 / ZZFRV2 are free');

  -- ------------------------------------------------------------ fixtures (made-up)
  insert into public.lessons(title, youtube_id, duration) values ('fx-end', 'dbcdefghijk', 100) returning id into v_l;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points)
    values (v_l, 50, 'tf', 'mid', null, 'true', 1) returning id into q1;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points)
    values (v_l, 100, 'tf', 'at the end', null, 'true', 1) returning id into q2;
  insert into public.rounds(lesson_id, code, opens_at, closes_at)
    values (v_l, 'ZZFRV1', now() - interval '1 minute', now() + interval '1 hour') returning id into v_r1;
  insert into public.rounds(lesson_id, code, opens_at, closes_at)
    values (v_l, 'ZZFRV2', now() - interval '1 minute', now() + interval '1 hour') returning id into v_r2;
  insert into public.students(student_id, name, class_label, cid_hash) values
    ('77701', 'fx a', 'ม.9/9', extensions.crypt('1111111111111', extensions.gen_salt('bf', 4))),
    ('77702', 'fx b', 'ม.9/9', extensions.crypt('2222222222222', extensions.gen_salt('bf', 4))),
    ('77703', 'fx c', 'ม.9/9', extensions.crypt('3333333333333', extensions.gen_salt('bf', 4)));

  -- ------------------------------------------------------------ I-1 question at the stored end
  r := r || pg_temp.ln(pg_temp.err(format('insert into public.questions(lesson_id, at_second, type, text, options, accepted) values (%L, 101, ''tf'', ''x'', null, ''true'')', v_l))
                         = '23514:question_after_end', 'trigger: a question 1 s after the stored end is refused (004b)');
  j := public.round_login('ZZFRV1', '77701', '1111111111111');
  tok := (j ->> 'session')::uuid;
  perform public.lesson_load(tok);
  -- the page reports the real end 99.6 (stored duration 100); the clock allows it
  update public.progress set last_heartbeat = now() - interval '120 seconds' where student_id = '77701' and round_id = v_r1;
  j := public.heartbeat(tok, 99.6, 'ended');
  r := r || pg_temp.ln((j ->> 'max_watched')::numeric = 99.6, 'ended heartbeat at the real end 99.6 -> max_watched 99.6');
  j := public.answer_question(tok, q1, 'true');
  r := r || pg_temp.ln((j ->> 'correct')::boolean and j ->> 'status' <> 'complete', 'mid question answered, not complete yet (end question open)');
  j := public.answer_question(tok, q2, 'true');
  r := r || pg_temp.ln((j ->> 'correct')::boolean, 'question at the stored end (100) is accepted with max_watched 99.6 (<= max + 2)');
  r := r || pg_temp.ln(j ->> 'status' = 'complete', 'answering it completes the student (max >= duration - 3, all answered)');

  -- ------------------------------------------------------------ I-3 locked taps are not counted on the code
  v_n0 := pg_temp.code_n('ZZFRV2');
  for k in 1..5 loop
    perform public.round_login('ZZFRV2', '77702', '9999999999999');
  end loop;
  r := r || pg_temp.ln(pg_temp.code_n('ZZFRV2') = v_n0 + 5
                       and (select locked_until from public.students where student_id = '77702') > now(),
                       '5 wrong -> student locked, 5 counted on the code');
  v_n0 := pg_temp.code_n('ZZFRV2');
  for k in 1..20 loop
    j := public.round_login('ZZFRV2', '77702', case when k % 2 = 0 then '2222222222222' else '9999999999999' end);
  end loop;
  r := r || pg_temp.ln(j = lck and pg_temp.code_n('ZZFRV2') = v_n0,
                       '20 more taps of the locked student (right and wrong cid) -> locked, code counter unchanged');
  for k in 1..5 loop
    perform public.round_login('ZZFRV2', '77704', '9999999999999'); -- made-up id
  end loop;
  v_n0 := pg_temp.code_n('ZZFRV2');
  for k in 1..10 loop
    j := public.round_login('ZZFRV2', '77704', '9999999999999');
  end loop;
  r := r || pg_temp.ln(j = lck and pg_temp.code_n('ZZFRV2') = v_n0,
                       'a locked made-up id tapping again -> locked, code counter unchanged');
  j := public.round_login('ZZFRV2', '77703', '3333333333333');
  r := r || pg_temp.ln(j ? 'session', 'a classmate still signs in on the same code');

  -- ------------------------------------------------------------ I-2 grace login after the round closed
  update public.rounds set closed = true, opens_at = now() - interval '5 hours', closes_at = now() - interval '1 minute' where id = v_r1;
  v_n0 := pg_temp.code_n('ZZFRV1');
  j := public.round_login('ZZFRV1', '77701', '1111111111111');
  r := r || pg_temp.ln(j ? 'session' and (j ->> 'expires')::timestamptz = now() - interval '1 minute' + interval '3 hours',
                       'closed round, inside the grace, student with progress -> new session until closes_at + 3 h');
  e := pg_temp.err(format('select public.lesson_load(%L::uuid)', j ->> 'session'));
  r := r || pg_temp.ln(e = 'ok', 'the grace session loads the lesson');
  j := public.round_login('ZZFRV1', '77703', '3333333333333');
  r := r || pg_temp.ln(j = cls, 'closed round, inside the grace, student without progress in this round -> closed');
  j := public.round_login('ZZFRV1', '77701', '0000000000000');
  r := r || pg_temp.ln(j = inv and (select fails from public.students where student_id = '77701') = 1,
                       'closed round, inside the grace, wrong cid -> invalid and counted on the student');
  r := r || pg_temp.ln(pg_temp.code_n('ZZFRV1') = v_n0 + 1, 'only the wrong cid counted on the code (+1)');
  j := public.round_login('ZZFRV1', '77799', '0000000000000');
  r := r || pg_temp.ln(j = inv, 'closed round, inside the grace, unknown id -> invalid (same answer)');
  update public.rounds set closes_at = now() - interval '3 hours 1 second' where id = v_r1;
  v_n0 := pg_temp.code_n('ZZFRV1');
  j := public.round_login('ZZFRV1', '77701', '1111111111111');
  j2 := public.round_login('ZZFRV1', '77701', '0000000000000');
  r := r || pg_temp.ln(j = cls and j2 = cls and pg_temp.code_n('ZZFRV1') = v_n0,
                       'after closes_at + 3 h -> closed for right and wrong cid, nothing counted');
  update public.rounds set closed = false, opens_at = now() + interval '1 hour', closes_at = now() + interval '2 hours' where id = v_r1;
  j := public.round_login('ZZFRV1', '77701', '1111111111111');
  r := r || pg_temp.ln(j = cls and pg_temp.code_n('ZZFRV1') = v_n0, 'not open yet -> closed, not counted');

  -- ------------------------------------------------------------ grants unchanged
  r := r || pg_temp.ln(has_function_privilege('anon', 'public.round_login(text,text,text)', 'execute')
                       and exists (select 1 from pg_proc p where p.oid = 'public.round_login(text,text,text)'::regprocedure
                                     and p.prosecdef and 'search_path=""' = any (p.proconfig))
                       and not has_function_privilege('anon', 'private.question_time_ok()', 'execute')
                       and not has_function_privilege('authenticated', 'private.lesson_duration_ok()', 'execute'),
                       'round_login: anon may execute, definer, search_path empty; trigger functions not executable');

  r := r || (select count(*) from regexp_matches(r, '(^|\n)PASS', 'g')) || ' PASS' || E'\n'
         || (select count(*) from regexp_matches(r, '(^|\n)FAIL', 'g')) || ' FAIL';
  raise exception 'ROLLED BACK — %', E'\n' || r;
end $$;
