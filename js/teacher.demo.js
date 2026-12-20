// Fake owner API for teacher.html?demo=1. Same contract as js/teacher.api.js, all in memory,
// with the database's refusals imitated (used / late / bad) so the page's messages can be seen.
// Made-up names and ids only. National ids handed to importStudents() are checked and dropped.
import { normalizeCid } from './lib/guard.js';

const fail = (code) => Object.assign(new Error(code), { code });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 100;
const uid = (p) => `${p}-${(seq += 1)}`;
const THAI = '๐๑๒๓๔๕๖๗๘๙';
const arabic = (s) => String(s ?? '').replace(/[๐-๙]/g, (c) => String(THAI.indexOf(c)));

function seed(now) {
  const iso = (ms) => new Date(now + ms).toISOString();
  const min = 60000;
  const lessons = [
    { id: 'L1', title: 'วัฏจักรของน้ำ', youtube_id: 'demoWater01', duration: 212, created_at: iso(-3 * 86400000) },
    { id: 'L2', title: 'เศษส่วนในชีวิตประจำวัน', youtube_id: 'demoFract02', duration: 485, created_at: iso(-86400000) },
    { id: 'L3', title: 'การสังเคราะห์ด้วยแสง (ยังไม่มีคำถาม)', youtube_id: 'demoPhoto03', duration: 340, created_at: iso(-3600000) },
  ];
  const questions = [
    { id: 'Q1', lesson_id: 'L1', at_second: 35, type: 'mc', text: 'ไอน้ำรวมตัวเป็นละอองน้ำจนเกิดเมฆ เรียกว่ากระบวนการใด', options: ['การระเหย', 'การควบแน่น', 'การหยาดน้ำฟ้า', 'การซึมลงดิน'], accepted: 1, points: 2, explanation: 'ไอน้ำเย็นลงจึงกลายเป็นละอองน้ำ' },
    { id: 'Q2', lesson_id: 'L1', at_second: 98, type: 'tf', text: 'ทะเลเป็นแหล่งที่น้ำระเหยมากที่สุด', options: null, accepted: true, points: 1, explanation: null },
    { id: 'Q3', lesson_id: 'L1', at_second: 170, type: 'short', text: 'พลังงานหลักที่ทำให้น้ำระเหยมาจากอะไร', options: null, accepted: ['ดวงอาทิตย์', 'แสงแดด'], points: 1, explanation: 'ความร้อนจากดวงอาทิตย์' },
    { id: 'Q4', lesson_id: 'L2', at_second: 60, type: 'mc', text: 'ครึ่งหนึ่งของพิซซ่า 8 ชิ้น คือกี่ชิ้น', options: ['2', '4'], accepted: 1, points: 1, explanation: null },
  ];
  const rounds = [
    { id: 'R1', lesson_id: 'L1', code: 'K7M2QX', opens_at: iso(-40 * min), closes_at: iso(140 * min), closed: false },
    { id: 'R2', lesson_id: 'L2', code: 'P3HWB9', opens_at: iso(-2 * 86400000), closes_at: iso(-86400000), closed: false },
    { id: 'R3', lesson_id: 'L1', code: 'TZ8ENA', opens_at: iso(-4 * 86400000), closes_at: iso(-3.9 * 86400000), closed: true },
  ];
  const first = ['ปัณณวัฒน์', 'ณิชาภัทร', 'ธนกร', 'กัญญาณัฐ', 'ภูริภัทร', 'ชนิดาภา', 'วรเมธ', 'พิมพ์ชนก', 'ศุภวิชญ์', 'อรปรียา', 'กฤตภาส', 'ปุณยวีร์'];
  const last = ['ทดลองดี', 'ตัวอย่างงาม', 'สมมติเก่ง', 'ไม่มีจริง'];
  const students = first.map((f, i) => ({
    student_id: String(10101 + i), name: `${i % 2 ? 'ด.ญ.' : 'ด.ช.'}${f} ${last[i % 4]}`,
    class_label: i < 7 ? 'ม.1/1' : 'ม.1/2', fails: i === 4 ? 5 : 0,
    locked_until: i === 4 ? iso(9 * min) : null,
  }));
  const progress = [];
  const answers = [];
  students.forEach((s, i) => {
    if (i > 8) return; // three have not started
    const done = i < 6;
    progress.push({ student_id: s.student_id, round_id: 'R1', max_watched: done ? 212 : 40 + i * 12, status: done ? 'done' : 'watching', completed_at: done ? iso((-30 + i * 3) * min) : null });
    const a = (qid, attempt, answer, correct, points) => answers.push({ student_id: s.student_id, round_id: 'R1', question_id: qid, attempt, answer, correct, points, override: false });
    a('Q1', 1, i % 3 === 0 ? '0' : '1', i % 3 !== 0, i % 3 === 0 ? 0 : 2);
    if (i % 3 === 0) a('Q1', 2, '1', true, 1);
    if (done) {
      a('Q2', 1, i === 2 ? 'false' : 'true', i !== 2, i === 2 ? 0 : 1);
      const short = ['ดวงอาทิตย์', 'แดด', 'ความร้อนจากพระอาทิตย์', 'แสงแดด', 'ไม่ทราบ', 'ดวงอาทิตย์'][i];
      const ok = ['ดวงอาทิตย์', 'แสงแดด'].includes(short);
      a('Q3', 1, short, ok, ok ? 1 : 0);
      if (!ok) a('Q3', 2, short === 'ไม่ทราบ' ? 'ลม' : short, false, 0);
    }
  });
  return { lessons, questions, rounds, students, progress, answers };
}

export function createDemoOwnerApi({ signedIn = true, now = () => Date.now(), delay = 120 } = {}) {
  const db = seed(now());
  let session = signedIn ? { email: 'owner@demo.invalid' } : null;
  const listeners = new Set();
  const slow = () => wait(delay);
  const lesson = (id) => db.lessons.find((l) => l.id === id);
  const copy = (x) => JSON.parse(JSON.stringify(x));

  return {
    demo: true,
    async getSession() { return session; },
    onAuth(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    async providers() { return { google: false, email: true }; },
    async sendLink() {
      await slow();
      // demo: the "link" signs in at once
      session = { email: 'owner@demo.invalid' };
      setTimeout(() => listeners.forEach((cb) => cb(session)), 900);
    },
    async signInGoogle() { throw fail('net'); },
    async signOut() { session = null; listeners.forEach((cb) => cb(null)); },
    async isOwner() { await slow(); return !!session; },

    async listLessons() {
      await slow();
      return copy([...db.lessons].sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((l) => ({ ...l, questions: db.questions.filter((q) => q.lesson_id === l.id).length })));
    },
    async createLesson({ title, youtube_id, duration }) {
      await slow();
      const l = { id: uid('L'), title: String(title).trim(), youtube_id, duration: Math.round(duration), created_at: new Date(now()).toISOString() };
      if (!l.title || !(l.duration > 0)) throw fail('check');
      db.lessons.push(l);
      return copy(l);
    },
    async updateLesson(id, patch) {
      await slow();
      const l = lesson(id);
      if (!l) throw fail('bad');
      if (patch.duration !== undefined) {
        const d = Math.round(patch.duration);
        if (db.questions.some((q) => q.lesson_id === id && q.at_second > d)) throw fail('late');
        l.duration = d;
      }
      if (patch.title !== undefined) l.title = String(patch.title).trim();
      return copy(l);
    },
    async deleteLesson(id) {
      await slow();
      if (db.rounds.some((r) => r.lesson_id === id)) throw fail('used');
      const i = db.lessons.findIndex((l) => l.id === id);
      if (i < 0) throw fail('bad');
      db.lessons.splice(i, 1);
      db.questions = db.questions.filter((q) => q.lesson_id !== id);
    },

    async listQuestions(lessonId) {
      await slow();
      return copy(db.questions.filter((q) => q.lesson_id === lessonId).sort((a, b) => a.at_second - b.at_second));
    },
    async saveQuestion(lessonId, row, id = null) {
      await slow();
      const l = lesson(lessonId);
      if (!l) throw fail('bad');
      if (row.at_second > l.duration) throw fail('late');
      if (id) {
        const q = db.questions.find((x) => x.id === id);
        if (!q) throw fail('bad');
        Object.assign(q, copy(row));
        return copy(q);
      }
      const q = { id: uid('Q'), lesson_id: lessonId, ...copy(row) };
      db.questions.push(q);
      return copy(q);
    },
    async deleteQuestion(id) {
      await slow();
      if (db.answers.some((a) => a.question_id === id)) throw fail('used');
      db.questions = db.questions.filter((q) => q.id !== id);
    },

    async listRounds() {
      await slow();
      return copy([...db.rounds].sort((a, b) => b.opens_at.localeCompare(a.opens_at))
        .map((r) => ({ ...r, title: lesson(r.lesson_id)?.title ?? '' })));
    },
    async openRound(lessonId, minutes) {
      await slow();
      if (!lesson(lessonId) || !(minutes >= 5 && minutes <= 10080)) throw fail('bad');
      const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 6; i += 1) code += A[Math.floor(Math.random() * A.length)];
      const r = { id: uid('R'), lesson_id: lessonId, code, opens_at: new Date(now()).toISOString(), closes_at: new Date(now() + minutes * 60000).toISOString(), closed: false };
      db.rounds.push(r);
      return { id: r.id, code, closes_at: r.closes_at };
    },
    async closeRound(id) {
      await slow();
      const r = db.rounds.find((x) => x.id === id);
      if (!r) throw fail('bad');
      r.closed = true;
      if (Date.parse(r.closes_at) > now()) r.closes_at = new Date(now()).toISOString();
    },
    async deleteRound(id) {
      await slow();
      if (db.progress.some((p) => p.round_id === id)) throw fail('used');
      db.rounds = db.rounds.filter((r) => r.id !== id);
    },

    async results(roundId, cls = null) {
      await slow();
      const r = db.rounds.find((x) => x.id === roundId);
      if (!r) throw fail('bad');
      const l = lesson(r.lesson_id);
      const qs = db.questions.filter((q) => q.lesson_id === l.id).sort((a, b) => a.at_second - b.at_second);
      const max = qs.reduce((s, q) => s + q.points, 0);
      const inClass = (sid) => !cls || db.students.find((s) => s.student_id === sid)?.class_label === cls;
      const students = db.students.filter((s) => !cls || s.class_label === cls).map((s) => {
        const p = db.progress.find((x) => x.student_id === s.student_id && x.round_id === roundId);
        const earned = qs.reduce((sum, q) => sum + Math.max(0, ...db.answers
          .filter((a) => a.student_id === s.student_id && a.round_id === roundId && a.question_id === q.id).map((a) => a.points)), 0);
        return {
          sid: s.student_id, name: s.name, class: s.class_label,
          percent_watched: p ? Math.min(100, Math.round((100 * p.max_watched) / l.duration)) : 0,
          score_percent: max > 0 ? Math.round((100 * earned) / max) : null,
          status: p?.status ?? 'new', completed_at: p?.completed_at ?? null,
        };
      });
      const questions = qs.map((q) => {
        const firsts = db.answers.filter((a) => a.round_id === roundId && a.question_id === q.id && a.attempt === 1 && inClass(a.student_id));
        const wrong = firsts.filter((a) => !a.correct).length;
        return { id: q.id, text: q.text, at_second: q.at_second, wrong_percent: firsts.length ? Math.round((100 * wrong) / firsts.length) : 0 };
      });
      return copy({ students, questions });
    },
    async shortAnswers(roundId, ids) {
      await slow();
      return copy(db.answers.filter((a) => a.round_id === roundId && ids.includes(a.question_id)));
    },
    async override(roundId, sid, qid, correct) {
      await slow();
      const q = db.questions.find((x) => x.id === qid);
      const rows = db.answers.filter((a) => a.round_id === roundId && a.student_id === sid && a.question_id === qid);
      if (!q || q.type !== 'short' || !rows.length) throw fail('bad');
      const last = rows.reduce((m, a) => (a.attempt > m.attempt ? a : m));
      Object.assign(last, { correct: !!correct, override: true, points: correct ? q.points : 0 });
    },

    async listStudents() {
      await slow();
      return copy([...db.students].sort((a, b) => (a.class_label + a.student_id).localeCompare(b.class_label + b.student_id)));
    },
    async importStudents(rows, { onProgress } = {}) {
      await slow();
      if (!Array.isArray(rows) || rows.length < 1 || rows.length > 2000) throw fail('bad');
      const bad = [];
      const seen = new Set();
      const ok = [];
      rows.forEach((r, i) => {
        const sid = arabic(r.sid).trim();
        const name = String(r.name ?? '').trim();
        const cls = String(r.class ?? '').trim();
        let reason = null;
        if (!/^[0-9]{5}$/.test(sid)) reason = 'sid';
        else if (!name || name.length > 120) reason = 'name';
        else if (cls.length > 40) reason = 'class';
        else if (!normalizeCid(String(r.cid ?? ''))) reason = 'cid';
        else if (seen.has(sid)) reason = 'duplicate';
        if (/^[0-9]{5}$/.test(sid)) seen.add(sid);
        if (reason) bad.push({ row: i + 1, reason });
        else ok.push({ student_id: sid, name, class_label: cls }); // the national id is not kept
      });
      if (bad.length) return { bad };
      for (let i = 0; i < ok.length; i += 100) {
        onProgress?.(i, ok.length);
        await slow();
      }
      for (const s of ok) {
        const cur = db.students.find((x) => x.student_id === s.student_id);
        if (cur) Object.assign(cur, s, { fails: 0, locked_until: null });
        else db.students.push({ ...s, fails: 0, locked_until: null });
      }
      onProgress?.(ok.length, ok.length);
      return { imported: ok.length };
    },
    async unlock(sid) {
      await slow();
      const s = db.students.find((x) => x.student_id === sid);
      if (s) Object.assign(s, { fails: 0, locked_until: null });
    },
  };
}
