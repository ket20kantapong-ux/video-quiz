import test from 'node:test';
import assert from 'node:assert/strict';
import { createOwnerApi, mapError, IMPORT_CHUNK } from '../js/teacher.api.js';

// Fake supabase client: from(table) / rpc(fn, args) return a chainable, thenable builder that records
// every call; reply(call) decides { data, error, status }.
function fakeSupabase(reply) {
  const calls = [];
  const builder = (call) => {
    const b = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') {
          return (ok, bad) => Promise.resolve().then(() => reply(call)).then(ok, bad);
        }
        return (...args) => {
          call.chain.push([prop, ...args]);
          return b;
        };
      },
    });
    return b;
  };
  return {
    calls,
    from(table) {
      const call = { table, chain: [] };
      calls.push(call);
      return builder(call);
    },
    rpc(fn, args) {
      const call = { fn, args, chain: [] };
      calls.push(call);
      return builder(call);
    },
    auth: {
      getSession: async () => ({ data: { session: { user: { email: 'Owner@Example.com' } } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signInWithOtp: async (a) => { calls.push({ otp: a }); return { error: null }; },
      signInWithOAuth: async (a) => { calls.push({ oauth: a }); return { error: null }; },
      signOut: async () => ({ error: null }),
    },
  };
}
const op = (call, name) => call.chain.find((c) => c[0] === name);
const codeOf = async (p) => { try { await p; } catch (e) { return e.code; } return 'no error'; };

test('mapError: database codes -> owner codes', () => {
  assert.equal(mapError({ code: '42501' }), 'forbidden');
  assert.equal(mapError({ code: '23503', message: 'violates foreign key' }), 'used');
  assert.equal(mapError({ code: '23514', message: 'question_after_end' }), 'late');
  assert.equal(mapError({ code: '23514', message: 'questions_shape' }), 'check');
  assert.equal(mapError({ code: 'P0001', message: 'bad' }), 'bad');
  assert.equal(mapError({ code: 'PGRST116' }), 'bad');
  assert.equal(mapError({ code: 'PGRST301', message: 'JWT expired' }), 'auth');
  assert.equal(mapError({ code: '', message: 'Failed to fetch' }), 'net');
});

test('lessons: list with question count, create rounds the duration, delete refused when referenced', async () => {
  const sb = fakeSupabase((c) => {
    if (op(c, 'delete')) return { data: null, error: { code: '23503', message: 'fk' }, status: 409 };
    if (op(c, 'insert')) return { data: { id: 'L2', ...op(c, 'insert')[1] }, error: null, status: 201 };
    return { data: [{ id: 'L1', title: 't', youtube_id: 'abcdefghijk', duration: 90, created_at: 'x', questions: [{ count: 3 }] }], error: null, status: 200 };
  });
  const api = createOwnerApi(sb);
  const list = await api.listLessons();
  assert.deepEqual(list[0], { id: 'L1', title: 't', youtube_id: 'abcdefghijk', duration: 90, created_at: 'x', questions: 3 });
  assert.match(op(sb.calls[0], 'select')[1], /questions\(count\)/);
  await api.createLesson({ title: '  ชื่อ ', youtube_id: 'abcdefghijk', duration: 212.6 });
  assert.deepEqual(op(sb.calls[1], 'insert')[1], { title: 'ชื่อ', youtube_id: 'abcdefghijk', duration: 213 });
  assert.equal(await codeOf(api.deleteLesson('L1')), 'used');
});

test('questions: insert carries lesson_id and the exact answer-key shape; update by id', async () => {
  const sb = fakeSupabase((c) => ({ data: { id: 'Q' }, error: null, status: 200 }));
  const api = createOwnerApi(sb);
  const row = { at_second: 30, type: 'mc', text: 'q', options: ['a', 'b'], accepted: 1, points: 2, explanation: null };
  await api.saveQuestion('L1', row);
  const ins = op(sb.calls[0], 'insert')[1];
  assert.equal(ins.lesson_id, 'L1');
  assert.equal(ins.accepted, 1);
  assert.equal(typeof ins.accepted, 'number');
  await api.saveQuestion('L1', { ...row, type: 'tf', options: null, accepted: false }, 'Q9');
  assert.equal(op(sb.calls[1], 'update')[1].accepted, false);
  assert.deepEqual(op(sb.calls[1], 'eq'), ['eq', 'id', 'Q9']);
  assert.equal(op(sb.calls[1], 'update')[1].lesson_id, undefined);
});

test('question saved after the end of the clip -> late', async () => {
  const api = createOwnerApi(fakeSupabase(() => ({ data: null, error: { code: '23514', message: 'question_after_end' }, status: 400 })));
  assert.equal(await codeOf(api.saveQuestion('L', { at_second: 999 })), 'late');
});

test('rounds: open sends whole minutes, list flattens the lesson title', async () => {
  const sb = fakeSupabase((c) => {
    if (c.fn === 'round_open') return { data: { id: 'R', code: 'AB12CD', closes_at: 'z' }, error: null, status: 200 };
    return { data: [{ id: 'R', lesson_id: 'L', code: 'AB12CD', opens_at: 'a', closes_at: 'b', closed: false, lessons: { title: 'บท' } }], error: null, status: 200 };
  });
  const api = createOwnerApi(sb);
  assert.deepEqual(await api.openRound('L', 90.2), { id: 'R', code: 'AB12CD', closes_at: 'z' });
  assert.deepEqual(sb.calls[0].args, { p_lesson: 'L', p_minutes: 90 });
  assert.equal((await api.listRounds())[0].title, 'บท');
});

test('isOwner: probe with the nil round -> bad means owner, forbidden means not', async () => {
  const owner = createOwnerApi(fakeSupabase(() => ({ data: null, error: { code: 'P0001', message: 'bad' }, status: 400 })));
  assert.equal(await owner.isOwner(), true);
  const other = createOwnerApi(fakeSupabase(() => ({ data: null, error: { code: '42501', message: 'forbidden' }, status: 403 })));
  assert.equal(await other.isOwner(), false);
  const down = createOwnerApi(fakeSupabase(() => ({ data: null, error: { code: '', message: 'Failed to fetch' }, status: 0 })));
  assert.equal(await codeOf(down.isOwner()), 'net');
  // an expired / signed-out token is not "not the owner": the page must go back to sign-in
  const expired = createOwnerApi(fakeSupabase(() => ({ data: null, error: { code: 'PGRST301', message: 'JWT expired' }, status: 401 })));
  assert.equal(await codeOf(expired.isOwner()), 'auth');
});

test('students: never select(*); listing pages through 1000-row pages', async () => {
  let n = 0;
  const sb = fakeSupabase((c) => {
    n += 1;
    const len = n === 1 ? 1000 : 3;
    return { data: Array.from({ length: len }, (_, i) => ({ student_id: String(i).padStart(5, '0') })), error: null, status: 200 };
  });
  const api = createOwnerApi(sb);
  const rows = await api.listStudents();
  assert.equal(rows.length, 1003);
  for (const c of sb.calls) {
    assert.ok(!op(c, 'select')[1].includes('*'));
    assert.ok(!op(c, 'select')[1].includes('cid'));
  }
  assert.deepEqual(op(sb.calls[1], 'range'), ['range', 1000, 1999]);
});

test('importStudents: dry run of the whole file, then chunks; bad rows stop everything', async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ sid: String(10000 + i), name: 'n', class: '', cid: '1234567890123' }));
  const seen = [];
  const sb = fakeSupabase((c) => {
    seen.push({ dry: c.args.p_dry, n: c.args.p_rows.length });
    return { data: c.args.p_dry ? { valid: c.args.p_rows.length } : { imported: c.args.p_rows.length }, error: null, status: 200 };
  });
  const progress = [];
  const r = await createOwnerApi(sb).importStudents(rows, { onProgress: (d, t) => progress.push(`${d}/${t}`) });
  assert.deepEqual(r, { imported: 250 });
  assert.deepEqual(seen, [{ dry: true, n: 250 }, { dry: false, n: IMPORT_CHUNK }, { dry: false, n: IMPORT_CHUNK }, { dry: false, n: 50 }]);
  assert.deepEqual(progress, ['0/250', '100/250', '200/250', '250/250']);

  const bad = fakeSupabase(() => ({ data: { bad: [{ row: 3, reason: 'cid' }] }, error: null, status: 200 }));
  assert.deepEqual(await createOwnerApi(bad).importStudents(rows), { bad: [{ row: 3, reason: 'cid' }] });
  assert.equal(bad.calls.length, 1, 'nothing after a failed dry run');
});

test('importStudents: a failure in the middle reports how many rows were saved', async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ sid: String(10000 + i), name: 'n', class: '', cid: '1234567890123' }));
  let k = 0;
  const sb = fakeSupabase((c) => {
    k += 1;
    if (k === 3) return { data: null, error: { code: '', message: 'Failed to fetch' }, status: 0 };
    return { data: c.args.p_dry ? { valid: 1 } : { imported: 1 }, error: null, status: 200 };
  });
  try {
    await createOwnerApi(sb).importStudents(rows);
    assert.fail('should throw');
  } catch (e) {
    assert.equal(e.code, 'net');
    assert.equal(e.imported, 100);
  }
});

test('results / override / unlock send the RPC argument names of 003_owner_rpcs.sql', async () => {
  const sb = fakeSupabase((c) => ({ data: c.fn === 'round_results' ? { students: [], questions: [] } : null, error: null, status: 200 }));
  const api = createOwnerApi(sb);
  await api.results('R', '');
  await api.override('R', '11111', 'Q', true);
  await api.unlock('11111');
  await api.closeRound('R');
  assert.deepEqual(sb.calls.map((c) => [c.fn, c.args]), [
    ['round_results', { p_round: 'R', p_class: null }],
    ['answer_override', { p_round: 'R', p_student: '11111', p_question: 'Q', p_correct: true }],
    ['student_unlock', { p_sid: '11111' }],
    ['round_close', { p_round: 'R' }],
  ]);
});

test('auth: magic link lower-cases the address and passes the redirect', async () => {
  const sb = fakeSupabase(() => ({ data: null, error: null, status: 200 }));
  const api = createOwnerApi(sb);
  await api.sendLink(' Owner@Example.com ', 'https://x/teacher.html');
  assert.deepEqual(sb.calls[0].otp, { email: 'owner@example.com', options: { emailRedirectTo: 'https://x/teacher.html' } });
  assert.deepEqual(await api.getSession(), { email: 'Owner@Example.com' });
});

test('a call that never answers fails with net after the timeout', async () => {
  const sb = fakeSupabase(() => new Promise(() => {}));
  const api = createOwnerApi(sb, { timeoutMs: 30 });
  assert.equal(await codeOf(api.listLessons()), 'net');
});
