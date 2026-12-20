-- 002_student_rpcs check: one block, collects PASS/FAIL, ends with a deliberate rollback.
-- The error text carries the report; nothing persists (fixtures included).
-- Time: now() is fixed inside the block, so the tests move progress.last_heartbeat /
-- rounds.closes_at / sessions.until back in time instead of waiting.
do $$
declare
  r text := '';
  v_lesson uuid; v_lesson2 uuid; v_round uuid; v_round2 uuid;
  q_mc uuid; q_tf uuid; q_short uuid; q_other uuid;
  s1 uuid; s1b uuid; s2 uuid; s3 uuid; s4 uuid;
  j jsonb; j2 jsonb; e text; t text; k int; ok boolean;
  v_closes timestamptz;
  inv jsonb := '{"error":"invalid"}';
  fns text[];
  v_round3 uuid; v_round4 uuid; s5 uuid; s6 uuid;
  seq_real text[] := '{}'; seq_ph text[] := '{}';
  v_n0 int;
  v_def text;
  v_rows int;
begin
  -- error capture helper: 'ok' or '<sqlstate>:<message>'
  create function pg_temp.err(q text) returns text language plpgsql as $f$
  begin execute q; return 'ok'; exception when others then return sqlstate || ':' || sqlerrm; end $f$;
  grant execute on function pg_temp.err(text) to anon, authenticated;

  -- ------------------------------------------------------------ fixtures (made-up)
  insert into public.lessons(title, youtube_id, duration) values ('fx-lesson', 'abcdefghijk', 600) returning id into v_lesson;
  insert into public.lessons(title, youtube_id, duration) values ('fx-other', 'bbcdefghijk', 100) returning id into v_lesson2;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points, explanation)
    values (v_lesson, 20, 'mc', 'pick one', '["a","b","c"]', '1', 2, 'exp-mc') returning id into q_mc;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points, explanation)
    values (v_lesson, 40, 'tf', 'true or false', null, 'true', 1, 'exp-tf') returning id into q_tf;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points, explanation)
    values (v_lesson, 60, 'short', 'what star', null, '["ดวงอาทิตย์","the sun","๑๒"]', 2, 'exp-short') returning id into q_short;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points, explanation)
    values (v_lesson2, 5, 'tf', 'other', null, 'false', 1, 'exp-other') returning id into q_other;
  insert into public.rounds(lesson_id, code, opens_at, closes_at)
    values (v_lesson, 'ZZTST1', now() - interval '1 minute', now() + interval '1 hour') returning id, closes_at into v_round, v_closes;
  insert into public.rounds(lesson_id, code, opens_at, closes_at)
    values (v_lesson2, 'ZZTST2', now() - interval '1 minute', now() + interval '1 hour') returning id into v_round2;
  insert into public.students(student_id, name, class_label, cid_hash) values
    ('99991', 'fx one',   'ม.1/1', extensions.crypt('1234567890123', extensions.gen_salt('bf', 4))),
    ('99992', 'fx two',   'ม.1/1', extensions.crypt('3210987654321', extensions.gen_salt('bf', 4))),
    ('99993', 'fx three', 'ม.1/1', extensions.crypt('1111111111111', extensions.gen_salt('bf', 4))),
    ('99994', 'fx four',  'ม.1/1', extensions.crypt('2222222222222', extensions.gen_salt('bf', 4)));

  -- ------------------------------------------------------------ 1. table shape checks
  foreach t in array array[
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''mc'',''x'',''["a","b"]'',null)', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''mc'',''x'',''["a","b","c","d","e"]'',''0'')', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''mc'',''x'',''["a"]'',''0'')', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''mc'',''x'',''["a","b"]'',''2'')', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''mc'',''x'',''["a",1]'',''0'')', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''mc'',''x'',null,''0'')', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''tf'',''x'',''["จริง","เท็จ"]'',''true'')', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''tf'',''x'',null,''"yes"'')', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''short'',''x'',null,''[]'')', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''short'',''x'',null,null)', v_lesson),
    format('insert into public.questions(lesson_id,at_second,type,text,options,accepted) values (%L,1,''short'',''x'',''["a","b"]'',''["a"]'')', v_lesson),
    format('insert into public.progress(student_id,round_id,status) values (''99991'',%L,''xx'')', v_round),
    format('insert into public.rounds(lesson_id,code,closes_at) values (%L,''abc123'',now()+interval ''1 hour'')', v_lesson)
  ] loop
    e := pg_temp.err(t);
    r := r || case when e like '23514:%' then 'PASS' else 'FAIL' end || ' shape check refuses: ' || left(t, 120) || ' -> ' || e || E'\n';
  end loop;

  -- ------------------------------------------------------------ 2. login
  j := public.round_login(' zztst1 ', '99991', '1-2345-67890-12-3');
  s1 := (j ->> 'session')::uuid;
  r := r || case when s1 is not null and j ->> 'title' = 'fx-lesson' and j ->> 'student' = 'fx one'
                   and (j ->> 'expires')::timestamptz = v_closes + interval '3 hours'
                 then 'PASS' else 'FAIL' end || ' login: lower-case padded code + cid with dashes logs in, expires = closes_at + 3h' || E'\n';
  r := r || case when j::text not like '%1234567890123%' and j::text not like '%cid%' and j::text not like '%$2%'
                 then 'PASS' else 'FAIL' end || ' login result carries no national id / hash' || E'\n';
  r := r || case when (select count(*) from public.progress where student_id = '99991' and round_id = v_round and status = 'new') = 1
                 then 'PASS' else 'FAIL' end || ' login creates progress row with status new' || E'\n';

  set local role anon;
  j := public.round_login('ZZTST1', '99992', ' ๓๒๑๐ ๙๘๗๖ ๕๔๓๒๑ ');
  reset role;
  s2 := (j ->> 'session')::uuid;
  r := r || case when s2 is not null then 'PASS' else 'FAIL' end || ' login as anon with Thai digits + spaces in cid' || E'\n';

  -- every credential failure gives the identical answer
  j := public.round_login('ZZTST1', '99999', '1234567890123');
  r := r || case when j = inv then 'PASS' else 'FAIL' end || ' unknown student -> invalid' || E'\n';
  j := public.round_login('ZZTST1', '99994', '9999999999999');
  r := r || case when j = inv then 'PASS' else 'FAIL' end || ' wrong cid -> invalid (same text)' || E'\n';
  j := public.round_login('NOPE99', '99994', '2222222222222');
  r := r || case when j = inv then 'PASS' else 'FAIL' end || ' unknown round with right credentials -> invalid (same text)' || E'\n';
  j := public.round_login('ZZTST1', '1234', '1234567890123');
  r := r || case when j = inv then 'PASS' else 'FAIL' end || ' 4-digit student id -> invalid (same text)' || E'\n';
  j := public.round_login('ZZTST1', '99994', '12345');
  r := r || case when j = inv then 'PASS' else 'FAIL' end || ' short cid -> invalid (same text)' || E'\n';
  j := public.round_login(null, null, null);
  r := r || case when j = inv then 'PASS' else 'FAIL' end || ' nulls -> invalid (same text)' || E'\n';
  r := r || case when not exists (select 1 from public.students where student_id = '99999')
                 then 'PASS' else 'FAIL' end || ' unknown student: nothing created' || E'\n';
  -- only the wrong cid on the OPEN round counts against 99994; unknown round / malformed cid do not
  r := r || case when (select fails from public.students where student_id = '99994') = 1
                 then 'PASS' else 'FAIL' end || ' student counter moves only for a valid open round (1, not 3)' || E'\n';
  r := r || case when (select n from private.login_fails where key = 'code:NOPE99') = 1
                 then 'PASS' else 'FAIL' end || ' unknown round code counted against its code key' || E'\n';
  r := r || case when not exists (select 1 from private.login_fails where key = 'sid:99994')
                 then 'PASS' else 'FAIL' end || ' real student gets no phantom counter' || E'\n';
  j := public.round_login('ZZTST1', '99994', '2222222222222');
  s4 := (j ->> 'session')::uuid;
  r := r || case when s4 is not null and (select fails from public.students where student_id = '99994') = 0
                 then 'PASS' else 'FAIL' end || ' success resets the fail counter' || E'\n';

  -- lock after 5 wrong
  ok := true;
  for k in 1..5 loop
    j := public.round_login('ZZTST1', '99993', '0000000000000');
    seq_real := seq_real || coalesce(j ->> 'error', 'ok');
    if j <> inv then ok := false; end if;
  end loop;
  r := r || case when ok then 'PASS' else 'FAIL' end || ' 5 wrong attempts each answer invalid' || E'\n';
  j := public.round_login('ZZTST1', '99993', '1111111111111');
  seq_real := seq_real || coalesce(j ->> 'error', 'ok');
  r := r || case when j = '{"error":"locked"}'::jsonb then 'PASS' else 'FAIL' end || ' locked student with the RIGHT cid -> locked' || E'\n';
  r := r || case when (select locked_until from public.students where student_id = '99993') >= now() + interval '14 minutes'
                  and (select locked_until from public.students where student_id = '99993') <= now() + interval '15 minutes'
                 then 'PASS' else 'FAIL' end || ' lock lasts 15 minutes' || E'\n';
  j := public.round_login('ZZTST1', '99993', '0000000000000');
  r := r || case when j = '{"error":"locked"}'::jsonb then 'PASS' else 'FAIL' end || ' locked student with a wrong cid -> locked' || E'\n';
  update public.students set locked_until = now() - interval '1 second' where student_id = '99993';
  j := public.round_login('ZZTST1', '99993', '1111111111111');
  s3 := (j ->> 'session')::uuid;
  r := r || case when s3 is not null then 'PASS' else 'FAIL' end || ' after the lock ends the right cid logs in' || E'\n';

  -- phantom: a well-formed id that does not exist behaves exactly like a real one
  for k in 1..6 loop
    j := public.round_login('ZZTST1', '99998', '1111111111111');
    seq_ph := seq_ph || coalesce(j ->> 'error', 'ok');
  end loop;
  r := r || case when seq_ph = seq_real and seq_real = array['invalid','invalid','invalid','invalid','invalid','locked']
                 then 'PASS' else 'FAIL' end || ' unknown sid answers the same sequence as a real one: '
         || array_to_string(seq_ph, ',') || ' vs ' || array_to_string(seq_real, ',') || E'\n';
  j := public.round_login('ZZTST1', '99998', '0000000000000');
  r := r || case when j = '{"error":"locked"}'::jsonb then 'PASS' else 'FAIL' end || ' unknown sid stays locked within 15 min' || E'\n';
  update private.login_fails set since = now() - interval '16 minutes' where key = 'sid:99998';
  j := public.round_login('ZZTST1', '99998', '0000000000000');
  r := r || case when j = inv and (select n from private.login_fails where key = 'sid:99998') = 1
                 then 'PASS' else 'FAIL' end || ' unknown sid: lock ends after 15 min, counting restarts (like a real student)' || E'\n';

  -- second device
  j := public.round_login('ZZTST1', '99991', '1234567890123');
  s1b := (j ->> 'session')::uuid;
  r := r || case when s1b is not null and s1b <> s1 and (select count(*) from public.sessions where student_id = '99991') = 1
                 then 'PASS' else 'FAIL' end || ' second login: new token, still one session row' || E'\n';
  e := pg_temp.err(format('select public.heartbeat(%L::uuid, 10, ''playing'')', s1));
  r := r || case when e = 'P0001:replaced' then 'PASS' else 'FAIL' end || ' first device heartbeat -> replaced (' || e || ')' || E'\n';
  e := pg_temp.err(format('select public.lesson_load(%L::uuid)', s1));
  r := r || case when e = 'P0001:replaced' then 'PASS' else 'FAIL' end || ' first device load -> replaced' || E'\n';
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''1'')', s1, q_mc));
  r := r || case when e = 'P0001:replaced' then 'PASS' else 'FAIL' end || ' first device answer -> replaced' || E'\n';
  e := pg_temp.err(format('select public.heartbeat(%L::uuid, 10, ''playing'')', gen_random_uuid()));
  r := r || case when e = 'P0001:expired' then 'PASS' else 'FAIL' end || ' unknown token -> expired' || E'\n';
  e := pg_temp.err('select public.heartbeat(null, 10, ''playing'')');
  r := r || case when e = 'P0001:expired' then 'PASS' else 'FAIL' end || ' null token -> expired' || E'\n';

  -- ------------------------------------------------------------ 3. lesson_load: no keys
  set local role anon;
  j := public.lesson_load(s1b);
  reset role;
  r := r || case when j -> 'lesson' = '{"title":"fx-lesson","youtube_id":"abcdefghijk","duration":600}'::jsonb
                 then 'PASS' else 'FAIL' end || ' load (as anon): lesson shape' || E'\n';
  r := r || case when jsonb_array_length(j -> 'questions') = 3 then 'PASS' else 'FAIL' end || ' load: 3 questions' || E'\n';
  r := r || case when not exists (select 1 from jsonb_array_elements(j -> 'questions') x, jsonb_object_keys(x) kk
                                   where kk not in ('id','at_second','type','text','options','points'))
                 then 'PASS' else 'FAIL' end || ' load: question objects only id/at_second/type/text/options/points' || E'\n';
  r := r || case when j::text not like '%exp-%' and j::text not like '%accepted%' and j::text not like '%explanation%'
                  and j::text not like '%ดวงอาทิตย์%' and j::text not like '%the sun%' and j::text not like '%reveal%'
                 then 'PASS' else 'FAIL' end || ' load: no accepted / explanation / answer text before answering' || E'\n';
  r := r || case when (select x -> 'options' from jsonb_array_elements(j -> 'questions') x where x ->> 'type' = 'mc') = '["a","b","c"]'::jsonb
                  and (select x -> 'options' from jsonb_array_elements(j -> 'questions') x where x ->> 'type' = 'tf') = 'null'::jsonb
                  and (select x -> 'options' from jsonb_array_elements(j -> 'questions') x where x ->> 'type' = 'short') = 'null'::jsonb
                 then 'PASS' else 'FAIL' end || ' load: mc options as text list, tf/short options null' || E'\n';
  r := r || case when j -> 'progress' = '{"max_watched":0,"status":"not_started"}'::jsonb and j -> 'answered' = '[]'::jsonb
                 then 'PASS' else 'FAIL' end || ' load: fresh progress not_started, answered []' || E'\n';

  -- ------------------------------------------------------------ 4. heartbeat clamp (student 99991)
  update public.progress set last_heartbeat = now() - interval '10 seconds' where student_id = '99991' and round_id = v_round;
  j := public.heartbeat(s1b, 50, 'playing');
  r := r || case when (j ->> 'max_watched')::numeric = 14.5 and j ->> 'status' = 'watching'
                 then 'PASS' else 'FAIL' end || ' playing after 10 s advances exactly 14.5 (<= 10*1.25+2): ' || j::text || E'\n';
  r := r || case when (select watch_seconds from public.progress where student_id = '99991' and round_id = v_round) = 10
                 then 'PASS' else 'FAIL' end || ' watch_seconds +10' || E'\n';
  update public.progress set last_heartbeat = now() - interval '10 seconds' where student_id = '99991' and round_id = v_round;
  j := public.heartbeat(s1b, 50, 'ad');
  r := r || case when (j ->> 'max_watched')::numeric = 14.5 then 'PASS' else 'FAIL' end || ' ad advances 0' || E'\n';
  update public.progress set last_heartbeat = now() - interval '10 seconds' where student_id = '99991' and round_id = v_round;
  j := public.heartbeat(s1b, 50, 'paused');
  r := r || case when (j ->> 'max_watched')::numeric = 14.5 then 'PASS' else 'FAIL' end || ' paused advances 0' || E'\n';
  r := r || case when (select watch_seconds from public.progress where student_id = '99991' and round_id = v_round) = 10
                 then 'PASS' else 'FAIL' end || ' ad / paused add no watch time' || E'\n';
  update public.progress set last_heartbeat = now() - interval '10 seconds' where student_id = '99991' and round_id = v_round;
  j := public.heartbeat(s1b, 314.5, 'playing');
  r := r || case when (j ->> 'max_watched')::numeric = 29 then 'PASS' else 'FAIL' end || ' jump of +300 s clamped to +14.5 (29)' || E'\n';
  j := public.heartbeat(s1b, 314.5, 'playing');
  j2 := public.heartbeat(s1b, 314.5, 'playing');
  r := r || case when (j ->> 'max_watched')::numeric = 29 and (j2 ->> 'max_watched')::numeric = 29
                 then 'PASS' else 'FAIL' end || ' same position again at once adds nothing' || E'\n';
  for k in 1..20 loop j := public.heartbeat(s1b, 600, 'playing'); end loop;
  r := r || case when (j ->> 'max_watched')::numeric = 29 then 'PASS' else 'FAIL' end || ' 20 rapid heartbeats add nothing (no +2 s per call)' || E'\n';
  update public.progress set last_heartbeat = now() - interval '10 seconds' where student_id = '99991' and round_id = v_round;
  j := public.heartbeat(s1b, 600, 'ended');
  r := r || case when (j ->> 'max_watched')::numeric = 43.5 then 'PASS' else 'FAIL' end || ' ended advances like playing (+14.5)' || E'\n';
  update public.progress set last_heartbeat = now() - interval '1000 seconds' where student_id = '99991' and round_id = v_round;
  j := public.heartbeat(s1b, 600, 'playing');
  r := r || case when (j ->> 'max_watched')::numeric = 195.5 then 'PASS' else 'FAIL' end || ' elapsed capped at 120 s (+152)' || E'\n';
  foreach t in array array['seeking', 'PLAYING', ''] loop
    e := pg_temp.err(format('select public.heartbeat(%L::uuid, 10, %L)', s1b, t));
    r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' unknown state "' || t || '" -> bad' || E'\n';
  end loop;
  e := pg_temp.err(format('select public.heartbeat(%L::uuid, 10, null)', s1b));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' null state -> bad' || E'\n';
  e := pg_temp.err(format('select public.heartbeat(%L::uuid, null, ''playing'')', s1b));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' null position -> bad' || E'\n';
  e := pg_temp.err(format('select public.heartbeat(%L::uuid, ''NaN''::numeric, ''playing'')', s1b));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' NaN position -> bad' || E'\n';
  update public.progress set last_heartbeat = now() - interval '10 seconds' where student_id = '99991' and round_id = v_round;
  j := public.heartbeat(s1b, -50, 'playing');
  r := r || case when (j ->> 'max_watched')::numeric = 195.5 then 'PASS' else 'FAIL' end || ' negative position never lowers max_watched' || E'\n';

  -- ------------------------------------------------------------ 5. answers (student 99991, max 195.5)
  j := public.answer_question(s1b, q_mc, '1');
  r := r || case when j = jsonb_build_object('correct', true, 'attempt', 1, 'points', 2, 'finished', true,
                                             'reveal', 'b', 'explanation', 'exp-mc', 'status', 'watching')
                 then 'PASS' else 'FAIL' end || ' mc first correct = full points + reveal: ' || j::text || E'\n';
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''1'')', s1b, q_mc));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' answering a finished (correct) question again -> bad' || E'\n';
  j := public.answer_question(s1b, q_tf, 'false');
  r := r || case when j = jsonb_build_object('correct', false, 'attempt', 1, 'points', 0, 'finished', false,
                                             'reveal', null, 'explanation', null, 'status', 'watching')
                 then 'PASS' else 'FAIL' end || ' tf first wrong: no reveal / explanation: ' || j::text || E'\n';
  j := public.answer_question(s1b, q_tf, 'true');
  r := r || case when (j ->> 'correct')::boolean and (j ->> 'attempt')::int = 2 and (j ->> 'points')::numeric = 0.5
                  and j ->> 'reveal' = 'ถูก' and j ->> 'explanation' = 'exp-tf' and (j ->> 'finished')::boolean
                 then 'PASS' else 'FAIL' end || ' tf second correct = half points: ' || j::text || E'\n';
  j := public.answer_question(s1b, q_short, 'moon');
  j2 := public.answer_question(s1b, q_short, 'mars');
  r := r || case when not (j ->> 'finished')::boolean and (j2 ->> 'points')::numeric = 0 and (j2 ->> 'attempt')::int = 2
                  and (j2 ->> 'finished')::boolean and j2 ->> 'reveal' = 'ดวงอาทิตย์' and j2 ->> 'explanation' = 'exp-short'
                 then 'PASS' else 'FAIL' end || ' short 2 wrong = 0 + reveal: ' || j2::text || E'\n';
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''ดวงอาทิตย์'')', s1b, q_short));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' 3rd attempt -> bad' || E'\n';
  r := r || case when (select count(*) from public.answers where student_id = '99991') = 5
                 then 'PASS' else 'FAIL' end || ' refused calls stored nothing (5 answer rows)' || E'\n';
  r := r || case when (select status from public.progress where student_id = '99991' and round_id = v_round) = 'watching'
                 then 'PASS' else 'FAIL' end || ' all answered but max_watched 195.5 < 597 -> not complete' || E'\n';
  for k in 1..3 loop
    update public.progress set last_heartbeat = now() - interval '1000 seconds' where student_id = '99991' and round_id = v_round;
    j := public.heartbeat(s1b, 600, 'playing');
  end loop;
  r := r || case when (j ->> 'max_watched')::numeric = 600 and j ->> 'status' = 'complete'
                  and (select completed_at from public.progress where student_id = '99991' and round_id = v_round) is not null
                  and (select status from public.progress where student_id = '99991' and round_id = v_round) = 'done'
                 then 'PASS' else 'FAIL' end || ' complete after max_watched >= duration-3 and all done: ' || j::text || E'\n';
  j := public.heartbeat(s1b, 10, 'paused');
  r := r || case when j ->> 'status' = 'complete' then 'PASS' else 'FAIL' end || ' rewatch keeps complete' || E'\n';
  j := public.lesson_load(s1b);
  r := r || case when jsonb_array_length(j -> 'answered') = 3
                  and not exists (select 1 from jsonb_array_elements(j -> 'answered') x where x -> 'reveal' = 'null'::jsonb)
                  and j -> 'progress' ->> 'status' = 'complete' and j::text not like '%exp-%'
                 then 'PASS' else 'FAIL' end || ' load after finishing: 3 answered with reveal, no explanation' || E'\n';
  r := r || case when (select x ->> 'points' from jsonb_array_elements(j -> 'answered') x where x ->> 'question_id' = q_tf::text)::numeric = 0.5
                 then 'PASS' else 'FAIL' end || ' load: tf answered points 0.5' || E'\n';

  -- ------------------------------------------------------------ 6. student 99992: reach rule, normalisation, isolation
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''0'')', s2, q_mc));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' answer before reaching its second (max 0, q at 20) -> bad' || E'\n';
  perform public.lesson_load(s2);
  update public.progress set last_heartbeat = now() - interval '20 seconds' where student_id = '99992' and round_id = v_round;
  j := public.heartbeat(s2, 18, 'playing');
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''true'')', s2, q_tf));
  r := r || case when (j ->> 'max_watched')::numeric = 18 and e = 'P0001:bad' then 'PASS' else 'FAIL' end
         || ' max 18: question at 40 still refused' || E'\n';
  foreach t in array array['7', 'x', '', '-1', '1.0'] loop
    e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, %L)', s2, q_mc, t));
    r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' mc answer "' || t || '" -> bad' || E'\n';
  end loop;
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, null)', s2, q_mc));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' null answer -> bad' || E'\n';
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''false'')', s2, q_other));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' question of another lesson -> bad' || E'\n';
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''1'')', s2, gen_random_uuid()));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' unknown question -> bad' || E'\n';
  j := public.answer_question(s2, q_mc, '0');
  r := r || case when j ->> 'correct' = 'false' and (j ->> 'attempt')::int = 1 and j -> 'reveal' = 'null'::jsonb
                  and j -> 'explanation' = 'null'::jsonb
                 then 'PASS' else 'FAIL' end || ' q at 20 allowed at max 18 (+2 s tolerance); malformed answers used no attempt' || E'\n';
  j := public.lesson_load(s2);
  r := r || case when jsonb_array_length(j -> 'answered') = 1
                  and j -> 'answered' -> 0 = jsonb_build_object('question_id', q_mc, 'correct', false, 'attempt', 1, 'points', 0, 'reveal', null)
                  and j::text not like '%exp-%' and j::text not like '%explanation%'
                 then 'PASS' else 'FAIL' end || ' load: unfinished question has reveal null, no explanation; only own answers: ' || (j -> 'answered')::text || E'\n';
  r := r || case when (j -> 'progress' ->> 'max_watched')::numeric = 18 then 'PASS' else 'FAIL' end
         || ' load returns only own progress (18, not 600 of 99991)' || E'\n';
  for k in 1..4 loop
    update public.progress set last_heartbeat = now() - interval '1000 seconds' where student_id = '99992' and round_id = v_round;
    j := public.heartbeat(s2, 600, 'playing');
  end loop;
  r := r || case when (j ->> 'max_watched')::numeric = 600 and j ->> 'status' = 'watching'
                 then 'PASS' else 'FAIL' end || ' reached the end with questions open -> not complete' || E'\n';
  j := public.answer_question(s2, q_mc, '1');
  r := r || case when (j ->> 'points')::numeric = 1 and (j ->> 'attempt')::int = 2 then 'PASS' else 'FAIL' end
         || ' mc second correct = half of 2' || E'\n';
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''yes'')', s2, q_tf));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' tf "yes" -> bad' || E'\n';
  j := public.answer_question(s2, q_tf, 'true');
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, %L)', s2, q_short, E' \t '));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' blank short answer -> bad' || E'\n';
  j := public.answer_question(s2, q_short, '  THE   Sun' || chr(8203) || ' ');
  r := r || case when (j ->> 'correct')::boolean and (j ->> 'points')::numeric = 2 and j ->> 'status' = 'complete'
                 then 'PASS' else 'FAIL' end || ' short normalised (case, spaces, zero-width) + last answer completes: ' || j::text || E'\n';
  r := r || case when (select count(*) from public.answers where student_id = '99991') = 5
                  and (select max_watched from public.progress where student_id = '99991' and round_id = v_round) = 600
                 then 'PASS' else 'FAIL' end || ' other student untouched' || E'\n';

  -- Thai digits in a short answer (student 99994)
  perform public.lesson_load(s4);
  update public.progress set last_heartbeat = now() - interval '100 seconds' where student_id = '99994' and round_id = v_round;
  perform public.heartbeat(s4, 70, 'playing');
  j := public.answer_question(s4, q_short, '12');
  r := r || case when (j ->> 'correct')::boolean then 'PASS' else 'FAIL' end || ' short: "12" matches accepted "๑๒"' || E'\n';

  -- ------------------------------------------------------------ 7. round closed / expired
  -- (004, final review I-2) inside closes_at + 3 h a closed round still checks credentials: a student who
  -- already started THIS round signs in again; one who never started gets closed; a wrong cid is invalid
  -- and counted like an open round. Closed / locked refusals are not counted against the code (I-3).
  insert into public.students(student_id, name, class_label, cid_hash) values
    ('99997', 'fx seven', 'ม.1/1', extensions.crypt('5555555555555', extensions.gen_salt('bf', 4)));
  update public.rounds set closed = true where id = v_round;
  v_n0 := (select n from private.login_fails where key = 'code:ZZTST1');
  e := pg_temp.err(format('select public.heartbeat(%L::uuid, 0, ''paused'')', s3));
  r := r || case when e = 'ok' then 'PASS' else 'FAIL' end || ' closed round: an already-signed-in session still works' || E'\n';
  j := public.round_login('ZZTST1', '99997', '5555555555555');
  r := r || case when j = '{"error":"closed"}'::jsonb then 'PASS' else 'FAIL' end || ' closed round: right credentials, never started this round -> closed' || E'\n';
  j := public.round_login('ZZTST1', '99997', '0000000000000');
  r := r || case when j = inv and (select fails from public.students where student_id = '99997') = 1
                 then 'PASS' else 'FAIL' end || ' closed round inside the grace: wrong cid -> invalid, counted on the student' || E'\n';
  r := r || case when (select n from private.login_fails where key = 'code:ZZTST1') = v_n0 + 1
                 then 'PASS' else 'FAIL' end || ' closed round: only the wrong cid counted against the code key (+1)' || E'\n';
  j := public.round_login('ZZTST1', '99993', '1111111111111');
  r := r || case when j ? 'session' and (j ->> 'expires')::timestamptz = v_closes + interval '3 hours'
                 then 'PASS' else 'FAIL' end || ' closed round inside the grace: a student who started signs in again (until closes_at + 3 h)' || E'\n';
  s3 := (j ->> 'session')::uuid;
  update public.rounds set closed = false, opens_at = now() - interval '5 hours', closes_at = now() - interval '2 hours' where id = v_round;
  e := pg_temp.err(format('select public.lesson_load(%L::uuid)', s3));
  r := r || case when e = 'ok' then 'PASS' else 'FAIL' end || ' past closes_at but within 3 h grace: session works' || E'\n';
  j := public.round_login('ZZTST1', '99993', '1111111111111');
  r := r || case when j ? 'session' then 'PASS' else 'FAIL' end || ' past closes_at, within the grace: the student who started signs in again' || E'\n';
  s3 := (j ->> 'session')::uuid;
  j := public.round_login('ZZTST1', '99997', '5555555555555');
  r := r || case when j = '{"error":"closed"}'::jsonb then 'PASS' else 'FAIL' end || ' past closes_at: a student who never started -> closed' || E'\n';
  update public.rounds set closes_at = now() - interval '3 hours 1 second' where id = v_round;
  v_n0 := (select n from private.login_fails where key = 'code:ZZTST1');
  j := public.round_login('ZZTST1', '99993', '1111111111111');
  j2 := public.round_login('ZZTST1', '99993', '0000000000000');
  r := r || case when j = '{"error":"closed"}'::jsonb and j2 = '{"error":"closed"}'::jsonb
                  and (select n from private.login_fails where key = 'code:ZZTST1') = v_n0
                  and (select fails from public.students where student_id = '99993') = 0
                 then 'PASS' else 'FAIL' end || ' after the grace: closed for everyone (right or wrong cid), nothing counted' || E'\n';
  e := pg_temp.err(format('select public.heartbeat(%L::uuid, 0, ''paused'')', s3));
  r := r || case when e = 'P0001:expired' then 'PASS' else 'FAIL' end || ' closes_at + 3 h passed -> expired (' || e || ')' || E'\n';
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''1'')', s3, q_mc));
  r := r || case when e = 'P0001:expired' then 'PASS' else 'FAIL' end || ' closes_at + 3 h passed: answer -> expired' || E'\n';
  r := r || case when exists (select 1 from public.progress where student_id = '99993' and round_id = v_round)
                 then 'PASS' else 'FAIL' end || ' progress kept after expiry' || E'\n';
  update public.rounds set closes_at = now() + interval '1 hour' where id = v_round;
  update public.sessions set until = now() - interval '1 second' where token = s4;
  e := pg_temp.err(format('select public.heartbeat(%L::uuid, 0, ''paused'')', s4));
  r := r || case when e = 'P0001:expired' then 'PASS' else 'FAIL' end || ' stored session until passed -> expired' || E'\n';

  -- ------------------------------------------------------------ 7b. carry-over to a new round of the same lesson
  insert into public.rounds(lesson_id, code, opens_at, closes_at)
    values (v_lesson, 'ZZTST3', now() - interval '1 minute', now() + interval '1 hour') returning id into v_round3;
  insert into public.rounds(lesson_id, code, opens_at, closes_at)
    values (v_lesson2, 'ZZTST4', now() - interval '1 minute', now() + interval '1 hour') returning id into v_round4;
  j := public.round_login('ZZTST3', '99991', '1234567890123');
  s5 := (j ->> 'session')::uuid;
  r := r || case when s5 is not null
                  and (select row(max_watched, watch_seconds, status, completed_at, last_heartbeat)::text from public.progress where student_id = '99991' and round_id = v_round3)
                    = (select row(max_watched, watch_seconds, status, completed_at, null::timestamptz)::text from public.progress where student_id = '99991' and round_id = v_round)
                 then 'PASS' else 'FAIL' end || ' carry-over: progress copied (done stays done, clock reset)' || E'\n';
  r := r || case when (select count(*) from public.answers where student_id = '99991' and round_id = v_round3) = 5
                  and not exists (select question_id, attempt, answer, correct, points, override from public.answers where student_id = '99991' and round_id = v_round
                                  except select question_id, attempt, answer, correct, points, override from public.answers where student_id = '99991' and round_id = v_round3)
                 then 'PASS' else 'FAIL' end || ' carry-over: all 5 answer rows copied unchanged' || E'\n';
  j := public.lesson_load(s5);
  r := r || case when j -> 'progress' ->> 'status' = 'complete' and jsonb_array_length(j -> 'answered') = 3
                 then 'PASS' else 'FAIL' end || ' carry-over: load in the new round shows complete + 3 answered' || E'\n';
  e := pg_temp.err(format('select public.answer_question(%L::uuid, %L::uuid, ''1'')', s5, q_mc));
  r := r || case when e = 'P0001:bad' then 'PASS' else 'FAIL' end || ' carry-over: finished question cannot be answered again in the new round' || E'\n';
  j := public.round_login('ZZTST3', '99991', '1234567890123');
  s5 := (j ->> 'session')::uuid;
  r := r || case when s5 is not null and (select count(*) from public.answers where student_id = '99991' and round_id = v_round3) = 5
                  and (select count(*) from public.progress where student_id = '99991' and round_id = v_round3) = 1
                 then 'PASS' else 'FAIL' end || ' carry-over: second login does not copy twice' || E'\n';
  j := public.round_login('ZZTST4', '99991', '1234567890123');
  r := r || case when j ? 'session'
                  and (select row(max_watched, status)::text from public.progress where student_id = '99991' and round_id = v_round4) = row(0::numeric, 'new')::text
                  and not exists (select 1 from public.answers where round_id = v_round4)
                 then 'PASS' else 'FAIL' end || ' carry-over: nothing copied across lessons' || E'\n';
  j := public.round_login('ZZTST3', '99993', '1111111111111');
  s6 := (j ->> 'session')::uuid;
  r := r || case when s6 is not null
                  and (select max_watched from public.progress where student_id = '99993' and round_id = v_round3) = 0
                  and not exists (select 1 from public.answers where student_id = '99993' and round_id = v_round3)
                 then 'PASS' else 'FAIL' end || ' carry-over: another student gets only their own (empty) progress' || E'\n';

  -- heartbeat grace gate at 8 s (student 99993 in round 3, max 0)
  perform public.lesson_load(s6);
  update public.progress set last_heartbeat = now() - interval '7 seconds' where student_id = '99993' and round_id = v_round3;
  j := public.heartbeat(s6, 100, 'playing');
  r := r || case when (j ->> 'max_watched')::numeric = 8.75 then 'PASS' else 'FAIL' end || ' 7 s since last beat: no +2 grace (8.75)' || E'\n';
  update public.progress set last_heartbeat = now() - interval '8 seconds' where student_id = '99993' and round_id = v_round3;
  j := public.heartbeat(s6, 100, 'playing');
  r := r || case when (j ->> 'max_watched')::numeric = 20.75 then 'PASS' else 'FAIL' end || ' 8 s since last beat: +10 +2 grace (20.75)' || E'\n';

  -- ------------------------------------------------------------ 7c. per-round-code limit
  for k in 1..100 loop
    perform public.round_login('ZZTST2', '1', '1');
  end loop;
  r := r || case when (select n from private.login_fails where key = 'code:ZZTST2') = 100
                 then 'PASS' else 'FAIL' end || ' 100 failures counted on code ZZTST2' || E'\n';
  j := public.round_login('ZZTST2', '99992', '3210987654321');
  r := r || case when j = inv and (select n from private.login_fails where key = 'code:ZZTST2') = 100
                 then 'PASS' else 'FAIL' end || ' over the code limit: correct credentials -> invalid, nothing counted' || E'\n';
  j := public.round_login('ZZTST1', '99992', '3210987654321');
  r := r || case when j ? 'session' then 'PASS' else 'FAIL' end || ' another code still works' || E'\n';
  update private.login_fails set since = now() - interval '16 minutes' where key = 'code:ZZTST2';
  j := public.round_login('ZZTST2', '99992', '3210987654321');
  r := r || case when j ? 'session' and not exists (select 1 from private.login_fails where key = 'code:ZZTST2')
                 then 'PASS' else 'FAIL' end || ' code limit ends after 15 min (row purged)' || E'\n';

  -- ------------------------------------------------------------ 7d. serialisation + code format (002c)
  -- Parallel calls cannot run inside one DO block, so serialisation is checked structurally:
  -- (1) the advisory lock is in the body before the students read and the phantom-row read,
  --     after the code-limit refusal; (2) behaviourally, the transaction-level advisory lock
  --     taken by round_login stays visible in pg_locks for the rest of this block, so we can
  --     see that a never-tried made-up id takes exactly the same lock as a real id, and that
  --     the refusal paths before the credential checks take none.
  create function pg_temp.sidlock(p text) returns boolean language sql as $f$
    select exists (select 1 from pg_locks l
                    where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
                      and l.classid = 742001 and l.objsubid = 2
                      and l.objid::bigint = (hashtext(p)::bigint + 4294967296) % 4294967296) $f$;
  v_def := pg_get_functiondef('public.round_login(text,text,text)'::regprocedure);
  r := r || case when (length(v_def) - length(replace(v_def, 'pg_advisory_xact_lock', ''))) / length('pg_advisory_xact_lock') = 1
                  and position('perform pg_advisory_xact_lock(742001, hashtext(v_sid));' in v_def) > 0
                 then 'PASS' else 'FAIL' end || ' round_login takes one advisory xact lock keyed on the sid' || E'\n';
  r := r || case when position('pg_advisory_xact_lock' in v_def) < position('from public.students s where s.student_id = v_sid for update' in v_def)
                  and position('pg_advisory_xact_lock' in v_def) < position('where f.key = v_skey for update' in v_def)
                  and position('pg_advisory_xact_lock' in v_def) < position('v_has := found' in v_def)
                 then 'PASS' else 'FAIL' end || ' lock taken before the existence lookup on both paths (real and phantom)' || E'\n';
  r := r || case when position('f.n >= 100' in v_def) < position('pg_advisory_xact_lock' in v_def)
                  and position('''^[0-9]{5}$''' in v_def) < position('pg_advisory_xact_lock' in v_def)
                 then 'PASS' else 'FAIL' end || ' code-limit refusal and the well-formed check come before the lock' || E'\n';
  r := r || case when position('''^[A-Z0-9]{6}$''' in v_def) < position('from private.login_fails' in v_def)
                 then 'PASS' else 'FAIL' end || ' code format checked before any login_fails access' || E'\n';

  insert into public.students(student_id, name, class_label, cid_hash)
    values ('99990', 'fx five', 'ม.1/1', extensions.crypt('5555555555555', extensions.gen_salt('bf', 4)));
  r := r || case when not pg_temp.sidlock('99990') and not pg_temp.sidlock('99996')
                 then 'PASS' else 'FAIL' end || ' control: no lock held yet for fresh ids 99990 (real) / 99996 (made-up)' || E'\n';
  j := public.round_login('ZZTST1', '99996', '0000000000000');
  r := r || case when j = inv and pg_temp.sidlock('99996') then 'PASS' else 'FAIL' end
         || ' never-tried made-up id takes the sid lock (serialised like a real id)' || E'\n';
  j := public.round_login('ZZTST1', '99990', '0000000000000');
  r := r || case when j = inv and pg_temp.sidlock('99990') then 'PASS' else 'FAIL' end
         || ' real id takes the same sid lock' || E'\n';
  insert into private.login_fails(key, n, since) values ('code:ZZTST2', 100, now())
    on conflict (key) do update set n = 100, since = now();
  j := public.round_login('ZZTST2', '99989', '1234567890123');
  r := r || case when j = inv and not pg_temp.sidlock('99989') then 'PASS' else 'FAIL' end
         || ' code-limit refusal takes no sid lock' || E'\n';
  update public.rounds set closed = true, opens_at = now() - interval '5 hours', closes_at = now() - interval '4 hours' where id = v_round4;
  j := public.round_login('ZZTST4', '99986', '1234567890123');
  r := r || case when j = '{"error":"closed"}'::jsonb and not pg_temp.sidlock('99986') then 'PASS' else 'FAIL' end
         || ' closed-round refusal after the grace takes no sid lock' || E'\n';

  v_rows := (select count(*) from private.login_fails);
  foreach t in array array['ab', 'ZZTST12', 'ZZ-ST1', 'ZZTST' || chr(8203), '<script>', repeat('X', 40), ''] loop
    j := public.round_login(t, '99985', '1234567890123');
    r := r || case when j = inv and (select count(*) from private.login_fails) = v_rows and not pg_temp.sidlock('99985')
                   then 'PASS' else 'FAIL' end || ' malformed code "' || left(t, 12) || '" -> invalid, no login_fails row, no lock' || E'\n';
  end loop;
  j := public.round_login(' zzzz99 ', '99985', '1234567890123');
  r := r || case when j = inv and (select n from private.login_fails where key = 'code:ZZZZ99') = 1
                 then 'PASS' else 'FAIL' end || ' format-valid unknown code (lower case, padded) still counts against its key' || E'\n';
  r := r || case when exists (select 1 from pg_indexes where schemaname = 'private' and tablename = 'login_fails'
                               and indexdef like '%(since)%')
                 then 'PASS' else 'FAIL' end || ' private.login_fails has an index on since (purge is a range scan)' || E'\n';

  -- ------------------------------------------------------------ 8. privileges
  select array_agg(p.proname::text order by p.proname) into fns
    from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.prokind in ('f','p') and has_function_privilege('anon', p.oid, 'execute');
  r := r || case when fns = array['answer_question','heartbeat','lesson_load','round_login']
                 then 'PASS' else 'FAIL' end || ' anon executes exactly the four student RPCs in public: ' || coalesce(array_to_string(fns, ','), '-') || E'\n';
  select array_agg(p.proname::text order by p.proname) into fns
    from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.prokind in ('f','p') and has_function_privilege('authenticated', p.oid, 'execute');
  r := r || case when fns = array['answer_override','answer_question','heartbeat','lesson_load','round_close','round_login','round_open','round_results','student_import','student_unlock']
                 then 'PASS' else 'FAIL' end || ' authenticated executes the four student RPCs + the six owner RPCs (003) in public: ' || coalesce(array_to_string(fns, ','), '-') || E'\n';
  select array_agg(p.proname::text order by p.proname) into fns
    from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'private' and (has_function_privilege('anon', p.oid, 'execute')
         or (has_function_privilege('authenticated', p.oid, 'execute') and p.proname <> 'is_owner'));
  r := r || case when fns is null then 'PASS' else 'FAIL' end || ' no private helper executable by anon / authenticated: ' || coalesce(array_to_string(fns, ','), '-') || E'\n';
  select array_agg(p.proname::text order by p.proname) into fns
    from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname in ('public','private') and p.prokind = 'f'
     and not (p.prosecdef and 'search_path=""' = any (p.proconfig));
  r := r || case when fns is null then 'PASS' else 'FAIL' end || ' every public/private function is definer with search_path '''': ' || coalesce(array_to_string(fns, ','), '-') || E'\n';
  r := r || case when not has_table_privilege('anon', 'private.replaced_tokens', 'select,insert,update,delete')
                  and not has_table_privilege('authenticated', 'private.replaced_tokens', 'select,insert,update,delete')
                  and (select relrowsecurity from pg_class where oid = 'private.replaced_tokens'::regclass)
                 then 'PASS' else 'FAIL' end || ' private.replaced_tokens: RLS on, no API rights' || E'\n';
  r := r || case when not has_table_privilege('anon', 'private.login_fails', 'select,insert,update,delete')
                  and not has_table_privilege('authenticated', 'private.login_fails', 'select,insert,update,delete')
                  and (select relrowsecurity from pg_class where oid = 'private.login_fails'::regclass)
                 then 'PASS' else 'FAIL' end || ' private.login_fails: RLS on, no API rights' || E'\n';
  set local role anon;
  e := pg_temp.err('select count(*) from public.sessions');
  reset role;
  r := r || case when e like '42501:%' then 'PASS' else 'FAIL' end || ' anon still cannot read sessions directly' || E'\n';

  r := r || (select count(*) from regexp_matches(r, '(^|\n)PASS', 'g')) || ' PASS' || E'\n'
         || (select count(*) from regexp_matches(r, '(^|\n)FAIL', 'g')) || ' FAIL';
  raise exception 'ROLLED BACK — %', E'\n' || r;
end $$;
