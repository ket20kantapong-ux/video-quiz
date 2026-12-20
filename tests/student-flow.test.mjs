import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlow, reconcileAnswer, recheck, RECHECK_MS } from '../js/student.js';
import { createDemoApi } from '../js/api.demo.js';

const QS = [
  { id: 'q1', at_second: 20, type: 'mc', text: 'a', options: ['x', 'y'], points: 1 },
  { id: 'q2', at_second: 55, type: 'tf', text: 'b', options: null, points: 1 },
];

function flowAt(state = 'playing', extra = {}) {
  const f = createFlow({ questions: QS, duration: 120, ...extra });
  f.onState(state);
  return f;
}

test('question due: reports pause + show question exactly once', () => {
  const f = flowAt();
  for (let t = 0; t < 20; t += 0.5) assert.equal(f.onTime(t).type, 'none');
  const a = f.onTime(20);
  assert.equal(a.type, 'question');
  assert.equal(a.question.id, 'q1');
  assert.equal(f.onTime(20.3).type, 'none');
  assert.equal(f.onTime(20.6).type, 'none');
  assert.equal(f.canResume(), false);
  assert.equal(f.nextQuestion().id, 'q1');
});

test('while an ad plays no question pops and nothing advances', () => {
  const f = flowAt('ad');
  assert.equal(f.onTime(20).type, 'none');
  assert.equal(f.onTime(56).type, 'none');
  assert.equal(f.maxWatched(), 0);
  assert.equal(f.canResume(), true);
  f.onState('playing');
  // after the ad the real lesson position is reported again
  for (let t = 0; t < 20; t += 0.5) f.onTime(t);
  assert.equal(f.onTime(20).type, 'question');
});

test('trying to play while a question is open asks to pause', () => {
  const f = flowAt();
  for (let t = 0; t <= 20; t += 0.5) f.onTime(t);
  assert.equal(f.onState('playing').type, 'pause');
});

test('one wrong attempt keeps it blocked; both attempts used allows continue', () => {
  const f = flowAt();
  for (let t = 0; t <= 20; t += 0.5) f.onTime(t);
  f.answered('q1', { correct: false, attempt: 1, finished: false });
  assert.equal(f.canResume(), false);
  f.answered('q1', { correct: false, attempt: 2, finished: true });
  assert.equal(f.canResume(), true);
  assert.equal(f.nextQuestion().id, 'q2');
  assert.equal(f.onState('playing').type, 'none');
});

test('a correct first answer allows continue', () => {
  const f = flowAt();
  for (let t = 0; t <= 20; t += 0.5) f.onTime(t);
  f.answered('q1', { correct: true, attempt: 1, finished: true });
  assert.equal(f.canResume(), true);
});

test('jumping ahead past maxWatched + 1.5 seeks back', () => {
  const f = flowAt();
  for (let t = 0; t <= 10; t += 0.5) f.onTime(t);
  assert.equal(f.maxWatched(), 10);
  assert.equal(f.onTime(11.4).type, 'none');
  const a = f.onTime(40);
  assert.deepEqual(a, { type: 'seek', to: 11.4 });
  assert.equal(f.maxWatched(), 11.4);
});

test('seeking back inside the watched part is allowed', () => {
  const f = flowAt();
  for (let t = 0; t <= 15; t += 0.5) f.onTime(t);
  assert.equal(f.onTime(3).type, 'none');
  assert.equal(f.maxWatched(), 15);
});

test('resume: starts from saved maxWatched, finished questions never pop again', () => {
  const f = createFlow({
    questions: QS, duration: 120, maxWatched: 60,
    previous: [{ question_id: 'q1', correct: true, attempt: 1 }],
  });
  f.onState('playing');
  assert.equal(f.onTime(60).type, 'question'); // q2 (55 s) was not answered before the reload
  assert.equal(f.nextQuestion().id, 'q2');
  f.answered('q2', { correct: true, attempt: 2, finished: true });
  assert.equal(f.onTime(60.5).type, 'none');
  assert.equal(f.nextQuestion(), null);
});

// ---- demo API keeps the contract ----

test('demo login: accepts dashes / Thai digits, same error for every failure', async () => {
  const api = createDemoApi({ storage: null });
  const ok = await api.login({ code: 'demo01', sid: '12345', cid: '1-2345-67890-12-3' });
  assert.ok(ok.session);
  assert.ok(ok.title);
  const ok2 = await api.login({ code: 'DEMO01', sid: '12345', cid: '๑๒๓๔๕๖๗๘๙๐๑๒๓' });
  assert.ok(ok2.session);
  for (const bad of [
    { code: 'NOPE01', sid: '12345', cid: '1234567890123' },
    { code: 'DEMO01', sid: '12346', cid: '1234567890123' },
    { code: 'DEMO01', sid: '12345', cid: '1234567890124' },
  ]) {
    await assert.rejects(api.login(bad), (e) => e.code === 'invalid');
  }
});

test('demo login: new login replaces the old session', async () => {
  const api = createDemoApi({ storage: null });
  const a = await api.login({ code: 'DEMO01', sid: '12345', cid: '1234567890123' });
  await api.login({ code: 'DEMO01', sid: '12345', cid: '1234567890123' });
  await assert.rejects(api.load(a.session), (e) => e.code === 'replaced');
});

test('demo load hides answer keys', async () => {
  const api = createDemoApi({ storage: null });
  const { session } = await api.login({ code: 'DEMO01', sid: '12345', cid: '1234567890123' });
  const d = await api.load(session);
  assert.equal(d.lesson.duration, 120);
  assert.equal(d.questions.length, 3);
  const json = JSON.stringify(d.questions);
  assert.ok(!/accepted|correct|explanation/.test(json));
});

test('demo answer: second correct = half points, two wrong = 0 + reveal', async () => {
  const api = createDemoApi({ storage: null });
  const { session } = await api.login({ code: 'DEMO01', sid: '12345', cid: '1234567890123' });
  const { questions } = await api.load(session);
  const [q1, q2] = questions;
  const w1 = await api.answer(session, q1.id, 3);
  assert.deepEqual([w1.correct, w1.attempt, w1.finished, w1.reveal], [false, 1, false, null]);
  const r1 = await api.answer(session, q1.id, 1);
  assert.equal(r1.correct, true);
  assert.equal(r1.points, q1.points / 2);
  assert.equal(r1.finished, true);
  await api.answer(session, q2.id, false);
  const r2 = await api.answer(session, q2.id, false);
  assert.deepEqual([r2.correct, r2.points, r2.finished], [false, 0, true]);
  assert.ok(r2.reveal);
  const d = await api.load(session);
  assert.equal(d.answered.length, 2);
});

test('demo heartbeat: ad / paused never advance, playing advances within the limit', async () => {
  let now = 0;
  const api = createDemoApi({ storage: null, now: () => now });
  const { session } = await api.login({ code: 'DEMO01', sid: '12345', cid: '1234567890123' });
  now += 10_000;
  assert.equal((await api.heartbeat(session, 10, 'ad')).max_watched, 0);
  now += 10_000;
  assert.equal((await api.heartbeat(session, 10, 'paused')).max_watched, 0);
  now += 10_000;
  const hb = await api.heartbeat(session, 100, 'playing');
  assert.equal(hb.max_watched, 10 * 1.25 + 2); // 10 s since the last heartbeat
  assert.equal(hb.status, 'watching');
});

// ---- reconcile after a lost answer reply (Task 6B fix round 1)

test('reconcile: server has no attempt -> nothing recorded, resending is safe', () => {
  assert.deepEqual(reconcileAnswer([], 'q1', 0), { kind: 'none', recorded: false, attempt: 0 });
  assert.deepEqual(reconcileAnswer([{ question_id: 'q2', correct: true, attempt: 1, points: 1, reveal: null }], 'q1', 0),
    { kind: 'none', recorded: false, attempt: 0 });
});

test('reconcile: the lost reply was a correct first answer -> finished, sheet can close', () => {
  const r = reconcileAnswer([{ question_id: 'q1', correct: true, attempt: 1, points: 2, reveal: 'y' }], 'q1', 0);
  assert.equal(r.kind, 'finished');
  assert.equal(r.recorded, true);
  assert.deepEqual(r.result, { correct: true, attempt: 1, points: 2, finished: true, reveal: 'y', explanation: null });
});

test('reconcile: the lost reply was a wrong first answer -> one attempt used, not finished, recorded', () => {
  const r = reconcileAnswer([{ question_id: 'q1', correct: false, attempt: 1, points: 0, reveal: null }], 'q1', 0);
  assert.deepEqual(r, { kind: 'retry', recorded: true, attempt: 1, result: { correct: false, attempt: 1, points: 0, finished: false, reveal: null, explanation: null } });
});

test('reconcile: second send lost but the server still shows only the first -> not recorded, retry allowed', () => {
  const r = reconcileAnswer([{ question_id: 'q1', correct: false, attempt: 1, points: 0, reveal: null }], 'q1', 1);
  assert.equal(r.kind, 'retry');
  assert.equal(r.recorded, false);
});

test('reconcile: two wrong attempts on the server -> finished with the reveal', () => {
  const r = reconcileAnswer([{ question_id: 'q1', correct: false, attempt: 2, points: 0, reveal: 'y' }], 'q1', 1);
  assert.equal(r.kind, 'finished');
  assert.equal(r.recorded, true);
  assert.equal(r.result.reveal, 'y');
  assert.equal(r.result.correct, false);
});

test('flow.sync: server-finished questions become done and an open one is closed', () => {
  const f = flowAt();
  for (let t = 0; t <= 20; t += 0.5) f.onTime(t);
  assert.equal(f.canResume(), false);
  f.sync([{ question_id: 'q1', correct: true, attempt: 1, points: 1, reveal: 'y' }]);
  assert.equal(f.isDone('q1'), true);
  assert.equal(f.canResume(), true);
  assert.equal(f.nextQuestion().id, 'q2');
});

test('flow.sync: one wrong attempt on the server keeps the question open', () => {
  const f = flowAt();
  for (let t = 0; t <= 20; t += 0.5) f.onTime(t);
  f.sync([{ question_id: 'q1', correct: false, attempt: 1, points: 0, reveal: null }]);
  assert.equal(f.isDone('q1'), false);
  assert.equal(f.canResume(), false);
});

test('recheck: a first check that found nothing new is checked once more before a resend', () => {
  const none = reconcileAnswer([], 'q1', 0);
  assert.equal(recheck(none, 1), true); // aborted request may still land
  assert.equal(recheck(none, 2), false); // second check also empty -> resend is allowed
  const sameRetry = reconcileAnswer([{ question_id: 'q1', correct: false, attempt: 1, points: 0, reveal: null }], 'q1', 1);
  assert.equal(recheck(sameRetry, 1), true); // attempt 1 known before, the lost attempt 2 not seen yet
  const landed = reconcileAnswer([{ question_id: 'q1', correct: false, attempt: 1, points: 0, reveal: null }], 'q1', 0);
  assert.equal(recheck(landed, 1), false); // the lost send counted: decide now
  const done = reconcileAnswer([{ question_id: 'q1', correct: true, attempt: 1, points: 2, reveal: 'y' }], 'q1', 0);
  assert.equal(recheck(done, 1), false);
  assert.ok(RECHECK_MS >= 1000 && RECHECK_MS <= 3000);
});
