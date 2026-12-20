-- 001_rls check: one block, collects PASS/FAIL, ends with a deliberate rollback.
-- The error text carries the report; nothing persists (fixtures included).
do $$
declare
  r text := '';
  fails int := 0;
  passes int := 0;
  t text;
  n bigint;
  v_lesson uuid;
  v_round uuid;
  v_q uuid;
  v_new uuid;
  v_rc int;
  tabs text[] := array['owner','students','lessons','questions','rounds','sessions','progress','answers'];

begin
  -- helper pattern: r := r || line
  -- 1. RLS on for every public table, and the expected tables exist
  for t in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
           where s.nspname = 'public' and c.relkind in ('r','p') loop
    if (select relrowsecurity from pg_class where oid = ('public.' || quote_ident(t))::regclass) then
      passes := passes + 1; r := r || 'PASS rls on: ' || t || E'\n';
    else
      fails := fails + 1; r := r || 'FAIL rls OFF: ' || t || E'\n';
    end if;
  end loop;
  foreach t in array tabs loop
    if to_regclass('public.' || t) is null then
      fails := fails + 1; r := r || 'FAIL missing table: ' || t || E'\n';
    else
      passes := passes + 1; r := r || 'PASS table exists: ' || t || E'\n';
    end if;
  end loop;

  -- 2. privileges: anon has none anywhere; cid_hash unreadable by both API roles
  foreach t in array tabs loop
    if has_table_privilege('anon', 'public.' || t, 'select,insert,update,delete,truncate,references,trigger') then
      fails := fails + 1; r := r || 'FAIL anon has table privilege: ' || t || E'\n';
    else
      passes := passes + 1; r := r || 'PASS anon no table privilege: ' || t || E'\n';
    end if;
  end loop;
  if has_column_privilege('anon', 'public.students', 'cid_hash', 'select,insert,update,references') then
    fails := fails + 1; r := r || 'FAIL anon can touch cid_hash' || E'\n';
  else passes := passes + 1; r := r || 'PASS anon no privilege on cid_hash' || E'\n'; end if;
  if has_column_privilege('authenticated', 'public.students', 'cid_hash', 'select,insert,update,references') then
    fails := fails + 1; r := r || 'FAIL authenticated can touch cid_hash' || E'\n';
  else passes := passes + 1; r := r || 'PASS authenticated no privilege on cid_hash' || E'\n'; end if;
  if has_column_privilege('authenticated', 'public.students', 'name', 'select') then
    passes := passes + 1; r := r || 'PASS authenticated may select students.name (positive control)' || E'\n';
  else fails := fails + 1; r := r || 'FAIL authenticated cannot select students.name' || E'\n'; end if;
  foreach t in array array['owner','sessions'] loop
    if has_table_privilege('authenticated', 'public.' || t, 'select,insert,update,delete') then
      fails := fails + 1; r := r || 'FAIL authenticated has privilege on ' || t || E'\n';
    else passes := passes + 1; r := r || 'PASS authenticated no privilege on ' || t || E'\n'; end if;
  end loop;
  foreach t in array array['students','progress','answers'] loop
    if has_table_privilege('authenticated', 'public.' || t, 'insert,update,delete') then
      fails := fails + 1; r := r || 'FAIL authenticated can write ' || t || E'\n';
    else passes := passes + 1; r := r || 'PASS authenticated cannot write ' || t || E'\n'; end if;
  end loop;

  -- 3. private.is_owner / private schema
  if has_function_privilege('anon', 'private.is_owner()', 'execute') then
    fails := fails + 1; r := r || 'FAIL anon can execute private.is_owner' || E'\n';
  else passes := passes + 1; r := r || 'PASS anon cannot execute private.is_owner' || E'\n'; end if;
  if has_function_privilege('authenticated', 'private.is_owner()', 'execute') then
    passes := passes + 1; r := r || 'PASS authenticated can execute private.is_owner (policies need it)' || E'\n';
  else fails := fails + 1; r := r || 'FAIL authenticated cannot execute private.is_owner' || E'\n'; end if;
  if has_schema_privilege('anon', 'private', 'usage') then
    fails := fails + 1; r := r || 'FAIL anon has usage on schema private' || E'\n';
  else passes := passes + 1; r := r || 'PASS anon no usage on schema private' || E'\n'; end if;
  if exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
             where s.nspname = 'private' and p.proname = 'is_owner'
               and p.prosecdef and 'search_path=""' = any (p.proconfig)) then
    passes := passes + 1; r := r || 'PASS is_owner is definer with search_path ''''' || E'\n';
  else fails := fails + 1; r := r || 'FAIL is_owner not definer / search_path' || E'\n'; end if;
  -- anon may call only the four student RPCs (002_student_rpcs) in public
  if exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
             where s.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
               and p.prokind in ('f','p')
               and p.proname not in ('round_login', 'lesson_load', 'heartbeat', 'answer_question')) then
    fails := fails + 1; r := r || 'FAIL a public function other than the four student RPCs is executable by anon' || E'\n';
  else passes := passes + 1; r := r || 'PASS anon executes no public function besides the four student RPCs' || E'\n'; end if;

  -- 4. fixtures (as the migration role)
  -- a brand-new function must not be executable by anon / authenticated / public by default
  create function public.zz_fx_default() returns int language sql as 'select 1';
  create function private.zz_fx_default() returns int language sql as 'select 1';
  if has_function_privilege('anon', 'public.zz_fx_default()', 'execute')
     or has_function_privilege('authenticated', 'public.zz_fx_default()', 'execute')
     or has_function_privilege('anon', 'private.zz_fx_default()', 'execute') then
    fails := fails + 1; r := r || 'FAIL a new function is executable by anon/authenticated by default' || E'\n';
  else passes := passes + 1; r := r || 'PASS new functions are not executable by anon/authenticated by default' || E'\n'; end if;
  drop function public.zz_fx_default();
  drop function private.zz_fx_default();

  insert into public.owner(email) values ('owner@test.invalid');
  -- auth users: a confirmed non-owner, and the owner e-mail in mixed case, initially UNCONFIRMED
  insert into auth.users(id, email, email_confirmed_at) values
    ('00000000-0000-0000-0000-0000000000aa', 'other@test.invalid', now()),
    ('00000000-0000-0000-0000-0000000000bb', 'Owner@Test.Invalid', null);
  insert into public.lessons(title, youtube_id, duration) values ('fx', 'abcdefghijk', 600) returning id into v_lesson;
  insert into public.questions(lesson_id, at_second, type, text, options, accepted, points)
    values (v_lesson, 30, 'tf', 'q?', null, 'true', 1) returning id into v_q;
  insert into public.rounds(lesson_id, code, closes_at) values (v_lesson, 'FXTEST', now() + interval '1 hour') returning id into v_round;
  insert into public.students(student_id, name, class_label, cid_hash)
    values ('99991', 'fx', 'ม.1/1', extensions.crypt('1234567890123', extensions.gen_salt('bf')));
  insert into public.sessions(student_id, round_id, until) values ('99991', v_round, now() + interval '4 hours');
  insert into public.progress(student_id, round_id) values ('99991', v_round);
  insert into public.answers(student_id, round_id, question_id, attempt, answer, correct)
    values ('99991', v_round, v_q, 1, 'x', false);

  -- 5. non-owner authenticated reads nothing from any table
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000aa","email":"other@test.invalid","role":"authenticated"}', true);
  set local role authenticated;
  foreach t in array tabs loop
    begin
      execute format('select count(*) from public.%I', t) into n;
      if n = 0 then passes := passes + 1; r := r || 'PASS non-owner reads 0 rows: ' || t || E'\n';
      else fails := fails + 1; r := r || 'FAIL non-owner reads ' || n || ' rows: ' || t || E'\n'; end if;
    exception when insufficient_privilege then
      passes := passes + 1; r := r || 'PASS non-owner refused (no privilege): ' || t || E'\n';
    end;
  end loop;
  begin
    insert into public.lessons(title, youtube_id, duration) values ('bad', 'abcdefghijk', 10);
    fails := fails + 1; r := r || 'FAIL non-owner inserted a lesson' || E'\n';
  exception when others then passes := passes + 1; r := r || 'PASS non-owner cannot insert lessons' || E'\n'; end;
  begin
    update public.lessons set title = 'hacked';
    get diagnostics v_rc = row_count;
    if v_rc = 0 then passes := passes + 1; r := r || 'PASS non-owner update touches 0 rows' || E'\n';
    else fails := fails + 1; r := r || 'FAIL non-owner updated rows' || E'\n'; end if;
  exception when others then passes := passes + 1; r := r || 'PASS non-owner cannot update lessons' || E'\n'; end;
  reset role;

  set local role authenticated;
  if (select private.is_owner()) then
    fails := fails + 1; r := r || 'FAIL is_owner true for confirmed non-owner' || E'\n';
  else passes := passes + 1; r := r || 'PASS is_owner false for confirmed non-owner' || E'\n'; end if;
  reset role;

  -- forged claim: the owner's e-mail in the JWT but no matching auth user id
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000dd","email":"owner@test.invalid","role":"authenticated"}', true);
  set local role authenticated;
  if (select private.is_owner()) then
    fails := fails + 1; r := r || 'FAIL is_owner true for a forged e-mail claim' || E'\n';
  else passes := passes + 1; r := r || 'PASS is_owner false for a forged e-mail claim' || E'\n'; end if;
  select count(*) into n from public.lessons;
  if n = 0 then passes := passes + 1; r := r || 'PASS forged e-mail claim reads 0 lessons' || E'\n';
  else fails := fails + 1; r := r || 'FAIL forged e-mail claim reads lessons' || E'\n'; end if;
  reset role;

  -- owner e-mail but NOT confirmed: no access
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000bb","email":"Owner@Test.Invalid","role":"authenticated"}', true);
  set local role authenticated;
  if (select private.is_owner()) then
    fails := fails + 1; r := r || 'FAIL is_owner true for an unconfirmed owner e-mail' || E'\n';
  else passes := passes + 1; r := r || 'PASS is_owner false for an unconfirmed owner e-mail' || E'\n'; end if;
  select count(*) into n from public.lessons;
  if n = 0 then passes := passes + 1; r := r || 'PASS unconfirmed owner e-mail reads 0 lessons' || E'\n';
  else fails := fails + 1; r := r || 'FAIL unconfirmed owner e-mail reads lessons' || E'\n'; end if;
  reset role;
  update auth.users set email_confirmed_at = now() where id = '00000000-0000-0000-0000-0000000000bb';

  -- 6. anon: no table reachable
  set local role anon;
  foreach t in array tabs loop
    begin
      execute format('select count(*) from public.%I', t) into n;
      fails := fails + 1; r := r || 'FAIL anon could select from ' || t || E'\n';
    exception when insufficient_privilege then
      passes := passes + 1; r := r || 'PASS anon refused: ' || t || E'\n';
    end;
  end loop;
  reset role;

  -- 7. owner: CRUD on lessons / questions / rounds, read-only on students / progress / answers
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000bb","email":"Owner@Test.Invalid","role":"authenticated"}', true);
  set local role authenticated;
  if (select private.is_owner()) then passes := passes + 1; r := r || 'PASS is_owner true for allowlisted e-mail (case-insensitive)' || E'\n';
  else fails := fails + 1; r := r || 'FAIL is_owner false for owner' || E'\n'; end if;

  begin
    insert into public.lessons(title, youtube_id, duration) values ('mine', 'zzzzzzzzzzz', 120) returning id into v_new;
    passes := passes + 1; r := r || 'PASS owner inserts lesson' || E'\n';
    update public.lessons set title = 'mine2' where id = v_new;
    get diagnostics v_rc = row_count;
    if v_rc = 1 then passes := passes + 1; r := r || 'PASS owner updates lesson' || E'\n';
    else fails := fails + 1; r := r || 'FAIL owner update touched ' || v_rc || E'\n'; end if;
    insert into public.questions(lesson_id, at_second, type, text, options, accepted)
      values (v_new, 5, 'mc', 'pick', '["a","b"]', '0');
    passes := passes + 1; r := r || 'PASS owner inserts question' || E'\n';
    insert into public.rounds(lesson_id, code, closes_at) values (v_new, 'OWNR1', now() + interval '30 minutes');
    passes := passes + 1; r := r || 'PASS owner inserts round' || E'\n';
    update public.rounds set closed = true where code = 'OWNR1';
    get diagnostics v_rc = row_count;
    if v_rc = 1 then passes := passes + 1; r := r || 'PASS owner updates round' || E'\n';
    else fails := fails + 1; r := r || 'FAIL owner round update touched ' || v_rc || E'\n'; end if;
    begin
      delete from public.lessons where id = v_new;
      fails := fails + 1; r := r || 'FAIL lesson with a round was deleted' || E'\n';
    exception when foreign_key_violation then
      passes := passes + 1; r := r || 'PASS deleting a lesson that still has a round is refused' || E'\n';
    end;
    delete from public.rounds where code = 'OWNR1';
    delete from public.lessons where id = v_new;
    get diagnostics v_rc = row_count;
    if v_rc = 1 and not exists (select 1 from public.questions where lesson_id = v_new) then
      passes := passes + 1; r := r || 'PASS owner deletes an unused lesson (its questions cascade)' || E'\n';
    else fails := fails + 1; r := r || 'FAIL owner delete of unused lesson touched ' || v_rc || E'\n'; end if;
  exception when others then
    fails := fails + 1; r := r || 'FAIL owner CRUD raised: ' || sqlerrm || E'\n';
  end;

  begin
    delete from public.rounds where id = v_round;
    fails := fails + 1; r := r || 'FAIL round with progress/answers was deleted' || E'\n';
  exception when foreign_key_violation then
    passes := passes + 1; r := r || 'PASS deleting a round that has progress is refused' || E'\n';
  end;
  begin
    delete from public.questions where id = v_q;
    fails := fails + 1; r := r || 'FAIL question with answers was deleted' || E'\n';
  exception when foreign_key_violation then
    passes := passes + 1; r := r || 'PASS deleting a question that has answers is refused' || E'\n';
  end;
  begin
    delete from public.lessons where id = v_lesson;
    fails := fails + 1; r := r || 'FAIL lesson with rounds/answers was deleted' || E'\n';
  exception when foreign_key_violation then
    passes := passes + 1; r := r || 'PASS deleting a lesson with rounds and answers is refused' || E'\n';
  end;

  foreach t in array array['lessons','questions','rounds','students','progress','answers'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n >= 1 then passes := passes + 1; r := r || 'PASS owner reads ' || t || ' (' || n || ')' || E'\n';
    else fails := fails + 1; r := r || 'FAIL owner reads 0 rows: ' || t || E'\n'; end if;
  end loop;

  begin
    execute 'select cid_hash from public.students';
    fails := fails + 1; r := r || 'FAIL owner could read cid_hash' || E'\n';
  exception when insufficient_privilege then
    passes := passes + 1; r := r || 'PASS owner cannot read cid_hash' || E'\n';
  end;
  begin
    execute 'select * from public.students';
    fails := fails + 1; r := r || 'FAIL owner select * on students succeeded (exposes cid_hash)' || E'\n';
  exception when insufficient_privilege then
    passes := passes + 1; r := r || 'PASS select * on students refused (column grant)' || E'\n';
  end;
  foreach t in array array['students','progress','answers'] loop
    begin
      execute format('delete from public.%I', t);
      fails := fails + 1; r := r || 'FAIL owner could delete from ' || t || E'\n';
    exception when insufficient_privilege then
      passes := passes + 1; r := r || 'PASS owner cannot write ' || t || E'\n';
    end;
  end loop;
  foreach t in array array['sessions','owner'] loop
    begin
      execute format('select count(*) from public.%I', t) into n;
      fails := fails + 1; r := r || 'FAIL owner could read ' || t || E'\n';
    exception when insufficient_privilege then
      passes := passes + 1; r := r || 'PASS owner cannot read ' || t || E'\n';
    end;
  end loop;
  reset role;

  r := r || passes || ' PASS' || E'\n' || fails || ' FAIL';
  raise exception 'ROLLED BACK — %', E'\n' || r;
end $$;
