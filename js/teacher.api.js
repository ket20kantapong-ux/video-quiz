// Owner API: Supabase Auth + owner-RLS tables (lessons, questions, rounds, students, answers) + the
// owner RPCs. Same contract as js/teacher.demo.js. Every failure is thrown as an Error with .code:
//   forbidden (not the owner) | auth (signed out / token expired) | used (row still referenced) |
//   late (question after the end of the clip) | bad (refused / not found) | check (other refusal) | net
// No DOM access at import time: tests drive it in Node with a fake supabase client.
// National ids pass through importStudents() only; they are never logged, stored or returned.

const NIL = '00000000-0000-0000-0000-000000000000';
const PAGE = 1000; // PostgREST returns at most this many rows per request
export const IMPORT_CHUNK = 100; // real import: bcrypt cost 8 per row, keep each call well under 8 s
export const IMPORT_MAX = 2000;

const LESSON_COLS = 'id,title,youtube_id,duration,created_at';
const QUESTION_COLS = 'id,lesson_id,at_second,type,text,options,accepted,points,explanation';
const ROUND_COLS = 'id,lesson_id,code,opens_at,closes_at,closed';
// cid_hash is not granted to the API role: never select('*') on students
const STUDENT_COLS = 'student_id,name,class_label,fails,locked_until';
const ANSWER_COLS = 'student_id,question_id,attempt,answer,correct,points,override';

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

/** supabase-js / PostgREST error -> our code. */
export function mapError(error, status) {
  const code = String(error?.code ?? '');
  const msg = String(error?.message ?? '');
  if (code === '42501') return 'forbidden';
  if (code === '23503') return 'used';
  if (code === '23514') return msg === 'question_after_end' ? 'late' : 'check';
  if (code === 'P0001' || code === 'PGRST116' || code === '22P02') return 'bad';
  if (/^PGRST30\d$/.test(code) || Number(status) === 401 || /jwt/i.test(msg)) return 'auth';
  if (code === '23505' || code === '23502' || code === '22001' || code.startsWith('PGRST')) return 'check';
  return 'net';
}

/**
 * @param {object} supabase  supabase-js client (persistSession on) or a fake with the same surface
 * @param {{ url?: string, key?: string, fetch?: Function, timeoutMs?: number }} [opts]
 */
export function createOwnerApi(supabase, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 20000;
  const doFetch = opts.fetch ?? globalThis.fetch;

  // Runs one query / rpc builder; resolves with data or throws .code; never hangs.
  async function run(make) {
    const ctrl = new AbortController();
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        ctrl.abort();
        reject(fail('net'));
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        Promise.resolve().then(() => {
          let q = make();
          if (q && typeof q.abortSignal === 'function') q = q.abortSignal(ctrl.signal);
          return q;
        }),
        timeout,
      ]);
      const { data, error, status } = res ?? {};
      if (error) throw fail(mapError(error, status));
      if (Number(status) >= 500) throw fail('net');
      return data;
    } catch (e) {
      if (e && typeof e.code === 'string' && ['forbidden', 'auth', 'used', 'late', 'bad', 'check', 'net'].includes(e.code)) throw e;
      throw fail('net');
    } finally {
      clearTimeout(timer);
    }
  }

  const rpc = (fn, args) => run(() => supabase.rpc(fn, args));

  // every row of a select, PAGE at a time
  async function all(make) {
    const out = [];
    for (let from = 0; ; from += PAGE) {
      const part = await run(() => make().range(from, from + PAGE - 1));
      out.push(...(part ?? []));
      if (!part || part.length < PAGE) return out;
    }
  }

  const auth = supabase.auth;
  const emailOf = (s) => (s && s.user ? { email: String(s.user.email ?? '') } : null);

  return {
    // ------------------------------------------------------------ auth
    async getSession() {
      const { data } = await auth.getSession();
      return emailOf(data?.session);
    },
    onAuth(cb) {
      const { data } = auth.onAuthStateChange((_event, session) => cb(emailOf(session)));
      return () => data?.subscription?.unsubscribe?.();
    },
    /** Which sign-in buttons to show. Google only when the project has it switched on. */
    async providers() {
      try {
        const r = await doFetch(`${opts.url}/auth/v1/settings`, { headers: { apikey: opts.key } });
        const j = await r.json();
        return { google: !!j?.external?.google, email: j?.external?.email !== false };
      } catch {
        return { google: false, email: true };
      }
    },
    async sendLink(email, redirectTo) {
      const { error } = await auth.signInWithOtp({ email: String(email).trim().toLowerCase(), options: { emailRedirectTo: redirectTo } });
      if (error) throw fail(Number(error.status) === 429 ? 'check' : 'net');
    },
    async signInGoogle(redirectTo) {
      const { error } = await auth.signInWithOAuth({ provider: 'google', options: { redirectTo } });
      if (error) throw fail('net');
    },
    async signOut() {
      await auth.signOut();
    },
    /**
     * True for the allowlisted, confirmed owner: an owner gets 'bad' for an unknown round, others
     * 'forbidden'. A lost / expired session throws .code 'auth' (back to sign-in, not "not owner").
     */
    async isOwner() {
      try {
        await rpc('round_results', { p_round: NIL, p_class: null });
        return true;
      } catch (e) {
        if (e.code === 'bad') return true;
        if (e.code === 'forbidden') return false;
        throw e;
      }
    },

    // ------------------------------------------------------------ lessons
    async listLessons() {
      const rows = await run(() => supabase.from('lessons').select(`${LESSON_COLS},questions(count)`).order('created_at', { ascending: false }));
      return (rows ?? []).map((l) => ({
        id: l.id, title: l.title, youtube_id: l.youtube_id, duration: Number(l.duration), created_at: l.created_at,
        questions: Number(l.questions?.[0]?.count) || 0,
      }));
    },
    async createLesson({ title, youtube_id, duration }) {
      return run(() => supabase.from('lessons')
        .insert({ title: String(title).trim(), youtube_id, duration: Math.round(Number(duration)) })
        .select(LESSON_COLS).single());
    },
    async updateLesson(id, patch) {
      const p = {};
      if (patch.title !== undefined) p.title = String(patch.title).trim();
      if (patch.duration !== undefined) p.duration = Math.round(Number(patch.duration));
      return run(() => supabase.from('lessons').update(p).eq('id', id).select(LESSON_COLS).single());
    },
    async deleteLesson(id) {
      const rows = await run(() => supabase.from('lessons').delete().eq('id', id).select('id'));
      if (!rows || rows.length !== 1) throw fail('bad');
    },

    // ------------------------------------------------------------ questions
    async listQuestions(lessonId) {
      return run(() => supabase.from('questions').select(QUESTION_COLS).eq('lesson_id', lessonId).order('at_second').order('id'));
    },
    /** row = buildQuestion(...).row; id given = update, else insert. */
    async saveQuestion(lessonId, row, id = null) {
      const body = {
        at_second: row.at_second, type: row.type, text: row.text, options: row.options,
        accepted: row.accepted, points: row.points, explanation: row.explanation,
      };
      if (id) return run(() => supabase.from('questions').update(body).eq('id', id).select(QUESTION_COLS).single());
      return run(() => supabase.from('questions').insert({ ...body, lesson_id: lessonId }).select(QUESTION_COLS).single());
    },
    async deleteQuestion(id) {
      const rows = await run(() => supabase.from('questions').delete().eq('id', id).select('id'));
      if (!rows || rows.length !== 1) throw fail('bad');
    },

    // ------------------------------------------------------------ rounds
    async listRounds() {
      const rows = await run(() => supabase.from('rounds').select(`${ROUND_COLS},lessons(title)`).order('opens_at', { ascending: false }).limit(300));
      return (rows ?? []).map((r) => ({
        id: r.id, lesson_id: r.lesson_id, code: r.code, opens_at: r.opens_at, closes_at: r.closes_at,
        closed: !!r.closed, title: String(r.lessons?.title ?? ''),
      }));
    },
    async openRound(lessonId, minutes) {
      const d = await rpc('round_open', { p_lesson: lessonId, p_minutes: Math.round(Number(minutes)) });
      if (!d || typeof d.code !== 'string') throw fail('net');
      return { id: d.id, code: d.code, closes_at: d.closes_at };
    },
    async closeRound(id) {
      await rpc('round_close', { p_round: id });
    },
    async deleteRound(id) {
      const rows = await run(() => supabase.from('rounds').delete().eq('id', id).select('id'));
      if (!rows || rows.length !== 1) throw fail('bad');
    },

    // ------------------------------------------------------------ results
    async results(roundId, cls = null) {
      const d = await rpc('round_results', { p_round: roundId, p_class: cls || null });
      return { students: d?.students ?? [], questions: d?.questions ?? [] };
    },
    async shortAnswers(roundId, questionIds) {
      if (!questionIds.length) return [];
      return all(() => supabase.from('answers').select(ANSWER_COLS).eq('round_id', roundId).in('question_id', questionIds)
        .order('student_id').order('question_id').order('attempt'));
    },
    async override(roundId, sid, questionId, correct) {
      await rpc('answer_override', { p_round: roundId, p_student: sid, p_question: questionId, p_correct: !!correct });
    },

    // ------------------------------------------------------------ students
    async listStudents() {
      return all(() => supabase.from('students').select(STUDENT_COLS).order('class_label').order('student_id'));
    },
    /**
     * rows = [{sid, name, class, cid}]. Dry run of the whole file first (nothing written when any row
     * is bad), then real imports of IMPORT_CHUNK rows. Returns {bad:[{row, reason}]} or {imported}.
     * A failure in the middle throws with .imported = rows already saved (re-running is safe: upsert).
     */
    async importStudents(rows, { onProgress } = {}) {
      if (!Array.isArray(rows) || rows.length < 1 || rows.length > IMPORT_MAX) throw fail('bad');
      const dry = await rpc('student_import', { p_rows: rows, p_dry: true });
      if (Array.isArray(dry?.bad) && dry.bad.length) return { bad: dry.bad };
      let done = 0;
      onProgress?.(0, rows.length);
      for (let i = 0; i < rows.length; i += IMPORT_CHUNK) {
        const part = rows.slice(i, i + IMPORT_CHUNK);
        try {
          const d = await rpc('student_import', { p_rows: part, p_dry: false });
          if (Array.isArray(d?.bad) && d.bad.length) {
            // cannot happen after a clean dry run, unless the file changed; report against the whole file
            return { bad: d.bad.map((b) => ({ row: Number(b.row) + i, reason: b.reason })), imported: done };
          }
          done += part.length;
          onProgress?.(done, rows.length);
        } catch (e) {
          e.imported = done;
          throw e;
        }
      }
      return { imported: done };
    },
    async unlock(sid) {
      await rpc('student_unlock', { p_sid: sid });
    },
  };
}
