// Pure helpers for the owner page (no DOM, no window/document): question form <-> database row,
// roster file -> rows, round helpers, Excel sheet rows, Thai error messages. Tested in Node.
import { fmtTime, normalizeAnswer } from './guard.js';

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
const toArabic = (s) => s.replace(/[๐-๙]/g, (c) => String(THAI_DIGITS.indexOf(c)));

/** Seconds from 75 / '75' / '1:15' / '1:02:03' (Thai digits ok); whole seconds; junk -> null. */
export function parseTime(input) {
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? Math.floor(input) : null;
  if (typeof input !== 'string') return null;
  const s = toArabic(input).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.floor(Number(s));
  const m = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const [a, b, c] = [m[1], m[2], m[3]].map((x) => (x === undefined ? undefined : Number(x)));
  if (c === undefined) return b < 60 ? a * 60 + b : null;
  return b < 60 && c < 60 ? a * 3600 + b * 60 + c : null;
}

/**
 * Lesson duration to store from the player's getDuration(): whole seconds, rounded DOWN, so the stored
 * end is never after the real end (the student page can only report times the clip really reaches).
 */
export function storedDuration(seconds) {
  const d = Number(seconds);
  return Number.isFinite(d) && d > 0 ? Math.floor(d) : 0;
}

/** Last second a question may sit at: 1 s before the stored end (the page always reaches it). */
export function lastQuestionSecond(duration) {
  return Math.max(0, Math.floor(Number(duration) || 0) - 1);
}

const TYPES = new Set(['mc', 'tf', 'short']);
const fail = (error, field) => ({ error, field });

/**
 * Editor form -> the exact `questions` row the database checks (questions_shape):
 *   mc: options = 2-4 strings, accepted = index NUMBER · tf: options null, accepted = BOOLEAN ·
 *   short: options null, accepted = array of strings.
 * form = { type, at, text, options[], correct, tf, accepted (one per line), points, explanation }
 * @returns {{ row: object } | { error: string, field: string }}
 */
export function buildQuestion(form, duration) {
  const f = form ?? {};
  const type = f.type;
  if (!TYPES.has(type)) return fail('เลือกชนิดคำถาม', 'type');
  const at = parseTime(typeof f.at === 'number' ? f.at : String(f.at ?? ''));
  if (at === null) return fail('เวลาไม่ถูกต้อง ใช้รูปแบบ นาที:วินาที เช่น 1:15', 'at');
  const dur = Math.floor(Number(duration) || 0);
  if (dur > 0 && at > lastQuestionSecond(dur)) {
    return fail(`เวลาเกินความยาวคลิป ตั้งได้ไม่เกิน ${fmtTime(lastQuestionSecond(dur))} (ก่อนจบคลิป 1 วินาที)`, 'at');
  }
  const text = String(f.text ?? '').trim();
  if (!text) return fail('พิมพ์ข้อความคำถาม', 'text');
  if (text.length > 1000) return fail('ข้อความคำถามยาวเกิน 1000 ตัวอักษร', 'text');
  const pts = String(f.points ?? '').trim();
  const points = /^\d+$/.test(toArabic(pts)) ? Number(toArabic(pts)) : NaN;
  if (!(points >= 1 && points <= 100)) return fail('คะแนนต้องเป็นจำนวนเต็ม 1–100', 'points');
  const explanation = String(f.explanation ?? '').trim();
  if (explanation.length > 1000) return fail('คำอธิบายยาวเกิน 1000 ตัวอักษร', 'explanation');

  let options = null;
  let accepted;
  if (type === 'mc') {
    const raw = Array.isArray(f.options) ? f.options.map((o) => String(o ?? '').trim()) : [];
    if (raw.length > 4) return fail('ตัวเลือกได้ไม่เกิน 4 ข้อ', 'options');
    const filled = raw.map((o, i) => ({ o, i })).filter((x) => x.o !== '');
    if (filled.length < 2) return fail('ใส่ตัวเลือกอย่างน้อย 2 ข้อ (ไม่เกิน 4)', 'options');
    if (filled.some((x) => x.o.length > 300)) return fail('ตัวเลือกยาวเกิน 300 ตัวอักษร', 'options');
    const at2 = filled.findIndex((x) => x.i === Number(f.correct));
    if (f.correct === null || f.correct === undefined || f.correct === '' || at2 < 0) {
      return fail('เลือกคำตอบที่ถูก (ต้องเป็นตัวเลือกที่มีข้อความ)', 'correct');
    }
    options = filled.map((x) => x.o);
    accepted = at2;
  } else if (type === 'tf') {
    if (typeof f.tf !== 'boolean') return fail('เลือกเฉลย ถูก หรือ ผิด', 'tf');
    accepted = f.tf;
  } else {
    const seen = new Set();
    accepted = [];
    for (const line of String(f.accepted ?? '').split(/\r?\n/)) {
      const a = line.trim();
      const k = normalizeAnswer(a);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      accepted.push(a);
    }
    if (accepted.length < 1) return fail('ใส่คำตอบที่ยอมรับอย่างน้อย 1 คำตอบ (บรรทัดละ 1 คำตอบ)', 'accepted');
    if (accepted.length > 20 || accepted.some((a) => a.length > 200)) {
      return fail('คำตอบที่ยอมรับได้ไม่เกิน 20 แบบ แบบละไม่เกิน 200 ตัวอักษร', 'accepted');
    }
  }
  return { row: { at_second: at, type, text, options, accepted, points, explanation: explanation || null } };
}

/** A questions row -> editor form values (inverse of buildQuestion). */
export function questionToForm(row) {
  const q = row ?? {};
  return {
    id: q.id,
    type: q.type,
    at: fmtTime(q.at_second),
    text: q.text ?? '',
    options: q.type === 'mc' && Array.isArray(q.options) ? [...q.options] : [],
    correct: q.type === 'mc' ? Number(q.accepted) : null,
    tf: q.type === 'tf' ? q.accepted === true : null,
    accepted: q.type === 'short' && Array.isArray(q.accepted) ? q.accepted.join('\n') : '',
    points: String(q.points ?? 1),
    explanation: q.explanation ?? '',
  };
}

// ---------------------------------------------------------------- roster files

/** File bytes -> text: UTF-8 (BOM dropped), or Thai Windows-874 when the bytes are not valid UTF-8 (Excel "CSV"). */
export function decodeText(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(u8).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-874').decode(u8);
  }
}

/**
 * CSV text -> rows of strings. Delimiter (comma, semicolon or tab) = the one that splits some line
 * of the first 10 into the most cells, so a title line above the header row does not decide it.
 */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const head = s.split(/\r?\n/, 10);
  const count = (c) => Math.max(0, ...head.map((l) => l.split(c).length - 1));
  const d = [',', ';', '\t'].reduce((best, c) => (count(c) > count(best) ? c : best), ',');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === d) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const ALIASES = {
  sid: ['รหัสนักเรียน', 'เลขประจำตัวนักเรียน', 'รหัสประจำตัวนักเรียน', 'รหัส', 'sid', 'studentid', 'student_id', 'id'],
  cid: ['เลขประจำตัวประชาชน', 'เลขบัตรประชาชน', 'เลขประชาชน', 'บัตรประชาชน', 'cid', 'nationalid', 'national_id'],
  name: ['ชื่อ-สกุล', 'ชื่อ-นามสกุล', 'ชื่อสกุล', 'ชื่อนามสกุล', 'ชื่อ', 'name', 'fullname', 'firstname'],
  last: ['นามสกุล', 'สกุล', 'lastname', 'surname'],
  prefix: ['คำนำหน้า', 'คำนำหน้าชื่อ', 'prefix', 'title'],
  // one combined column ("ม.1/3") or separate ชั้น + ห้อง columns, joined by classOf()
  class: ['ห้อง', 'ห้องเรียน', 'ชั้น/ห้อง', 'class', 'classroom', 'room'],
  grade: ['ชั้น', 'ระดับชั้น', 'ชั้นเรียน', 'grade', 'level'],
};
const keyOf = (v) => String(v ?? '').toLowerCase().replace(/[\s.]/g, '');

function headerMap(row) {
  const map = {};
  row.forEach((cell, i) => {
    const k = keyOf(cell);
    if (!k) return;
    for (const [field, names] of Object.entries(ALIASES)) {
      if (map[field] === undefined && names.includes(k)) {
        map[field] = i;
        return;
      }
    }
  });
  return map;
}

/** A spreadsheet / CSV cell -> text. Excel numbers: whole number without exponent. */
function cellText(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(Math.round(v));
  return String(v ?? '').trim();
}

/**
 * Class text from the ชั้น (grade) and ห้อง (room) cells. Format "<ชั้น>/<ห้อง>": "ม.1" + "3" (or
 * "ห้อง 3") -> "ม.1/3". A room cell that already holds the whole class ("ม.1/3") is kept as it is;
 * when only one of the two is filled, that one is used.
 */
function classOf(grade, room) {
  const r = room.replace(/^ห้อง\s*/, '').trim();
  if (!grade) return room;
  if (grade.includes('/')) return grade; // the ชั้น cell already holds the whole class ("ม.1/3")
  if (!r) return grade;
  return r.includes('/') ? r : `${grade}/${r}`;
}

/**
 * Rows of cells (CSV or a sheet) -> [{sid, name, class, cid}] + the file line of each row.
 * The header row is looked for in the first 10 lines (Thai or English names); without one the
 * columns are taken in the order sid, name, class, cid. The database does the real validation.
 * @returns {{ rows: Array, lines: number[], error?: string }}
 */
export function rosterFromTable(table) {
  const t = Array.isArray(table) ? table.map((r) => (Array.isArray(r) ? r : [])) : [];
  const blank = (r) => r.every((c) => cellText(c) === '');
  if (!t.some((r) => !blank(r))) return { rows: [], lines: [], error: 'ไฟล์ไม่มีข้อมูล' };

  let start = 0;
  let map = null;
  for (let i = 0; i < Math.min(10, t.length); i += 1) {
    const m = headerMap(t[i]);
    if (m.sid !== undefined || m.cid !== undefined) {
      if (m.sid === undefined) return { rows: [], lines: [], error: 'ไม่พบคอลัมน์ รหัสนักเรียน' };
      if (m.cid === undefined) return { rows: [], lines: [], error: 'ไม่พบคอลัมน์ เลขประจำตัวประชาชน' };
      if (m.name === undefined) return { rows: [], lines: [], error: 'ไม่พบคอลัมน์ ชื่อ' };
      map = m;
      start = i + 1;
      break;
    }
  }
  if (!map) map = { sid: 0, name: 1, class: 2, cid: 3 };

  const rows = [];
  const lines = [];
  for (let i = start; i < t.length; i += 1) {
    const r = t[i];
    if (blank(r)) continue;
    let sid = cellText(r[map.sid]);
    if (typeof r[map.sid] === 'number' && /^\d{1,4}$/.test(sid)) sid = sid.padStart(5, '0');
    // the prefix sticks to the first name (ด.ช.สมชาย); the last name gets a space
    const part = (x) => (x === undefined ? '' : cellText(r[x]));
    const name = [part(map.prefix) + part(map.name), part(map.last)].filter(Boolean).join(' ');
    rows.push({ sid, name, class: classOf(part(map.grade), part(map.class)), cid: cellText(r[map.cid]) });
    lines.push(i + 1);
  }
  if (!rows.length) return { rows: [], lines: [], error: 'ไฟล์ไม่มีข้อมูล' };
  if (rows.length > 2000) return { rows: [], lines: [], error: 'นำเข้าได้ครั้งละไม่เกิน 2000 คน แบ่งไฟล์แล้วนำเข้าทีละไฟล์' };
  return { rows, lines };
}

const REASONS = {
  sid: 'รหัสนักเรียนต้องเป็นตัวเลข 5 หลัก',
  name: 'ไม่มีชื่อ หรือชื่อยาวเกิน 120 ตัวอักษร',
  class: 'ชื่อห้องยาวเกิน 40 ตัวอักษร',
  cid: 'เลขประจำตัวประชาชนต้องมี 13 หลัก',
  duplicate: 'รหัสนักเรียนซ้ำกับแถวก่อนหน้าในไฟล์',
};
const EXCEL_HINT = ' (Excel เปลี่ยนเลขยาวเป็นแบบ 1.2E+12 ให้ตั้งคอลัมน์นี้เป็น "ข้อความ" แล้วพิมพ์เลขใหม่ หรือบันทึกเป็น .xlsx)';

/**
 * Thai text for a student_import bad-row reason. `row` (optional, the parsed row) only adds the Excel
 * hint when its national id looks like scientific notation; the cell itself is never echoed.
 */
export function reasonText(reason, row = null) {
  const t = REASONS[reason] ?? 'ข้อมูลแถวนี้ไม่ถูกต้อง';
  if (reason === 'cid' && /^\s*\d+(\.\d+)?e\+?\d+\s*$/i.test(String(row?.cid ?? ''))) return t + EXCEL_HINT;
  return t;
}

export function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// ---------------------------------------------------------------- rounds

/** 'open' | 'closed' (closed early) | 'ended' (time ran out). */
export function roundState(round, now = Date.now()) {
  if (round?.closed) return 'closed';
  return Date.parse(round?.closes_at) > now ? 'open' : 'ended';
}

/** An open round of this lesson (students may be watching it now), or null. */
export function openRoundFor(rounds, lessonId, now = Date.now()) {
  return (rounds ?? []).find((r) => r && r.lesson_id === lessonId && roundState(r, now) === 'open') ?? null;
}

/** Student link: index.html next to this page, with the round code. */
export function roundLink(pageHref, code) {
  const u = new URL('index.html', pageHref);
  u.searchParams.set('code', code);
  return u.href;
}

/** value x unit (1 = minutes, 60 = hours, 1440 = days) -> whole minutes in 5..10080, else null. */
export function clampMinutes(value, unit) {
  const v = Number(value) * Number(unit);
  if (!Number.isFinite(v)) return null;
  const m = Math.round(v);
  return m >= 5 && m <= 10080 ? m : null;
}

// ---------------------------------------------------------------- results

export const STATUS_TH = { new: 'ยังไม่เริ่ม', watching: 'กำลังดู', done: 'ครบ' };

const thDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' });
};

/** round_results -> rows of the two Excel sheets (header first). Only named fields are copied. */
export function resultsSheets(results) {
  const students = [['รหัสนักเรียน', 'ชื่อ', 'ห้อง', 'ดูแล้ว (%)', 'คะแนน (%)', 'สถานะ', 'เสร็จเมื่อ']];
  for (const s of results?.students ?? []) {
    students.push([
      String(s.sid ?? ''), String(s.name ?? ''), String(s.class ?? ''),
      Number(s.percent_watched) || 0,
      s.score_percent === null || s.score_percent === undefined ? '' : Number(s.score_percent),
      STATUS_TH[s.status] ?? String(s.status ?? ''),
      thDateTime(s.completed_at),
    ]);
  }
  const questions = [['ข้อ', 'เวลา', 'คำถาม', 'ตอบผิดครั้งแรก (%)']];
  (results?.questions ?? []).forEach((q, i) => {
    questions.push([i + 1, fmtTime(q.at_second), String(q.text ?? ''), Number(q.wrong_percent) || 0]);
  });
  return { students, questions };
}

/** The newest attempt per (student, question). */
export function latestAnswers(rows) {
  const best = new Map();
  for (const r of rows ?? []) {
    const k = `${r.student_id}|${r.question_id}`;
    const cur = best.get(k);
    if (!cur || Number(r.attempt) > Number(cur.attempt)) best.set(k, r);
  }
  return [...best.values()];
}

/** True when the player's duration is known and differs from the saved one by more than 2 s. */
export function durationMismatch(saved, actual) {
  const a = Number(actual);
  if (!Number.isFinite(a) || a <= 0) return false;
  return Math.abs(a - Number(saved)) > 2;
}

// ---------------------------------------------------------------- messages

const USED = {
  lesson: 'ลบบทเรียนนี้ไม่ได้ เพราะเคยเปิดรอบให้นักเรียนแล้ว (ต้องเก็บผลของนักเรียนไว้)',
  round: 'ลบรอบนี้ไม่ได้ เพราะมีนักเรียนเข้าเรียนแล้ว ใช้ปุ่มปิดรอบแทน',
  question: 'ลบคำถามนี้ไม่ได้ เพราะมีนักเรียนตอบแล้ว แก้ข้อความได้ แต่ลบไม่ได้',
};
const MESSAGES = {
  forbidden: 'บัญชีนี้ไม่ใช่เจ้าของระบบ ออกจากระบบแล้วเข้าด้วยอีเมลเจ้าของ',
  auth: 'หมดเวลาเข้าสู่ระบบ กรุณาเข้าสู่ระบบอีกครั้ง',
  late: 'เวลาคำถามเกินความยาวคลิป ตรวจเวลาของคำถามหรือความยาวคลิป',
  net: 'เชื่อมต่อไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง',
  check: 'ข้อมูลไม่ผ่านการตรวจ ตรวจช่องที่กรอกอีกครั้ง',
  bad: 'ข้อมูลไม่ถูกต้อง หรือรายการนี้ไม่มีอยู่แล้ว ลองโหลดหน้าใหม่',
};
/** Thai message for an owner-API error (.code); `ctx` = what was being deleted, for 'used'. */
export function ownerMessage(err, ctx) {
  const code = err && err.code;
  if (code === 'used') return USED[ctx] ?? 'ลบไม่ได้ เพราะมีนักเรียนใช้งานแล้ว';
  return MESSAGES[code] ?? 'ทำรายการไม่สำเร็จ ลองอีกครั้ง';
}
