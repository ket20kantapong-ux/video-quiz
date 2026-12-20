// Final-review fix wave: each test reproduces one reviewed problem (I-1, I-4, I-5 + minors).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTracker, YT_STATE } from '../js/source/youtube.js';
import { createFlow, CID_MAX, LOCK_WAIT_MS, HB_FAIL_PAUSE, BEHIND_SLACK } from '../js/student.js';
import { buildQuestion, storedDuration, rosterFromTable, reasonText, openRoundFor } from '../js/lib/owner.js';
import { normalizeCid } from '../js/lib/guard.js';

const { PLAYING, ENDED } = YT_STATE;

// I-1 -----------------------------------------------------------------------------------------
test('I-1: a question at the stored end of a clip that is really 0.4 s shorter still opens at the end', () => {
  // stored duration 213 (Math.round of 212.6), the real clip ends at 212.6
  const tracker = createTracker({ videoId: 'lesson01abc', duration: 213 });
  const flow = createFlow({ questions: [{ id: 'qEnd', at_second: 213, type: 'tf', text: 'x', points: 1 }], duration: 213, maxWatched: 200 });
  flow.onState('playing');
  const acts = [];
  for (let t = 200; t <= 212.6 + 1e-9; t += 0.5) {
    const r = tracker.step({ yt: PLAYING, time: Math.min(t, 212.6), id: 'lesson01abc', duration: 212.6 });
    if (r.emit !== null) acts.push(flow.onTime(r.emit).type);
  }
  const end = tracker.step({ yt: ENDED, time: 212.6, id: 'lesson01abc', duration: 212.6 });
  assert.equal(end.state, 'ended');
  if (end.emit !== null) acts.push(flow.onTime(end.emit).type);
  flow.onState('ended');
  assert.ok(!acts.includes('question'), 'the clock never reaches 213: no question from onTime (the stuck case)');
  const a = flow.atEnd();
  assert.equal(a.type, 'question');
  assert.equal(a.question.id, 'qEnd');
  assert.equal(flow.atEnd().type, 'none', 'shown once; open until answered');
  flow.answered('qEnd', { finished: true });
  assert.equal(flow.atEnd().type, 'none');
});

test('I-1: atEnd opens remaining questions one at a time, never a finished one', () => {
  const qs = [{ id: 'a', at_second: 50 }, { id: 'b', at_second: 119 }, { id: 'c', at_second: 120 }];
  const flow = createFlow({ questions: qs, duration: 120, maxWatched: 119.6, previous: [{ question_id: 'a', correct: true, attempt: 1 }] });
  flow.onState('ended');
  assert.equal(flow.atEnd().question.id, 'b');
  assert.equal(flow.atEnd().type, 'none');
  flow.answered('b', { finished: true });
  assert.equal(flow.atEnd().question.id, 'c');
});

test('I-1: the editor stores the floor of the YouTube duration and keeps questions at least 1 s before it', () => {
  assert.equal(storedDuration(212.6), 212);
  assert.equal(storedDuration(212.4), 212);
  assert.equal(storedDuration(0), 0);
  assert.equal(storedDuration(Number.NaN), 0);
  const base = { type: 'tf', tf: true, text: 'q', points: '1' };
  assert.match(buildQuestion({ ...base, at: '2:00' }, 120).error, /เกินความยาวคลิป|ก่อนจบคลิป/);
  assert.equal(buildQuestion({ ...base, at: '1:59' }, 120).row.at_second, 119);
});

// I-4 -----------------------------------------------------------------------------------------
test('I-4: the server far behind the page pulls the page back; within the slack nothing changes', () => {
  const qs = [{ id: 'q1', at_second: 100 }, { id: 'q2', at_second: 180 }];
  const f = createFlow({ questions: qs, duration: 300, maxWatched: 0, previous: [{ question_id: 'q1', correct: true, attempt: 1 }] });
  f.onState('playing');
  for (let t = 0; t <= 180; t += 0.5) f.onTime(t); // played offline to 180, q2 popped
  assert.equal(f.openQuestion()?.id, 'q2');
  assert.equal(f.server(178, 180, 'playing').type, 'none', 'within the slack');
  assert.equal(f.maxWatched(), 180);
  // the database only got to 50: q2 cannot be answered (at_second > 50 + 2)
  const a = f.server(50, 180, 'playing');
  assert.deepEqual(a, { type: 'seek', to: 50 });
  assert.equal(f.maxWatched(), 50);
  assert.equal(f.canResume(), true, 'the question the server cannot accept yet is closed');
  for (let t = 50; t < 180; t += 0.5) assert.notEqual(f.onTime(t).type, 'seek');
  assert.equal(f.onTime(180).type, 'question', 'and pops again when reached');
});

test('I-4: the server behind while paused (no seek needed when the player is already there)', () => {
  const f = createFlow({ questions: [], duration: 300, maxWatched: 0 });
  f.onState('playing');
  for (let t = 0; t <= 60; t += 0.5) f.onTime(t);
  assert.equal(f.server(20, 20, 'playing').type, 'none');
  assert.deepEqual(f.server(20, 60, 'playing'), { type: 'seek', to: 20 });
  assert.ok(HB_FAIL_PAUSE >= 2 && HB_FAIL_PAUSE <= 6, 'playback stops after a few failed heartbeats');
});

// N-1 (re-review): a pause is not a network drop ---------------------------------------------
// The page sends no heartbeat on pause; the next timer beat goes out as 'paused' and the server does not move
// max_watched for it, so the database stays at the last 'playing' beat. That must never pull the page back.
function playedTo(end) {
  const f = createFlow({ questions: [], duration: 600, maxWatched: 0 });
  f.onState('playing');
  for (let t = 0; t <= end; t += 0.5) f.onTime(t);
  return f;
}

test('N-1: pause 7 s after the last playing beat -> the paused beat does not pull the page back', () => {
  const f = playedTo(107); // last playing beat saved 100, the student paused at 107
  f.onState('paused');
  assert.equal(f.server(100, 107, 'paused').type, 'none');
  assert.equal(f.maxWatched(), 107, 'watched time kept');
});

test('N-1: tab hidden -> paused beat -> no pull-back, also when the gap is near a whole beat', () => {
  const f = playedTo(109.5); // hidden 9.5 s after the last playing beat (saved 100)
  f.onState('paused'); // onVis pauses the player
  assert.equal(f.server(100, 109.5, 'paused').type, 'none');
  assert.equal(f.server(100, 109.5).type, 'none', 'a lesson reload (no beat state) never pulls back either');
  assert.equal(f.maxWatched(), 109.5);
});

test('N-1: resuming after such a pause, the next playing beat is inside the slack', () => {
  // saved 100, paused at 110 (10 s ahead), resumed, the next timer beat comes 10 s later at 120: the server
  // allows 10 * 1.25 + 2 = 14.5 -> 114.5, so the page is 5.5 s ahead without any drop
  const f = playedTo(120);
  assert.ok(BEHIND_SLACK >= 14, 'slack above one heartbeat interval + margin');
  assert.equal(f.server(114.5, 120, 'playing').type, 'none');
  assert.equal(f.maxWatched(), 120);
});

test('N-1: a real drop (page far ahead after failed heartbeats) still pulls back on the next playing beat', () => {
  const f = playedTo(160); // 3 heartbeats failed while playing, the database kept 100
  assert.deepEqual(f.server(100, 160, 'playing'), { type: 'seek', to: 100 });
  assert.equal(f.maxWatched(), 100);
  const g = playedTo(160);
  assert.deepEqual(g.server(100, 160, 'ended'), { type: 'seek', to: 100 }, 'an ended beat counts like playing');
});

// I-5 -----------------------------------------------------------------------------------------
test('I-5: a question added during the round is found at the end; a deleted open question closes', () => {
  const f = createFlow({ questions: [{ id: 'q1', at_second: 30 }], duration: 120, maxWatched: 0 });
  f.onState('playing');
  for (let t = 0; t <= 30; t += 0.5) f.onTime(t);
  assert.equal(f.openQuestion()?.id, 'q1');
  // the owner deletes q1 and adds q9 at 60 (already passed when the page learns of it)
  const r = f.setQuestions([{ id: 'q9', at_second: 60 }]);
  assert.equal(r.closedOpen, true);
  assert.equal(f.canResume(), true);
  assert.equal(f.isDone('q1'), false);
  for (let t = 30; t <= 120; t += 0.5) f.onTime(t);
  f.onState('ended');
  assert.equal(f.atEnd().question?.id ?? f.openQuestion()?.id, 'q9');
  assert.equal(f.setQuestions([{ id: 'q9', at_second: 60 }]).closedOpen, false);
});

test('I-5: the owner editor knows when a round of this lesson is open', () => {
  const now = Date.parse('2026-12-20T10:00:00Z');
  const rounds = [
    { lesson_id: 'L1', closed: false, closes_at: '2026-12-20T11:00:00Z' },
    { lesson_id: 'L2', closed: true, closes_at: '2026-12-20T11:00:00Z' },
    { lesson_id: 'L3', closed: false, closes_at: '2026-12-20T09:00:00Z' },
  ];
  assert.equal(openRoundFor(rounds, 'L1', now)?.lesson_id, 'L1');
  assert.equal(openRoundFor(rounds, 'L2', now), null);
  assert.equal(openRoundFor(rounds, 'L3', now), null);
  assert.equal(openRoundFor(null, 'L1', now), null);
});

// minors --------------------------------------------------------------------------------------
test('minor: a national id typed with spaced dashes fits the field and normalises', () => {
  const typed = '1 - 2345 - 67890 - 12 - 3';
  assert.ok(typed.length <= CID_MAX);
  assert.ok(CID_MAX >= 30);
  assert.equal(normalizeCid(typed), '1234567890123');
  assert.ok(LOCK_WAIT_MS >= 3000, 'the button stays off for a few seconds after "locked"');
});

test('minor: ชั้น "ม.1/3" with ห้อง "3" stays "ม.1/3" (not "ม.1/3/3")', () => {
  const r = rosterFromTable([
    ['รหัสนักเรียน', 'ชื่อ', 'ชั้น', 'ห้อง', 'เลขประจำตัวประชาชน'],
    ['10001', 'ก', 'ม.1/3', '3', '1111111111111'],
    ['10002', 'ข', 'ม.1', '3', '1111111111111'],
  ]);
  assert.deepEqual(r.rows.map((x) => x.class), ['ม.1/3', 'ม.1/3']);
});

test('minor: a national id Excel turned into 1.23457E+12 gets a hint, other rows do not', () => {
  assert.match(reasonText('cid', { cid: '1.23457E+12' }), /Excel/);
  assert.match(reasonText('cid', { cid: '1.23457e12' }), /Excel/);
  assert.doesNotMatch(reasonText('cid', { cid: '12345' }), /Excel/);
  assert.doesNotMatch(reasonText('cid', { cid: '1.23457E+12' }), /1\.23457/, 'never echoes the cell');
  assert.equal(reasonText('sid', { cid: '1.2E+12' }), reasonText('sid'));
});
