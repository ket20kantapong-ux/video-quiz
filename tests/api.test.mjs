import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../js/api.js';

// A fake supabase client: rpc(fn, args) returns a thenable builder with abortSignal(),
// like supabase-js's PostgrestFilterBuilder. `reply(fn, args, signal)` decides the outcome.
function fakeSupabase(reply) {
  const calls = [];
  return {
    calls,
    rpc(fn, args) {
      const call = { fn, args, signal: null };
      calls.push(call);
      const builder = {
        abortSignal(sig) {
          call.signal = sig;
          return builder;
        },
        then(ok, bad) {
          return Promise.resolve().then(() => reply(fn, args, call.signal)).then(ok, bad);
        },
      };
      return builder;
    },
  };
}

const SESSION = '11111111-2222-3333-4444-555555555555';
const noWait = { retryDelayMs: 0 };

async function codeOf(p) {
  try {
    await p;
  } catch (e) {
    return e.code;
  }
  return 'no error';
}

test('login: success returns the contract shape and sends normalised arguments', async () => {
  const sb = fakeSupabase(() => ({
    data: { session: SESSION, title: 'บทเรียน', student: 'ทดลอง', expires: '2026-12-20T10:00:00+00:00' },
    error: null,
    status: 200,
  }));
  const api = createApi(sb, noWait);
  const r = await api.login({ code: 'ab12cd', sid: '90001', cid: '1234567890123' });
  assert.deepEqual(r, { session: SESSION, title: 'บทเรียน', student: 'ทดลอง', expires: '2026-12-20T10:00:00+00:00' });
  assert.equal(sb.calls[0].fn, 'round_login');
  assert.deepEqual(sb.calls[0].args, { p_code: 'AB12CD', p_sid: '90001', p_cid: '1234567890123' });
  assert.ok(sb.calls[0].signal, 'every call carries an abort signal');
});

test('login: {error} from the database becomes .code, never retried', async () => {
  for (const code of ['invalid', 'locked', 'closed']) {
    const sb = fakeSupabase(() => ({ data: { error: code }, error: null, status: 200 }));
    const api = createApi(sb, noWait);
    assert.equal(await codeOf(api.login({ code: 'AB12CD', sid: '90001', cid: '1' })), code);
    assert.equal(sb.calls.length, 1);
  }
});

test('login: an unknown {error} or a reply without a session is a net error', async () => {
  for (const data of [{ error: 'weird' }, {}, null, { session: 42 }]) {
    const sb = fakeSupabase(() => ({ data, error: null, status: 200 }));
    assert.equal(await codeOf(createApi(sb, noWait).login({ code: 'AB12CD', sid: '90001', cid: '1' })), 'net');
  }
});

test('login: retries once after a net error (e.g. a deadlock), then gives up', async () => {
  let n = 0;
  const sb = fakeSupabase(() => {
    n += 1;
    if (n === 1) return { data: null, error: { code: '40P01', message: 'deadlock detected' }, status: 409 };
    return { data: { session: SESSION, title: 't', student: '', expires: 'x' }, error: null, status: 200 };
  });
  const r = await createApi(sb, noWait).login({ code: 'AB12CD', sid: '90001', cid: '1' });
  assert.equal(r.session, SESSION);
  assert.equal(sb.calls.length, 2);

  const down = fakeSupabase(() => ({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' }, status: 0 }));
  assert.equal(await codeOf(createApi(down, noWait).login({ code: 'AB12CD', sid: '90001', cid: '1' })), 'net');
  assert.equal(down.calls.length, 2);
});

test('login: no retry after a timeout (the server may already have counted a failure)', async () => {
  const hung = fakeSupabase(() => new Promise(() => {})); // never answers
  assert.equal(await codeOf(createApi(hung, { timeoutMs: 30, retryDelayMs: 0 }).login({ code: 'AB12CD', sid: '90001', cid: '1' })), 'net');
  assert.equal(hung.calls.length, 1);
});

test('P0001 with a known code becomes .code; anything else is net', async () => {
  const cases = [
    [{ data: null, error: { code: 'P0001', message: 'replaced' }, status: 400 }, 'replaced'],
    [{ data: null, error: { code: 'P0001', message: 'expired' }, status: 400 }, 'expired'],
    [{ data: null, error: { code: 'P0001', message: 'bad' }, status: 400 }, 'bad'],
    [{ data: null, error: { code: 'P0001', message: 'something else' }, status: 400 }, 'net'],
    [{ data: null, error: { code: '42501', message: 'replaced' }, status: 403 }, 'net'],
    [{ data: null, error: { code: 'PGRST202', message: 'not found' }, status: 404 }, 'net'],
    [{ data: null, error: { message: 'gateway' }, status: 502 }, 'net'],
    [{ data: null, error: null, status: 503 }, 'net'],
    [{ data: null, error: null, status: 200 }, 'net'],
  ];
  for (const [reply, want] of cases) {
    const api = createApi(fakeSupabase(() => reply), noWait);
    assert.equal(await codeOf(api.load(SESSION)), want, JSON.stringify(reply));
    assert.equal(await codeOf(api.heartbeat(SESSION, 3, 'playing')), want);
    assert.equal(await codeOf(api.answer(SESSION, 'q', 0)), want);
  }
});

test('a thrown exception (fetch failure inside the client) is net', async () => {
  const sb = fakeSupabase(() => {
    throw new TypeError('Failed to fetch');
  });
  assert.equal(await codeOf(createApi(sb, noWait).load(SESSION)), 'net');
  const broken = { rpc() { throw new Error('boom'); } };
  assert.equal(await codeOf(createApi(broken, noWait).heartbeat(SESSION, 1, 'paused')), 'net');
});

test('a hung request times out as net and aborts its signal', async () => {
  let seen = null;
  const sb = fakeSupabase((fn, args, signal) => {
    seen = signal;
    return new Promise(() => {}); // never answers
  });
  const api = createApi(sb, { timeoutMs: 30, retryDelayMs: 0 });
  const t0 = Date.now();
  assert.equal(await codeOf(api.heartbeat(SESSION, 1, 'playing')), 'net');
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(seen.aborted, true);
});

test('answer: wire encoding (mc index -> text, tf -> true/false, short -> text)', async () => {
  const sb = fakeSupabase(() => ({
    data: { correct: true, attempt: 1, points: '2.00', finished: true, reveal: 'x', explanation: null, status: 'watching' },
    error: null,
    status: 200,
  }));
  const api = createApi(sb, noWait);
  await api.answer(SESSION, 'q1', 0);
  await api.answer(SESSION, 'q1', 3);
  await api.answer(SESSION, 'q2', true);
  await api.answer(SESSION, 'q2', false);
  await api.answer(SESSION, 'q3', '  ดวงอาทิตย์ ');
  assert.deepEqual(sb.calls.map((c) => c.args.p_answer), ['0', '3', 'true', 'false', '  ดวงอาทิตย์ ']);
  assert.deepEqual(sb.calls[0].args, { p_session: SESSION, p_question: 'q1', p_answer: '0' });
  assert.equal(sb.calls[0].fn, 'answer_question');
});

test('answer: result converted to the contract (numbers are numbers, no extra fields)', async () => {
  const sb = fakeSupabase(() => ({
    data: { correct: false, attempt: 2, points: '0', finished: true, reveal: 'ถูก', explanation: 'เพราะ', status: 'watching' },
    error: null,
    status: 200,
  }));
  const r = await createApi(sb, noWait).answer(SESSION, 'q', false);
  assert.deepEqual(r, { correct: false, attempt: 2, points: 0, finished: true, reveal: 'ถูก', explanation: 'เพราะ' });
});

test('load and heartbeat: shapes and numbers', async () => {
  const sb = fakeSupabase((fn) => {
    if (fn === 'lesson_load') {
      return {
        data: {
          lesson: { title: 'L', youtube_id: 'abcdefghijk', duration: 19 },
          questions: [{ id: 'q1', at_second: 5, type: 'mc', text: 't', options: ['a', 'b'], points: 2 }],
          progress: { max_watched: '14.50000000', status: 'watching' },
          answered: [{ question_id: 'q1', correct: true, attempt: 1, points: '2.00', reveal: 'a' }],
        },
        error: null,
        status: 200,
      };
    }
    return { data: { max_watched: '7.25000', status: 'complete' }, error: null, status: 200 };
  });
  const api = createApi(sb, noWait);
  const d = await api.load(SESSION);
  assert.equal(d.progress.max_watched, 14.5);
  assert.equal(d.answered[0].points, 2);
  assert.equal(d.lesson.duration, 19);
  assert.deepEqual(sb.calls[0].args, { p_session: SESSION });
  const h = await api.heartbeat(SESSION, 7.25, 'playing');
  assert.deepEqual(h, { max_watched: 7.25, status: 'complete' });
  assert.deepEqual(sb.calls[1].args, { p_session: SESSION, p_pos: 7.25, p_state: 'playing' });
});

test('only login is retried; the others fail once on net', async () => {
  const sb = fakeSupabase(() => ({ data: null, error: { message: 'x' }, status: 500 }));
  const api = createApi(sb, noWait);
  await codeOf(api.load(SESSION));
  await codeOf(api.heartbeat(SESSION, 1, 'playing'));
  await codeOf(api.answer(SESSION, 'q', 1));
  assert.equal(sb.calls.length, 3);
});
