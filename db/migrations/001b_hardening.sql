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
