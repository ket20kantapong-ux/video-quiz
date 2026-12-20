import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoOwnerApi } from '../js/teacher.demo.js';
import { buildQuestion } from '../js/lib/owner.js';

const codeOf = async (p) => { try { await p; } catch (e) { return e.code; } return 'no error'; };
const api = () => createDemoOwnerApi({ delay: 0 });

test('demo imitates the database refusals the page has messages for', async () => {
  const a = api();
  assert.equal(await codeOf(a.deleteLesson('L1')), 'used'); // has rounds
  assert.equal(await codeOf(a.deleteQuestion('Q1')), 'used'); // answered
  assert.equal(await codeOf(a.deleteRound('R1')), 'used'); // students in it
  assert.equal(await codeOf(a.saveQuestion('L1', { at_second: 999 })), 'late');
  assert.equal(await codeOf(a.updateLesson('L1', { duration: 100 })), 'late'); // question at 170
  await a.deleteLesson('L3'); // no rounds: fine
  assert.ok(!(await a.listLessons()).some((l) => l.id === 'L3'));
});

test('demo import: same reasons and row numbers as student_import, national id not kept', async () => {
  const a = api();
  const r = await a.importStudents([
    { sid: '20001', name: 'ก', class: 'ม.2/1', cid: '1-2345-67890-12-3' },
    { sid: '2002', name: 'ข', class: '', cid: '1234567890123' },
    { sid: '20003', name: 'ค', class: '', cid: '123' },
    { sid: '20001', name: 'ง', class: '', cid: '1234567890123' },
  ]);
  assert.deepEqual(r, { bad: [{ row: 2, reason: 'sid' }, { row: 3, reason: 'cid' }, { row: 4, reason: 'duplicate' }] });
  const ok = await a.importStudents([{ sid: '๒๐๐๐๙', name: 'จ', class: '', cid: '1234567890123' }]);
  assert.deepEqual(ok, { imported: 1 });
  const all = await a.listStudents();
  const s = all.find((x) => x.student_id === '20009');
  assert.ok(s);
  assert.ok(!JSON.stringify(all).includes('1234567890123'));
});

test('demo results: override of a short answer changes the score', async () => {
  const a = api();
  const before = (await a.results('R1')).students.find((s) => s.sid === '10105');
  await a.override('R1', '10105', 'Q3', true);
  const after = (await a.results('R1')).students.find((s) => s.sid === '10105');
  assert.ok(after.score_percent > before.score_percent);
  assert.equal(await codeOf(a.override('R1', '10105', 'Q1', true)), 'bad'); // mc: not overridable
});

test('a question built by the editor round-trips through the demo', async () => {
  const a = api();
  const { row } = buildQuestion({ type: 'short', at: '1:00', text: 'x', accepted: 'a\nb', points: '2' }, 212);
  const saved = await a.saveQuestion('L1', row);
  assert.deepEqual(saved.accepted, ['a', 'b']);
  assert.ok((await a.listQuestions('L1')).some((q) => q.id === saved.id));
});

test('parseRoute: tabs and args; a malformed % escape never throws', async () => {
  const { parseRoute } = await import('../js/teacher.js');
  assert.deepEqual(parseRoute('#/results/abc'), { tab: 'results', arg: 'abc' });
  assert.deepEqual(parseRoute('#/rounds'), { tab: 'rounds', arg: null });
  assert.deepEqual(parseRoute('#/nope'), { tab: 'lessons', arg: null });
  assert.deepEqual(parseRoute('#/lessons/%E0%B8%81'), { tab: 'lessons', arg: 'ก' });
  assert.deepEqual(parseRoute('#/results/a%E0b'), { tab: 'results', arg: null });
  assert.deepEqual(parseRoute(undefined), { tab: 'lessons', arg: null });
});
