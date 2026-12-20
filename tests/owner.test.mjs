import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTime, buildQuestion, questionToForm, parseCsv, rosterFromTable, reasonText, chunk,
  roundState, roundLink, clampMinutes, resultsSheets, ownerMessage, durationMismatch, latestAnswers,
} from '../js/lib/owner.js';

test('parseTime: seconds, m:ss, h:mm:ss, Thai digits; junk -> null', () => {
  assert.equal(parseTime('75'), 75);
  assert.equal(parseTime(75), 75);
  assert.equal(parseTime('1:15'), 75);
  assert.equal(parseTime(' 0:05 '), 5);
  assert.equal(parseTime('1:02:03'), 3723);
  assert.equal(parseTime('๑:๑๕'), 75);
  assert.equal(parseTime('12.9'), 12);
  for (const bad of ['', 'abc', '1:75', '-3', '1::2', null, undefined, NaN, -1, '1:2:3:4']) {
    assert.equal(parseTime(bad), null, String(bad));
  }
});

const base = { at: '0:30', text: 'คำถาม', points: '2', explanation: '' };

test('buildQuestion mc: blank options dropped, answer index remapped, DB shape', () => {
  const r = buildQuestion({ ...base, type: 'mc', options: [' ก ', '', 'ข', 'ค'], correct: 2 }, 120);
  assert.deepEqual(r, {
    row: { at_second: 30, type: 'mc', text: 'คำถาม', options: ['ก', 'ข', 'ค'], accepted: 1, points: 2, explanation: null },
  });
  assert.equal(typeof r.row.accepted, 'number');
});

test('buildQuestion mc: needs 2-4 filled options and a filled correct one', () => {
  assert.match(buildQuestion({ ...base, type: 'mc', options: ['ก', '', '', ''], correct: 0 }, 120).error, /2/);
  assert.match(buildQuestion({ ...base, type: 'mc', options: ['ก', 'ข', '', ''], correct: 3 }, 120).error, /คำตอบที่ถูก/);
  assert.match(buildQuestion({ ...base, type: 'mc', options: ['ก', 'ข'], correct: null }, 120).error, /คำตอบที่ถูก/);
  assert.match(buildQuestion({ ...base, type: 'mc', options: ['a', 'b', 'c', 'd', 'e'], correct: 0 }, 120).error, /4/);
});

test('buildQuestion tf -> boolean; short -> array of strings (one per line, deduplicated)', () => {
  assert.deepEqual(buildQuestion({ ...base, type: 'tf', tf: false }, 120).row.accepted, false);
  assert.equal(buildQuestion({ ...base, type: 'tf', tf: true }, 120).row.options, null);
  assert.match(buildQuestion({ ...base, type: 'tf', tf: null }, 120).error, /ถูก|ผิด/);
  const s = buildQuestion({ ...base, type: 'short', accepted: ' ดวงอาทิตย์ \n\nSun\nsun\n ' }, 120);
  assert.deepEqual(s.row.accepted, ['ดวงอาทิตย์', 'Sun']);
  assert.equal(s.row.options, null);
  assert.match(buildQuestion({ ...base, type: 'short', accepted: ' \n ' }, 120).error, /คำตอบที่ยอมรับ/);
});

test('buildQuestion refuses a time after the end of the clip, bad points, empty text', () => {
  assert.match(buildQuestion({ ...base, type: 'tf', tf: true, at: '2:01' }, 120).error, /เกินความยาวคลิป/);
  // 1 s before the stored end at the latest (final review I-1): 1:59 ok, 2:00 refused
  assert.match(buildQuestion({ ...base, type: 'tf', tf: true, at: '2:00' }, 120).error, /เกินความยาวคลิป/);
  assert.equal(buildQuestion({ ...base, type: 'tf', tf: true, at: '1:59' }, 120).row.at_second, 119);
  assert.match(buildQuestion({ ...base, type: 'tf', tf: true, at: 'x' }, 120).error, /เวลา/);
  assert.match(buildQuestion({ ...base, type: 'tf', tf: true, points: '0' }, 120).error, /คะแนน/);
  assert.match(buildQuestion({ ...base, type: 'tf', tf: true, points: '1.5' }, 120).error, /คะแนน/);
  assert.match(buildQuestion({ ...base, type: 'tf', tf: true, text: '   ' }, 120).error, /ข้อความ/);
  assert.match(buildQuestion({ ...base, type: 'xx' }, 120).error, /ชนิด/);
  const ex = buildQuestion({ ...base, type: 'tf', tf: true, explanation: '  เพราะ  ' }, 120);
  assert.equal(ex.row.explanation, 'เพราะ');
});

test('questionToForm is the inverse of buildQuestion', () => {
  const rows = [
    { at_second: 75, type: 'mc', text: 'q', options: ['a', 'b', 'c'], accepted: 2, points: 3, explanation: 'e' },
    { at_second: 5, type: 'tf', text: 'q', options: null, accepted: false, points: 1, explanation: null },
    { at_second: 60, type: 'short', text: 'q', options: null, accepted: ['x', 'y z'], points: 1, explanation: null },
  ];
  for (const row of rows) {
    assert.deepEqual(buildQuestion(questionToForm(row), 600).row, row);
  }
});

test('parseCsv: BOM, quotes, embedded commas / newlines, CRLF, semicolon or tab delimiter', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"c,1","d ""x"""\n'), [['a', 'b'], ['c,1', 'd "x"']]);
  assert.deepEqual(parseCsv('a;b\n1;2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a\tb\n1\t2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('"line\nbreak",x'), [['line\nbreak', 'x']]);
});

test('parseCsv: delimiter taken from the header row, not a title line before it', () => {
  const t = parseCsv('รายชื่อนักเรียน ม.1/1\nรหัสนักเรียน;ชื่อ;ห้อง;เลขประจำตัวประชาชน\n11111;ก ข;ม.1/1;1111111111111\n');
  assert.deepEqual(t[1], ['รหัสนักเรียน', 'ชื่อ', 'ห้อง', 'เลขประจำตัวประชาชน']);
  assert.deepEqual(t[2], ['11111', 'ก ข', 'ม.1/1', '1111111111111']);
  // a title with one comma does not beat a tab header with three tabs
  const u = parseCsv('ภาคเรียนที่ 2, 2569\nsid\tname\tclass\tcid\n11111\tA\t1/1\t1111111111111');
  assert.deepEqual(u[2], ['11111', 'A', '1/1', '1111111111111']);
});

test('rosterFromTable: separate ชั้น + ห้อง columns are joined as "<ชั้น>/<ห้อง>"', () => {
  const r = rosterFromTable([
    ['รหัสนักเรียน', 'ชื่อ', 'ชั้น', 'ห้อง', 'เลขประจำตัวประชาชน'],
    ['11111', 'ก', 'ม.1', '3', '1111111111111'],
    ['22222', 'ข', 'ม.1', 'ห้อง 4', '2222222222222'],
    ['33333', 'ค', 'ม.2', 'ม.2/5', '3333333333333'],
    ['44444', 'ง', '', '6', '4444444444444'],
    ['55555', 'จ', 'ม.3', '', '5555555555555'],
    ['66666', 'ฉ', 2, 7, '6666666666666'],
  ]);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.rows.map((x) => x.class), ['ม.1/3', 'ม.1/4', 'ม.2/5', '6', 'ม.3', '2/7']);
  // one combined column keeps working (ชั้น/ห้อง, class, ห้อง alone)
  const one = rosterFromTable([['รหัสนักเรียน', 'ชื่อ', 'ชั้น/ห้อง', 'เลขประจำตัวประชาชน'], ['11111', 'ก', 'ม.1/1', '1111111111111']]);
  assert.equal(one.rows[0].class, 'ม.1/1');
});

test('rosterFromTable: Thai header, first + last name, numbers from Excel, blank rows, file line numbers', () => {
  const r = rosterFromTable([
    ['รายชื่อนักเรียน ม.1/1'],
    ['เลขที่', 'รหัสนักเรียน', 'คำนำหน้า', 'ชื่อ', 'นามสกุล', 'ห้อง', 'เลขประจำตัวประชาชน'],
    [1, 123, 'ด.ช.', 'สมชาย', 'ใจดี', 'ม.1/1', 1234567890123],
    ['', '', '', '', '', '', ''],
    [2, '54321', 'ด.ญ.', 'สมหญิง', 'รักเรียน', 'ม.1/1', '1-2345-67890-12-4'],
  ]);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.rows, [
    { sid: '00123', name: 'ด.ช.สมชาย ใจดี', class: 'ม.1/1', cid: '1234567890123' },
    { sid: '54321', name: 'ด.ญ.สมหญิง รักเรียน', class: 'ม.1/1', cid: '1-2345-67890-12-4' },
  ]);
  assert.deepEqual(r.lines, [3, 5]);
});

test('rosterFromTable: English header, one name column; no header -> fixed order; missing column -> error', () => {
  const a = rosterFromTable([['sid', 'name', 'class', 'cid'], ['11111', 'A B', '1/1', '1111111111111']]);
  assert.deepEqual(a.rows, [{ sid: '11111', name: 'A B', class: '1/1', cid: '1111111111111' }]);
  const b = rosterFromTable([['11111', 'A B', '1/1', '1111111111111']]);
  assert.deepEqual(b.rows, [{ sid: '11111', name: 'A B', class: '1/1', cid: '1111111111111' }]);
  assert.deepEqual(b.lines, [1]);
  assert.match(rosterFromTable([['รหัสนักเรียน', 'ชื่อ'], ['11111', 'A']]).error, /เลขประจำตัวประชาชน/);
  assert.match(rosterFromTable([]).error, /ไม่มีข้อมูล/);
  const many = [['sid', 'name', 'class', 'cid'], ...Array.from({ length: 2001 }, () => ['11111', 'a', '', '1'])];
  assert.match(rosterFromTable(many).error, /2000/);
});

test('reasonText covers every import reason, never echoes data', () => {
  for (const k of ['sid', 'name', 'class', 'cid', 'duplicate']) assert.ok(reasonText(k).length > 5, k);
  assert.ok(reasonText('whatever').length > 0);
});

test('chunk splits in order', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 3), []);
});

test('roundState / roundLink / clampMinutes', () => {
  const now = Date.parse('2026-12-20T10:00:00Z');
  assert.equal(roundState({ closed: false, closes_at: '2026-12-20T11:00:00Z' }, now), 'open');
  assert.equal(roundState({ closed: false, closes_at: '2026-12-20T09:00:00Z' }, now), 'ended');
  assert.equal(roundState({ closed: true, closes_at: '2026-12-20T11:00:00Z' }, now), 'closed');
  assert.equal(roundLink('https://x.github.io/video-quiz/teacher.html?demo=1#r', 'AB12CD'),
    'https://x.github.io/video-quiz/index.html?code=AB12CD');
  assert.equal(clampMinutes(30, 1), 30);
  assert.equal(clampMinutes(3, 60), 180);
  assert.equal(clampMinutes(7, 1440), 10080);
  assert.equal(clampMinutes(4, 1), null);
  assert.equal(clampMinutes(8, 1440), null);
  assert.equal(clampMinutes('x', 1), null);
  assert.equal(clampMinutes(1.5, 60), 90);
});

test('resultsSheets: Thai headers, statuses, no national id anywhere', () => {
  const res = {
    students: [
      { sid: '11111', name: 'ก', class: '1/1', percent_watched: 100, score_percent: 80, status: 'done', completed_at: '2026-12-20T03:04:00Z', cid: 'LEAK' },
      { sid: '22222', name: 'ข', class: '1/1', percent_watched: 0, score_percent: null, status: 'new', completed_at: null },
    ],
    questions: [{ id: 'q', text: 'ข้อหนึ่ง', at_second: 75, wrong_percent: 40 }],
  };
  const s = resultsSheets(res);
  assert.deepEqual(s.students[0], ['รหัสนักเรียน', 'ชื่อ', 'ห้อง', 'ดูแล้ว (%)', 'คะแนน (%)', 'สถานะ', 'เสร็จเมื่อ']);
  assert.deepEqual(s.students[1].slice(0, 6), ['11111', 'ก', '1/1', 100, 80, 'ครบ']);
  assert.equal(s.students[2][5], 'ยังไม่เริ่ม');
  assert.equal(s.students[2][4], '');
  assert.deepEqual(s.questions[1], [1, '1:15', 'ข้อหนึ่ง', 40]);
  assert.ok(!JSON.stringify(s).includes('LEAK'));
});

test('ownerMessage maps codes (with context for "used") and never shows raw text', () => {
  const e = (code) => Object.assign(new Error('raw sql text'), { code });
  assert.match(ownerMessage(e('used'), 'lesson'), /เปิดรอบ/);
  assert.match(ownerMessage(e('used'), 'round'), /ปิดรอบ/);
  assert.match(ownerMessage(e('used'), 'question'), /ตอบแล้ว/);
  assert.match(ownerMessage(e('forbidden')), /เจ้าของ/);
  assert.match(ownerMessage(e('late')), /ความยาวคลิป/);
  assert.match(ownerMessage(e('auth')), /เข้าสู่ระบบ/);
  assert.match(ownerMessage(e('net')), /เชื่อมต่อ/);
  for (const c of ['bad', 'check', 'nope', undefined]) assert.ok(!ownerMessage(e(c)).includes('raw'));
});

test('durationMismatch: more than 2 s either way', () => {
  assert.equal(durationMismatch(120, 121.9), false);
  assert.equal(durationMismatch(120, 117.5), true);
  assert.equal(durationMismatch(120, 0), false); // not loaded yet: no verdict
  assert.equal(durationMismatch(120, NaN), false);
});

test('latestAnswers keeps the last attempt per student and question', () => {
  const rows = [
    { student_id: '1', question_id: 'a', attempt: 1, answer: 'x' },
    { student_id: '1', question_id: 'a', attempt: 2, answer: 'y' },
    { student_id: '2', question_id: 'a', attempt: 1, answer: 'z' },
  ];
  assert.deepEqual(latestAnswers(rows).map((r) => r.answer).sort(), ['y', 'z']);
});

test('decodeText: UTF-8 (with BOM) or Thai Windows-874 from Excel "CSV"', async () => {
  const { decodeText } = await import('../js/lib/owner.js');
  const utf8 = new TextEncoder().encode('﻿รหัสนักเรียน,ชื่อ');
  assert.equal(decodeText(utf8), 'รหัสนักเรียน,ชื่อ');
  // "ชื่อ" in TIS-620 / windows-874: ช=0xAA ื=0xD7 ่=0xE8 อ=0xCD
  assert.equal(decodeText(new Uint8Array([0xAA, 0xD7, 0xE8, 0xCD, 0x2C, 0x31])), 'ชื่อ,1');
});
