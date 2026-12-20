// Real API over the four student RPCs. Same contract as js/api.demo.js:
//   login({code, sid, cid}) -> {session, title, student, expires}
//   load(session) -> {lesson, questions, progress, answered}
//   heartbeat(session, pos, state) -> {max_watched, status}
//   answer(session, questionId, answer) -> {correct, attempt, points, finished, reveal, explanation}
// Every failure is thrown as an Error with .code:
//   invalid | locked | closed | replaced | expired | bad   (from the database)
//   net   (no answer, timeout, HTTP 5xx, or anything unexpected)
// No DOM access: tests import this file in Node with a fake supabase client.

const KNOWN = new Set(['invalid', 'locked', 'closed', 'replaced', 'expired', 'bad']);

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

const num = (v) => Number(v);

/** Wire format of an answer: mc option index -> '0'…, tf boolean -> 'true'/'false', short -> text. */
export function encodeAnswer(answer) {
  if (typeof answer === 'boolean') return answer ? 'true' : 'false';
  if (typeof answer === 'number') return String(Math.trunc(answer));
  return String(answer ?? '');
}

/**
 * @param {{ rpc: Function }} supabase  a supabase-js client (or a fake with the same rpc())
 * @param {{ timeoutMs?: number, retryDelayMs?: number }} [opts]
 */
export function createApi(supabase, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 8000;
  const retryDelayMs = Number(opts.retryDelayMs) >= 0 ? Number(opts.retryDelayMs) : 400;

  // One RPC call. Resolves with data, or throws .code. Never hangs longer than timeoutMs.
  async function call(fn, args) {
    const ctrl = new AbortController();
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        ctrl.abort();
        const e = fail('net');
        e.timeout = true; // the request may have reached the server: login must not resend it
        reject(e);
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        Promise.resolve().then(() => {
          let q = supabase.rpc(fn, args);
          if (q && typeof q.abortSignal === 'function') q = q.abortSignal(ctrl.signal);
          return q;
        }),
        timeout,
      ]);
      const { data, error, status } = res ?? {};
      if (error) {
        if (error.code === 'P0001' && KNOWN.has(error.message)) throw fail(error.message);
        throw fail('net');
      }
      if (Number(status) >= 500 || data == null) throw fail('net');
      return data;
    } catch (e) {
      if (e && KNOWN.has(e.code)) throw e;
      if (e && e.timeout) throw e;
      throw fail('net');
    } finally {
      clearTimeout(timer);
    }
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function loginOnce(args) {
    const d = await call('round_login', args);
    if (typeof d.error === 'string') throw fail(KNOWN.has(d.error) ? d.error : 'net');
    if (typeof d.session !== 'string' || d.session === '') throw fail('net');
    return {
      session: d.session,
      title: String(d.title ?? ''),
      student: String(d.student ?? ''),
      expires: String(d.expires ?? ''),
    };
  }

  return {
    async login({ code, sid, cid } = {}) {
      const args = {
        p_code: String(code ?? '').trim().toUpperCase(),
        p_sid: String(sid ?? '').trim(),
        p_cid: String(cid ?? ''),
      };
      try {
        return await loginOnce(args);
      } catch (e) {
        // One retry for a fast failure: a rare deadlock (40P01, rolled back) or a dropped connection.
        // Never after the timeout: the server may have counted a failed attempt already.
        if (e.code !== 'net' || e.timeout) throw e;
        await wait(retryDelayMs);
        return loginOnce(args);
      }
    },

    async load(session) {
      const d = await call('lesson_load', { p_session: session });
      const L = d.lesson ?? {};
      return {
        lesson: { title: String(L.title ?? ''), youtube_id: String(L.youtube_id ?? ''), duration: num(L.duration) },
        questions: (d.questions ?? []).map((q) => ({
          id: q.id,
          at_second: num(q.at_second),
          type: q.type,
          text: String(q.text ?? ''),
          options: Array.isArray(q.options) ? q.options.map(String) : null,
          points: num(q.points),
        })),
        progress: { max_watched: num(d.progress?.max_watched) || 0, status: d.progress?.status ?? 'not_started' },
        answered: (d.answered ?? []).map((a) => ({
          question_id: a.question_id,
          correct: !!a.correct,
          attempt: num(a.attempt),
          points: num(a.points) || 0,
          reveal: a.reveal ?? null,
        })),
      };
    },

    async heartbeat(session, pos, state) {
      const d = await call('heartbeat', { p_session: session, p_pos: Number(pos) || 0, p_state: state });
      return { max_watched: num(d.max_watched) || 0, status: d.status };
    },

    async answer(session, questionId, answer) {
      const d = await call('answer_question', { p_session: session, p_question: questionId, p_answer: encodeAnswer(answer) });
      return {
        correct: !!d.correct,
        attempt: num(d.attempt),
        points: num(d.points) || 0,
        finished: !!d.finished,
        reveal: d.reveal ?? null,
        explanation: d.explanation ?? null,
      };
    },
  };
}
