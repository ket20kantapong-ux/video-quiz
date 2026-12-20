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
