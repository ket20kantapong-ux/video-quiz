// Fake API for ?demo=1. Same contract as js/api.js (Task 5), all in memory
// (kept in sessionStorage when there is one, so a reload resumes).
// No DOM access at import time: tests import this file in Node.
import { normalizeCid, normalizeAnswer } from './lib/guard.js';

const ROUND = 'DEMO01';
const SID = '12345';
const CID = '1234567890123';
const KEY = 'vq-demo';

const LESSON = { title: 'วัฏจักรของน้ำ', youtube_id: 'demo', duration: 120 };

// Answer keys live only here (the real API keeps them in the database).
const QUESTIONS = [
  {
    id: 'q1', at_second: 20, type: 'mc', points: 2,
    text: 'ไอน้ำในอากาศรวมตัวกันเป็นละอองน้ำจนเกิดเป็นเมฆ เรียกว่ากระบวนการใด',
    options: ['การระเหย', 'การควบแน่น', 'การหยาดน้ำฟ้า', 'การซึมลงดิน'],
    key: 1,
    explanation: 'ไอน้ำเย็นลงแล้วกลายเป็นละอองน้ำ เรียกว่าการควบแน่น',
  },
  {
    id: 'q2', at_second: 55, type: 'tf', points: 1,
    text: 'ทะเลและมหาสมุทรเป็นแหล่งที่น้ำระเหยขึ้นสู่อากาศมากที่สุดของโลก',
    options: null,
    key: true,
    explanation: 'พื้นผิวน้ำของทะเลและมหาสมุทรกว้างที่สุด จึงระเหยมากที่สุด',
  },
  {
    id: 'q3', at_second: 95, type: 'short', points: 1,
    text: 'พลังงานหลักที่ทำให้น้ำระเหยมาจากอะไร (ตอบสั้น ๆ)',
    options: null,
    key: ['ดวงอาทิตย์', 'แสงอาทิตย์', 'แสงแดด', 'แดด', 'sun', 'the sun'],
    explanation: 'ความร้อนจากดวงอาทิตย์ทำให้น้ำกลายเป็นไอ',
  },
];

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function revealOf(q) {
  if (q.type === 'mc') return q.options[q.key];
  if (q.type === 'tf') return q.key ? 'ถูก' : 'ผิด';
  return q.key[0];
}

function isCorrect(q, answer) {
  if (q.type === 'mc') return Number(answer) === q.key;
  if (q.type === 'tf') return (answer === true || answer === 'true') === q.key;
  const a = normalizeAnswer(String(answer ?? ''));
  return a !== '' && q.key.some((k) => normalizeAnswer(k) === a);
}

function defaultStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {{ storage?: Storage|null, now?: () => number, speed?: number }} [opts]
 * speed: the fake player runs this many times faster, so watched time is scaled too.
 */
export function createDemoApi(opts = {}) {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const now = opts.now ?? (() => Date.now());
  const speed = Number(opts.speed) > 0 ? Number(opts.speed) : 1;

  let st = null;
  try {
    st = storage ? JSON.parse(storage.getItem(KEY) || 'null') : null;
  } catch {
    st = null;
  }
  if (!st) st = { session: null, expires: 0, last: 0, max: 0, status: 'not_started', answers: {}, fails: 0, lockedUntil: 0 };

  const save = () => {
    try {
      storage?.setItem(KEY, JSON.stringify(st));
    } catch {
      /* storage full or blocked: demo keeps working in memory */
    }
  };

  // Every call answers asynchronously, like the network would.
  const later = (fn) => new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(fn());
      } catch (e) {
        reject(e);
      }
    }, 0);
  });

  function check(session) {
    if (!session || typeof session !== 'string') throw fail('expired');
    if (session !== st.session) throw fail(st.session ? 'replaced' : 'expired');
    if (now() > st.expires) throw fail('expired');
  }

  function finished(a) {
    return !!a && (a.correct || a.attempt >= 2);
  }

  function updateStatus() {
    const all = QUESTIONS.every((q) => finished(st.answers[q.id]));
    if (st.max >= LESSON.duration - 3 && all) st.status = 'complete';
    else if (st.status !== 'complete' && (st.max > 0 || Object.keys(st.answers).length)) st.status = 'watching';
  }

  return {
    login({ code, sid, cid } = {}) {
      return later(() => {
        if (now() < st.lockedUntil) throw fail('locked');
        const ok = String(code ?? '').trim().toUpperCase() === ROUND
          && String(sid ?? '').trim() === SID
          && normalizeCid(String(cid ?? '')) === CID;
        if (!ok) {
          if (String(sid ?? '').trim() === SID) {
            st.fails += 1;
            if (st.fails >= 5) {
              st.fails = 0;
              st.lockedUntil = now() + 15 * 60_000;
            }
            save();
          }
          throw fail('invalid');
        }
        st.fails = 0;
        st.session = `demo-${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        st.expires = now() + 3 * 3600_000;
        st.last = now();
        save();
        return { session: st.session, title: LESSON.title, student: 'นักเรียนทดลอง', expires: new Date(st.expires).toISOString() };
      });
    },

    load(session) {
      return later(() => {
        check(session);
        return {
          lesson: { ...LESSON },
          questions: QUESTIONS.map(({ id, at_second, type, text, options, points }) => ({
            id, at_second, type, text, options: options ? [...options] : null, points,
          })),
          progress: { max_watched: st.max, status: st.status },
          answered: QUESTIONS.filter((q) => st.answers[q.id]).map((q) => {
            const a = st.answers[q.id];
            return {
              question_id: q.id, correct: a.correct, attempt: a.attempt, points: a.points,
              reveal: finished(a) ? revealOf(q) : null,
            };
          }),
        };
      });
    },

    heartbeat(session, pos, state) {
      return later(() => {
        check(session);
        const t = now();
        const elapsed = Math.max(0, (t - st.last) / 1000) * speed;
        st.last = t;
        // 'ended' means the video reached its end while playing, so it counts like 'playing'.
        if (state === 'playing' || state === 'ended') {
          const cap = Math.min(elapsed, 120) * 1.25 + 2;
          const p = Math.max(0, Math.min(Number(pos) || 0, LESSON.duration));
          st.max = Math.max(st.max, Math.min(p, st.max + cap));
        }
        updateStatus();
        save();
        return { max_watched: st.max, status: st.status };
      });
    },

    answer(session, questionId, answer) {
      return later(() => {
        check(session);
        const q = QUESTIONS.find((x) => x.id === questionId);
        if (!q) throw fail('bad');
        const prev = st.answers[q.id];
        if (finished(prev)) {
          return { correct: prev.correct, attempt: prev.attempt, points: prev.points, finished: true, reveal: revealOf(q), explanation: q.explanation };
        }
        const attempt = (prev?.attempt ?? 0) + 1;
        const correct = isCorrect(q, answer);
        const points = correct ? (attempt === 1 ? q.points : q.points / 2) : 0;
        const a = { correct, attempt, points };
        st.answers[q.id] = a;
        updateStatus();
        save();
        const done = finished(a);
        return { correct, attempt, points, finished: done, reveal: done ? revealOf(q) : null, explanation: done ? q.explanation : null };
      });
    },
  };
}
