-- 003_owner_rpcs check: one block, collects PASS/FAIL, ends with a deliberate rollback.
-- The error text carries the report; nothing persists (fixtures, temporary auth users and the
-- temporary owner row 'owner@test.invalid' included). It never depends on, and never touches,
-- the real public.owner row: the owner is impersonated through a temporary confirmed auth user.
-- It also works with a real roster / real rounds in the tables: counts are taken against a snapshot
-- made right after the fixtures (v_st0, v_rd0) or scoped to fixture ids. Fixture student ids that are
-- written (10001-10300 for the timed import, 66001-66005, 77777, 88001-88008) and round code ZZOWN0 must not be
-- real ones: the first line checks that, so a clash shows as one clear FAIL.
do $$
declare
  r text := '';
  v_oc constant text := '{"sub":"a0000000-0000-0000-0000-000000000001","email":"owner@test.invalid","role":"authenticated"}';
  v_nc constant text := '{"sub":"a0000000-0000-0000-0000-000000000002","email":"other@test.invalid","role":"authenticated"}';
  v_owner0 int;
  v_st0 int; v_rd0 int; -- students / rounds right after the fixtures (real data included)
  v_lesson uuid; v_lesson2 uuid; v_lesson3 uuid; v_round0 uuid; v_resr uuid;
  q_mc uuid; q_tf uuid; q_short uuid; q_l2 uuid; q_l3 uuid;
  j jsonb; j2 jsonb; e text; t text; k int;
  v_code text; v_code2 text; v_rid uuid; v_big jsonb; v_t0 timestamptz; v_ms numeric;
  codes text[] := '{}';
  fns text[] := array['public.student_import(jsonb,boolean)', 'public.student_unlock(text)', 'public.round_open(uuid,int)',
                      'public.round_close(uuid)', 'public.round_results(uuid,text)', 'public.answer_override(uuid,text,uuid,boolean)'];
  sg text;
  wp int[];
  tok uuid;
  inv jsonb := '{"error":"invalid"}';
begin
  create function pg_temp.err(q text) returns text language plpgsql as $f$
  begin execute q; return 'ok'; exception when others then return sqlstate || ':' || sqlerrm; end $f$;
  grant execute on function pg_temp.err(text) to anon, authenticated;
  create function pg_temp.ln(ok boolean, msg text) returns text language sql as
    $f$ select case when coalesce(ok, false) then 'PASS ' else 'FAIL ' end || msg || E'\n' $f$;
  grant execute on function pg_temp.ln(boolean, text) to anon, authenticated;

  select count(*) into v_owner0 from public.owner where email <> 'owner@test.invalid';

  -- ------------------------------------------------------------ fixtures (made-up)
  insert into auth.users(id, email, email_confirmed_at) values
    ('a0000000-0000-0000-0000-000000000001', 'owner@test.invalid', now()),
    ('a0000000-0000-0000-0000-000000000002', 'other@test.invalid', now());
  insert into public.owner(email) values ('owner@test.invalid');
  insert into public.lessons(title, youtube_id, duration) values ('fx-l1', 'abcdefghijk', 600) returning id into v_lesson;
  insert into public.lessons(title, youtube_id, duration) values ('fx-l2', 'bbcdefghijk', 100) returning id into v_lesson2;
  insert into public.lessons(title, youtube_id, duration) values ('fx-l3', 'cbcdefghijk', 10) returning id into v_lesson3;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points)
    values (v_lesson, 20, 'mc', 'pick one', '["a","b","c"]', '1', 2) returning id into q_mc;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points)
    values (v_lesson, 40, 'tf', 'true or false', null, 'true', 1) returning id into q_tf;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points)
    values (v_lesson, 60, 'short', 'what star', null, '["sun"]', 2) returning id into q_short;
  insert into public.rounds(lesson_id, code, opens_at, closes_at)
    values (v_lesson, 'ZZOWN0', now() - interval '1 minute', now() + interval '1 hour') returning id into v_round0;
  select count(*) into v_st0 from public.students;
  select count(*) into v_rd0 from public.rounds;
  r := r || pg_temp.ln(not exists (select 1 from public.students where student_id between '10001' and '10300'
                                     or student_id between '66001' and '66005' or student_id = '77777'
                                     or student_id between '88001' and '88008')
                       and (select count(*) from public.rounds where code = 'ZZOWN0') = 1,
                       'fixture student ids and round code are not used by real data (' || v_st0 || ' students, ' || v_rd0 || ' rounds now)');

  -- ------------------------------------------------------------ 1. grants / definer
  foreach sg in array fns loop
    r := r || pg_temp.ln(not has_function_privilege('anon', sg, 'execute') and has_function_privilege('authenticated', sg, 'execute'),
                         'grants exact: ' || sg || ' executable by authenticated, not anon');
    r := r || pg_temp.ln(exists (select 1 from pg_proc p where p.oid = sg::regprocedure and p.prosecdef
                                   and 'search_path=""' = any (p.proconfig)),
                         'definer + search_path empty: ' || sg);
  end loop;
  r := r || pg_temp.ln((select count(*) from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
                        where ns.nspname = 'private' and p.proname in ('question_time_ok', 'lesson_duration_ok')
                          and p.prosecdef and 'search_path=""' = any (p.proconfig)
                          and not has_function_privilege('anon', p.oid, 'execute')
                          and not has_function_privilege('authenticated', p.oid, 'execute')) = 2,
                       'trigger functions: definer, search_path empty, not executable by API roles');

  -- ------------------------------------------------------------ 2. non-owner refused (all six), anon cannot call
  perform set_config('request.jwt.claims', v_nc, true);
  set local role authenticated;
  foreach t in array array[
    $q$select public.student_import('[{"sid":"88001","name":"x","class":"","cid":"1111111111111"}]'::jsonb)$q$,
    $q$select public.student_import('[{"sid":"88001","name":"x","class":"","cid":"1111111111111"}]'::jsonb, true)$q$,
    $q$select public.student_unlock('88001')$q$,
    format('select public.round_open(%L::uuid, 10)', v_lesson),
    format('select public.round_close(%L::uuid)', v_round0),
    format('select public.round_results(%L::uuid)', v_round0),
    format('select public.round_results(%L::uuid, %L)', v_round0, 'x'),
    format('select public.answer_override(%L::uuid, ''88001'', %L::uuid, true)', v_round0, q_short)
  ] loop
    e := pg_temp.err(t);
    r := r || pg_temp.ln(e = '42501:forbidden', 'non-owner refused with 42501 forbidden: ' || left(t, 60) || ' -> ' || e);
  end loop;
  reset role;
  r := r || pg_temp.ln((select closed from public.rounds where id = v_round0) = false
                       and (select count(*) from public.rounds) = v_rd0
                       and (select count(*) from public.students) = v_st0,
                       'non-owner calls changed nothing (round still open, no new round, no student)');

  set local role anon;
  foreach t in array array[
    $q$select public.student_import('[]'::jsonb)$q$,
    $q$select public.student_unlock('88001')$q$,
    format('select public.round_open(%L::uuid, 10)', v_lesson),
    format('select public.round_close(%L::uuid)', v_round0),
    format('select public.round_results(%L::uuid)', v_round0),
    format('select public.answer_override(%L::uuid, ''88001'', %L::uuid, true)', v_round0, q_short)
  ] loop
    e := pg_temp.err(t);
    r := r || pg_temp.ln(e like '42501:%', 'anon cannot execute: ' || left(t, 60) || ' -> ' || left(e, 50));
  end loop;
  reset role;

  -- ------------------------------------------------------------ 3. student_import: bad file imports nothing
  perform set_config('request.jwt.claims', v_oc, true);
  set local role authenticated;
  j := public.student_import(jsonb_build_array(
    jsonb_build_object('sid', '88001', 'name', 'fx ok', 'class', 'ม.9/1', 'cid', '1111111111111'),                -- 1 valid (first!)
    jsonb_build_object('sid', '8802',  'name', 'fx', 'class', '', 'cid', '1111111111111'),                         -- 2 sid
    jsonb_build_object('sid', '88003', 'name', 'fx', 'class', '', 'cid', '123'),                                   -- 3 cid
    jsonb_build_object('sid', '88001', 'name', 'dup', 'class', '', 'cid', '1111111111111'),                        -- 4 duplicate
    jsonb_build_object('sid', '88005', 'name', '', 'class', '', 'cid', '1111111111111'),                           -- 5 name
    jsonb_build_object('sid', '88006', 'name', 'n', 'class', repeat('x', 41), 'cid', '1111111111111'),             -- 6 class
    to_jsonb('not an object'::text),                                                                               -- 7 sid
    jsonb_build_object('sid', '88008', 'name', repeat('ก', 121), 'class', '', 'cid', '1111111111111')              -- 8 name
  ));
  reset role;
  r := r || pg_temp.ln(j -> 'bad' = jsonb_build_array(
         jsonb_build_object('row', 2, 'reason', 'sid'), jsonb_build_object('row', 3, 'reason', 'cid'),
         jsonb_build_object('row', 4, 'reason', 'duplicate'), jsonb_build_object('row', 5, 'reason', 'name'),
         jsonb_build_object('row', 6, 'reason', 'class'), jsonb_build_object('row', 7, 'reason', 'sid'),
         jsonb_build_object('row', 8, 'reason', 'name')) and not (j ? 'imported'),
       'bad file: every bad row listed with its 1-based row and reason, no "imported": ' || j::text);
  r := r || pg_temp.ln((select count(*) from public.students) = v_st0 and not exists (select 1 from public.students where student_id = '88001'),
                       'bad file: nothing imported, also not the valid row 1');
  r := r || pg_temp.ln(j::text not like '%1111111111111%' and j::text not like '%fx%' and j::text not like '%88%',
                       'bad file answer carries no row contents (no id, name or national id)');
  set local role authenticated;
  j2 := public.student_import(jsonb_build_array(
    jsonb_build_object('sid', '88001', 'name', 'fx ok', 'class', 'ม.9/1', 'cid', '1111111111111'),
    jsonb_build_object('sid', '88002', 'name', 'fx ok', 'class', 'ม.9/1', 'cid', '12345')), true);
  reset role;
  r := r || pg_temp.ln(j2 = '{"bad":[{"row":2,"reason":"cid"}]}'::jsonb, 'dry run reports bad rows too: ' || j2::text);

  -- argument shape
  set local role authenticated;
  foreach t in array array[$q$select public.student_import(null)$q$, $q$select public.student_import('[]'::jsonb)$q$,
                           $q$select public.student_import('{"a":1}'::jsonb)$q$, $q$select public.student_import('"x"'::jsonb)$q$] loop
    e := pg_temp.err(t);
    r := r || pg_temp.ln(e = 'P0001:bad', 'import refuses null / empty / non-array: ' || t || ' -> ' || e);
  end loop;
  reset role;

  -- size limits: dry <= 2000, real <= 300 (bcrypt cost 8 = ~15 ms/row vs the 8 s API timeout)
  select jsonb_agg(jsonb_build_object('sid', lpad(g::text, 5, '0'), 'name', 'fx n' || g, 'class', 'ม.8/1',
                                      'cid', (1000000000000 + g)::text)) into v_big from generate_series(1, 2001) g;
  set local role authenticated;
  e := pg_temp.err(format('select public.student_import(%L::jsonb, true)', v_big));
  r := r || pg_temp.ln(e = 'P0001:bad', 'dry run refuses 2001 rows -> ' || e);
  select jsonb_agg(x) into v_big from (select x from jsonb_array_elements(v_big) with ordinality a(x, i) where i <= 2000) z;
  j := public.student_import(v_big, true);
  r := r || pg_temp.ln(j = '{"valid":2000}'::jsonb, 'dry run accepts 2000 rows and writes nothing: ' || j::text);
  e := pg_temp.err(format('select public.student_import(%L::jsonb)', v_big));
  r := r || pg_temp.ln(e = 'P0001:bad', 'real import refuses more than 300 rows per call -> ' || e);
  reset role;
  r := r || pg_temp.ln((select count(*) from public.students) = v_st0, 'dry runs wrote no student');

  -- 300 rows really imported, timed (must stay clearly under the 8 s API timeout)
  select jsonb_agg(jsonb_build_object('sid', lpad(g::text, 5, '0'), 'name', 'fx n' || g, 'class', 'ม.8/1',
                                      'cid', (1000000000000 + g)::text)) into v_big from generate_series(10001, 10300) g;
  perform set_config('request.jwt.claims', v_oc, true);
  set local role authenticated;
  v_t0 := clock_timestamp();
  j := public.student_import(v_big);
  v_ms := extract(epoch from clock_timestamp() - v_t0) * 1000;
  reset role;
  r := r || pg_temp.ln(j = '{"imported":300}'::jsonb and v_ms < 7000, '300-row import returns imported and takes ' || round(v_ms) || ' ms (< 7000)');
  delete from public.students where student_id between '10001' and '10300' and class_label = 'ม.8/1';

  -- ------------------------------------------------------------ 4. good import
  set local role authenticated;
  j := public.student_import(jsonb_build_array(
    jsonb_build_object('sid', '88001', 'name', 'fx ok', 'class', 'ม.9/1', 'cid', '1-1111-11111-11-1'),
    jsonb_build_object('sid', '๘๘๐๐๒', 'name', ' fx thai ', 'class', 'ม.9/1', 'cid', '๓ ๒๑๐๙ ๘๗๖๕๔ ๓๒ ๑'),
    jsonb_build_object('sid', '88003', 'name', 'fx three', 'class', '', 'cid', '2222222222222')));
  reset role;
  r := r || pg_temp.ln(j = '{"imported":3}'::jsonb, 'good import returns {"imported":3}: ' || j::text);
  r := r || pg_temp.ln(j::text not like '%2222222222222%' and j::text not like '%cid%', 'import answer carries no national id');
  r := r || pg_temp.ln((select count(*) from public.students) = v_st0 + 3
                       and exists (select 1 from public.students where student_id = '88002' and name = 'fx thai' and class_label = 'ม.9/1'),
                       'Thai-digit sid stored as ASCII, name trimmed');
  r := r || pg_temp.ln(not exists (select 1 from public.students where cid_hash not like '$2%' or substring(cid_hash from 5 for 2) <> '08'
                                    or cid_hash like '%1111111111111%' or cid_hash like '%3210987654321%' or cid_hash like '%2222222222222%'),
                       'stored hash is bcrypt ($2…) with cost exactly 08 and holds no plaintext');
  r := r || pg_temp.ln((select count(*) from public.students s where extensions.crypt(
                          case s.student_id when '88001' then '1111111111111' when '88002' then '3210987654321' else '2222222222222' end,
                          s.cid_hash) = s.cid_hash and s.student_id in ('88001', '88002', '88003')) = 3,
                       'each hash verifies against the normalised national id (dashes / spaces / Thai digits removed)');

  -- re-import resets fails / lock and updates the row; dry run changes nothing
  update public.students set fails = 3, locked_until = now() + interval '10 minutes' where student_id = '88003';
  insert into private.login_fails(key, n, since) values ('sid:88003', 5, now());
  set local role authenticated;
  j2 := public.student_import(jsonb_build_array(
    jsonb_build_object('sid', '88003', 'name', 'zzz dry', 'class', '', 'cid', '2222222222222')), true);
  reset role;
  r := r || pg_temp.ln(j2 = '{"valid":1}'::jsonb and (select name from public.students where student_id = '88003') = 'fx three'
                       and (select fails from public.students where student_id = '88003') = 3, 'dry run writes nothing (name and fails unchanged)');
  set local role authenticated;
  j2 := public.student_import(jsonb_build_array(
    jsonb_build_object('sid', '88003', 'name', 'fx renamed', 'class', 'ม.9/3', 'cid', '2222222222222')));
  reset role;
  r := r || pg_temp.ln(j2 = '{"imported":1}'::jsonb and (select (name, class_label, fails, locked_until is null) from public.students where student_id = '88003')
                         = row('fx renamed'::text, 'ม.9/3'::text, 0, true)
                       and not exists (select 1 from private.login_fails where key = 'sid:88003'),
                       're-import upserts, resets fails to 0, clears the lock and the made-up-id counter');

  -- ------------------------------------------------------------ 5. round_open
  perform set_config('request.jwt.claims', v_oc, true);
  set local role authenticated;
  j := public.round_open(v_lesson, 30);
  reset role;
  v_code := j ->> 'code'; v_rid := (j ->> 'id')::uuid;
  r := r || pg_temp.ln(v_code ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$' and (j ->> 'closes_at')::timestamptz = now() + interval '30 minutes'
                       and exists (select 1 from public.rounds where id = v_rid and code = v_code and lesson_id = v_lesson
                                     and opens_at = now() and closes_at = now() + interval '30 minutes' and not closed),
                       'round_open: code ' || v_code || ' has 6 chars of the 31-char alphabet; round row opens now, closes in 30 min');
  set local role authenticated;
  for k in 1..200 loop
    codes := codes || (public.round_open(v_lesson, 10) ->> 'code');
  end loop;
  reset role;
  r := r || pg_temp.ln((select count(distinct c) from unnest(codes) c) = 200
                       and not exists (select 1 from unnest(codes) c where c !~ '^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$' or c = v_code),
                       '200 more round_open calls: all codes well-formed and distinct (also from the first)');
  r := r || pg_temp.ln((select count(distinct ch) from (select regexp_split_to_table(array_to_string(codes, ''), '') ch) z) = 31,
                       'all 31 alphabet characters occur over 200 codes (no character is unreachable)');
  set local role authenticated;
  foreach t in array array[
    format('select public.round_open(%L::uuid, 4)', v_lesson), format('select public.round_open(%L::uuid, 10081)', v_lesson),
    format('select public.round_open(%L::uuid, null)', v_lesson), format('select public.round_open(%L::uuid, 10)', gen_random_uuid()),
    'select public.round_open(null, 10)'] loop
    e := pg_temp.err(t);
    r := r || pg_temp.ln(e = 'P0001:bad', 'round_open refuses: ' || regexp_replace(t, '[0-9a-f-]{36}', '<id>') || ' -> ' || e);
  end loop;
  j := public.round_open(v_lesson, 5);
  j2 := public.round_open(v_lesson, 10080);
  reset role;
  r := r || pg_temp.ln((j ->> 'closes_at')::timestamptz = now() + interval '5 minutes'
                       and (j2 ->> 'closes_at')::timestamptz = now() + interval '10080 minutes', 'round_open accepts 5 and 10080 minutes');

  -- ------------------------------------------------------------ 6. Thai digits log in through the real round_login
  set local role anon;
  j := public.round_login(lower(v_code), '๘๘๐๐๒', '3-2109-87654-32-1');
  j2 := public.round_login(v_code, '88001', ' ๑ ๑๑๑๑ ๑๑๑๑๑ ๑๑ ๑ ');
  reset role;
  r := r || pg_temp.ln(j ->> 'session' is not null and j ->> 'student' = 'fx thai', 'imported Thai-digit sid + dashed ascii cid logs in (lower-case round code)');
  r := r || pg_temp.ln(j2 ->> 'session' is not null and j2 ->> 'student' = 'fx ok', 'imported id logs in with a Thai-digit spaced national id');

  -- ------------------------------------------------------------ 7. student_unlock
  for k in 1..5 loop
    perform public.round_login(v_code, '88003', '9999999999999');
  end loop;
  j := public.round_login(v_code, '88003', '2222222222222');
  r := r || pg_temp.ln(j = '{"error":"locked"}'::jsonb and (select locked_until from public.students where student_id = '88003') > now(),
                       'student locked after 5 wrong: even the right national id gives locked');
  set local role authenticated;
  perform public.student_unlock('88003');
  reset role;
  r := r || pg_temp.ln((select (fails, locked_until is null) from public.students where student_id = '88003') = row(0, true), 'student_unlock clears fails and the lock');
  j := public.round_login(v_code, '88003', '2222222222222');
  tok := (j ->> 'session')::uuid;
  r := r || pg_temp.ln(tok is not null and exists (select 1 from public.sessions where token = tok), 'after unlock the right national id logs in');
  set local role authenticated;
  perform public.student_unlock('๘๘๐๐๓');
  reset role;
  r := r || pg_temp.ln(not exists (select 1 from public.sessions where student_id = '88003'), 'student_unlock ends the student session (Thai-digit sid accepted)');
  for k in 1..5 loop
    perform public.round_login(v_code, '77777', '9999999999999');
  end loop;
  r := r || pg_temp.ln((select n from private.login_fails where key = 'sid:77777') = 5
                       and public.round_login(v_code, '77777', '9999999999999') = '{"error":"locked"}'::jsonb,
                       'a made-up id gets locked like a real one (phantom key sid:77777, n=5)');
  set local role authenticated;
  perform public.student_unlock('77777');
  e := pg_temp.err($q$select public.student_unlock('123')$q$);
  reset role;
  r := r || pg_temp.ln(not exists (select 1 from private.login_fails where key = 'sid:77777')
                       and public.round_login(v_code, '77777', '9999999999999') = inv,
                       'student_unlock deletes the phantom key: the made-up id answers invalid again');
  r := r || pg_temp.ln(e = 'P0001:bad', 'student_unlock refuses a malformed id -> ' || e);

  -- ------------------------------------------------------------ 8. round_close
  set local role authenticated;
  j := public.round_open(v_lesson, 60);
  reset role;
  v_code2 := j ->> 'code'; v_rid := (j ->> 'id')::uuid;
  j := public.round_login(v_code2, '88001', '1111111111111');
  tok := (j ->> 'session')::uuid;
  set local role authenticated;
  perform public.round_close(v_rid);
  e := pg_temp.err(format('select public.round_close(%L::uuid)', gen_random_uuid()));
  reset role;
  r := r || pg_temp.ln(e = 'P0001:bad', 'round_close of an unknown round -> ' || e);
  r := r || pg_temp.ln((select closed from public.rounds where id = v_rid) and (select closes_at from public.rounds where id = v_rid) <= now() + interval '1 second',
                       'round_close sets closed and pulls closes_at back to now');
  r := r || pg_temp.ln(public.round_login(v_code2, '88002', '3210987654321') = '{"error":"closed"}'::jsonb, 'after round_close nobody can log in (closed)');
  r := r || pg_temp.ln(exists (select 1 from public.sessions where token = tok), 'round_close leaves existing session rows alone');
  j := public.heartbeat(tok, 3, 'paused');
  r := r || pg_temp.ln(j ? 'max_watched', 'the open session still works inside the 3 h grace window');
  set local role authenticated;
  perform public.round_close(v_rid);
  reset role;
  r := r || pg_temp.ln(true, 'round_close twice is fine (idempotent)');

  -- ------------------------------------------------------------ 9. round_results + answer_override
  insert into public.rounds(lesson_id, code, opens_at, closes_at)
    values (v_lesson, 'ZZRES1', now() - interval '1 minute', now() + interval '1 hour') returning id into v_resr;
  insert into public.students(student_id, name, class_label, cid_hash)
    select x.id, 'fx ' || x.id, x.cls, extensions.crypt('1234567890123', extensions.gen_salt('bf', 4))
      from (values ('66001', 'ม.7/1'), ('66002', 'ม.7/2'), ('66003', 'ม.7/1'), ('66004', 'ม.7/1'), ('66005', 'ม.7/1')) x(id, cls);
  -- A 66001: 300 s watched; mc right first time (2), tf right on the 2nd try (0.5), short unanswered -> 2.5 / 5 = 50 %
  insert into public.progress(student_id, round_id, max_watched, status) values ('66001', v_resr, 300, 'watching');
  insert into public.answers(student_id, round_id, question_id, attempt, answer, correct, points) values
    ('66001', v_resr, q_mc, 1, '1', true, 2), ('66001', v_resr, q_tf, 1, 'false', false, 0), ('66001', v_resr, q_tf, 2, 'true', true, 0.5);
  -- C 66003: done; mc wrong twice, tf right (1), short right (2) -> 3 / 5 = 60 %
  insert into public.progress(student_id, round_id, max_watched, status, completed_at) values ('66003', v_resr, 600, 'done', now());
  insert into public.answers(student_id, round_id, question_id, attempt, answer, correct, points) values
    ('66003', v_resr, q_mc, 1, '0', false, 0), ('66003', v_resr, q_mc, 2, '2', false, 0),
    ('66003', v_resr, q_tf, 1, 'true', true, 1), ('66003', v_resr, q_short, 1, 'sun', true, 2);
  -- D 66004: everything finished, short wrong twice, status still 'watching' -> 3 / 5 = 60 %
  insert into public.progress(student_id, round_id, max_watched, status) values ('66004', v_resr, 600, 'watching');
  insert into public.answers(student_id, round_id, question_id, attempt, answer, correct, points) values
    ('66004', v_resr, q_mc, 1, '1', true, 2), ('66004', v_resr, q_tf, 1, 'true', true, 1),
    ('66004', v_resr, q_short, 1, 'moon', false, 0), ('66004', v_resr, q_short, 2, 'star', false, 0);
  -- E 66005: mc + tf right, short wrong once (still open), watched to the end
  insert into public.progress(student_id, round_id, max_watched, status) values ('66005', v_resr, 600, 'watching');
  insert into public.answers(student_id, round_id, question_id, attempt, answer, correct, points) values
    ('66005', v_resr, q_mc, 1, '1', true, 2), ('66005', v_resr, q_tf, 1, 'true', true, 1), ('66005', v_resr, q_short, 1, 'moon', false, 0);
  -- B 66002: no progress row at all

  set local role authenticated;
  j := public.round_results(v_resr);
  j2 := public.round_results(v_resr, 'ม.7/2');
  reset role;
  r := r || pg_temp.ln((select count(*) from jsonb_array_elements(j -> 'students') el
                         where (select array_agg(kk order by kk) from jsonb_object_keys(el) kk)
                               = array['class', 'completed_at', 'name', 'percent_watched', 'score_percent', 'sid', 'status']) = (select count(*) from public.students)
                       and jsonb_array_length(j -> 'students') = (select count(*) from public.students)
                       and (select count(*) from jsonb_array_elements(j -> 'questions') el
                             where (select array_agg(kk order by kk) from jsonb_object_keys(el) kk) = array['at_second', 'id', 'text', 'wrong_percent']) = 3,
                       'round_results shape: every roster student with the 7 documented keys, 3 questions with id / text / at_second / wrong_percent');
  r := r || pg_temp.ln(j::text !~* 'cid' and j::text !~ '\$2' and j::text !~* 'accepted' and j::text !~* 'options',
                       'round_results never carries cid / hash / accepted answers');
  select el into j2 from jsonb_array_elements(j -> 'students') el where el ->> 'sid' = '66001';
  r := r || pg_temp.ln(j2 ->> 'percent_watched' = '50' and j2 ->> 'score_percent' = '50' and j2 ->> 'status' = 'watching' and j2 ->> 'name' = 'fx 66001'
                       and j2 -> 'completed_at' = 'null'::jsonb, 'maths: 300 of 600 s = 50 %, (2 + 0.5) / 5 points = 50 %: ' || j2::text);
  select el into j2 from jsonb_array_elements(j -> 'students') el where el ->> 'sid' = '66002';
  r := r || pg_temp.ln(j2 ->> 'status' = 'new' and j2 ->> 'percent_watched' = '0' and j2 ->> 'score_percent' = '0', 'student without progress -> status new, 0 / 0: ' || j2::text);
  select el into j2 from jsonb_array_elements(j -> 'students') el where el ->> 'sid' = '66003';
  r := r || pg_temp.ln(j2 ->> 'percent_watched' = '100' and j2 ->> 'score_percent' = '60' and j2 ->> 'status' = 'done' and j2 ->> 'completed_at' is not null,
                       'done student: 100 % watched, 3 / 5 points = 60 %, completed_at set');
  select array_agg((el ->> 'wrong_percent')::int order by (el ->> 'at_second')::int) into wp from jsonb_array_elements(j -> 'questions') el;
  r := r || pg_temp.ln(wp = array[25, 25, 67], 'wrong_percent by first attempt over students who answered: mc 1/4, tf 1/4, short 2/3 = ' || array_to_string(wp, ','));
  set local role authenticated;
  j2 := public.round_results(v_resr, 'ม.7/2');
  reset role;
  r := r || pg_temp.ln(jsonb_array_length(j2 -> 'students') = 1 and j2 -> 'students' -> 0 ->> 'sid' = '66002'
                       and not exists (select 1 from jsonb_array_elements(j2 -> 'questions') el where el ->> 'wrong_percent' <> '0'),
                       'class filter: only that class, wrong_percent 0 when nobody of it answered');
  set local role authenticated;
  e := pg_temp.err(format('select public.round_results(%L::uuid)', gen_random_uuid()));
  reset role;
  r := r || pg_temp.ln(e = 'P0001:bad', 'round_results of an unknown round -> ' || e);

  -- override
  set local role authenticated;
  perform public.answer_override(v_resr, '66004', q_short, true);
  reset role;
  r := r || pg_temp.ln((select (attempt, correct, override, points) from public.answers where student_id = '66004' and question_id = q_short and round_id = v_resr and attempt = 2)
                         = row(2, true, true, 2::numeric)
                       and (select (correct, points) from public.answers where student_id = '66004' and question_id = q_short and round_id = v_resr and attempt = 1) = row(false, 0::numeric),
                       'override true: latest attempt becomes correct + override, full question points; attempt 1 untouched');
  r := r || pg_temp.ln((select status = 'done' and completed_at is not null from public.progress where student_id = '66004' and round_id = v_resr),
                       'override re-runs the completion refresh: status watching -> done');
  set local role authenticated;
  select el into j2 from jsonb_array_elements(public.round_results(v_resr) -> 'students') el where el ->> 'sid' = '66004';
  reset role;
  r := r || pg_temp.ln(j2 ->> 'score_percent' = '100', 'override true moves the score 60 % -> 100 %: ' || (j2 ->> 'score_percent'));
  set local role authenticated;
  perform public.answer_override(v_resr, '66004', q_short, false);
  select el into j2 from jsonb_array_elements(public.round_results(v_resr) -> 'students') el where el ->> 'sid' = '66004';
  reset role;
  r := r || pg_temp.ln(j2 ->> 'score_percent' = '60' and (select (correct, points, override) from public.answers where student_id = '66004' and question_id = q_short and round_id = v_resr and attempt = 2) = row(false, 0::numeric, true),
                       'override false: score back to 60 %, row marked override');
  set local role authenticated;
  perform public.answer_override(v_resr, '๖๖๐๐๕', q_short, true);   -- Thai digits; attempt 1 only, was still open
  reset role;
  r := r || pg_temp.ln((select status = 'done' from public.progress where student_id = '66005' and round_id = v_resr)
                       and (select (attempt, correct, points) from public.answers where student_id = '66005' and question_id = q_short and round_id = v_resr) = row(1, true, 2::numeric),
                       'override on a still-open question finishes it and completes the student');
  set local role authenticated;
  foreach t in array array[
    format('select public.answer_override(%L::uuid, ''66004'', %L::uuid, true)', v_resr, q_mc),
    format('select public.answer_override(%L::uuid, ''66004'', %L::uuid, true)', v_resr, q_tf),
    format('select public.answer_override(%L::uuid, ''66002'', %L::uuid, true)', v_resr, q_short),
    format('select public.answer_override(%L::uuid, ''66004'', %L::uuid, true)', gen_random_uuid(), q_short),
    format('select public.answer_override(%L::uuid, ''66004'', %L::uuid, true)', v_resr, gen_random_uuid()),
    format('select public.answer_override(%L::uuid, ''66004'', %L::uuid, null)', v_resr, q_short),
    format('select public.answer_override(%L::uuid, ''6604'', %L::uuid, true)', v_resr, q_short),
    format('select public.answer_override(null, ''66004'', %L::uuid, true)', q_short)
  ] loop
    e := pg_temp.err(t);
    r := r || pg_temp.ln(e = 'P0001:bad', 'answer_override refuses: ' || regexp_replace(left(t, 110), '[0-9a-f-]{36}', '<id>', 'g') || ' -> ' || e);
  end loop;
  reset role;
  r := r || pg_temp.ln((select count(*) from public.answers where override and round_id = v_resr) = 2, 'refused overrides changed no answer (only the 2 valid overrides are marked)');

  -- ------------------------------------------------------------ 10. question time guard
  -- (004b, final review I-1) a question may sit at most AT the stored end (was end + 2)
  perform set_config('request.jwt.claims', v_oc, true);
  set local role authenticated;
  e := pg_temp.err(format('insert into public.questions(lesson_id, at_second, type, text, options, accepted) values (%L, 100, ''tf'', ''ok'', null, ''true'')', v_lesson2));
  r := r || pg_temp.ln(e = 'ok', 'question at the stored end (100 of 100) is accepted -> ' || e);
  e := pg_temp.err(format('insert into public.questions(lesson_id, at_second, type, text, options, accepted) values (%L, 101, ''tf'', ''late'', null, ''true'')', v_lesson2));
  r := r || pg_temp.ln(e = '23514:question_after_end', 'question after the stored end (101 of 100) is refused -> ' || e);
  reset role;
  select id into q_l2 from public.questions where lesson_id = v_lesson2 and text = 'ok';
  set local role authenticated;
  e := pg_temp.err(format('update public.questions set at_second = 200 where id = %L', q_l2));
  r := r || pg_temp.ln(e = '23514:question_after_end', 'moving a question past the end is refused -> ' || e);
  e := pg_temp.err(format('update public.questions set at_second = 50 where id = %L', q_l2));
  r := r || pg_temp.ln(e = 'ok', 'moving it earlier is fine -> ' || e);
  e := pg_temp.err(format('update public.questions set at_second = 100 where id = %L', q_l2));
  e := pg_temp.err(format('update public.lessons set duration = 99 where id = %L', v_lesson2));
  r := r || pg_temp.ln(e = '23514:question_after_end', 'lowering lessons.duration below a question''s at_second is refused -> ' || e);
  e := pg_temp.err(format('update public.lessons set duration = 100, title = ''renamed'' where id = %L', v_lesson2));
  r := r || pg_temp.ln(e = 'ok', 'a lesson update that keeps every question reachable is fine -> ' || e);
  e := pg_temp.err(format('update public.lessons set duration = 101 where id = %L', v_lesson2));
  r := r || pg_temp.ln(e = 'ok', 'raising the duration is fine -> ' || e);
  e := pg_temp.err(format('update public.questions set lesson_id = %L where id = %L', v_lesson3, q_l2));
  r := r || pg_temp.ln(e = '23514:question_after_end', 'moving a question to a shorter lesson is refused -> ' || e);
  reset role;

  -- ------------------------------------------------------------ 11. the real owner row is untouched
  r := r || pg_temp.ln((select count(*) from public.owner where email <> 'owner@test.invalid') = v_owner0,
                       'real public.owner rows untouched (' || v_owner0 || ' before and after)');

  r := r || (select count(*) from regexp_matches(r, '(^|\n)PASS', 'g')) || ' PASS' || E'\n'
         || (select count(*) from regexp_matches(r, '(^|\n)FAIL', 'g')) || ' FAIL';
  raise exception 'ROLLED BACK — %', E'\n' || r;
end $$;
