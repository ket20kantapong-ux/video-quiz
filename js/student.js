// Student flow. createFlow is DOM-free (tested in Node); mount() owns the DOM.
// Nothing here touches document/window at import time.
import { normalizeCid, validSid, fmtTime, clampSeek } from './lib/guard.js';

const NONE = Object.freeze({ type: 'none' });

/** The page trusts its own watched time up to this many seconds ahead of the database (heartbeat timing). */
// Above one heartbeat interval + margin: after a pause the server's allowance can trail the page by ~10 s.
export const BEHIND_SLACK = 15;
/** After this many failed heartbeats in a row the video is paused (the database is not counting). */
export const HB_FAIL_PAUSE = 3;
/** The entry button stays off this long after a "locked" answer (taps would only wait out the lock). */
export const LOCK_WAIT_MS = 8000;
/** National id field length: room for "1 - 2345 - 67890 - 12 - 3" and similar typing. */
export const CID_MAX = 40;

/**
 * The lesson state machine. Feed it player events; it answers with what to do.
 * onTime(pos)  -> { type: 'none' } | { type: 'seek', to } | { type: 'question', question }  ('question' = pause + show it)
 * onState(s)   -> { type: 'none' } | { type: 'pause' }  (pause = a question is still open)
 * answered(id, result) records an answer result ({ correct, attempt, finished }).
 * @param {{ questions: Array, duration: number, maxWatched?: number, previous?: Array }} opts
 */
export function createFlow({ questions, duration, maxWatched = 0, previous = [] }) {
  let qs = [...(questions ?? [])].sort((a, b) => a.at_second - b.at_second);
  const done = new Set(
    (previous ?? []).filter((a) => a.correct || a.attempt >= 2).map((a) => a.question_id),
  );
  const shown = new Set();
  let max = Math.max(0, Math.min(Number(maxWatched) || 0, duration));
  let state = 'paused';
  let open = null;

  return {
    onTime(pos) {
      if (state === 'ad') return NONE; // an ad's clock is not the lesson's clock
      const p = Number(pos) || 0;
      const back = clampSeek(p, max);
      if (back !== null) return { type: 'seek', to: back };
      if (p > max) max = Math.min(p, duration);
      if (open) return NONE;
      const q = qs.find((x) => !done.has(x.id) && !shown.has(x.id) && x.at_second <= p);
      if (!q) return NONE;
      open = q;
      shown.add(q.id);
      return { type: 'question', question: q };
    },
    onState(s) {
      state = s;
      if (s === 'playing' && open) return { type: 'pause' };
      return NONE;
    },
    answered(id, result) {
      if (result && result.finished) {
        done.add(id);
        if (open && open.id === id) open = null;
      }
    },
    /**
     * The video ended: a question the clock never reached (stored duration longer than the real clip, or
     * added by the owner during the round) opens now, one at a time. -> NONE | { type: 'question', question }
     */
    atEnd() {
      if (open) return NONE;
      const q = qs.find((x) => !done.has(x.id) && !shown.has(x.id));
      if (!q) return NONE;
      open = q;
      shown.add(q.id);
      return { type: 'question', question: q };
    },
    /**
     * The database's max_watched (heartbeat / lesson_load reply). `at` = the position the page reported,
     * `sent` = the state the heartbeat was sent with. Only a beat the server counts ('playing' / 'ended')
     * can show lost time: a 'paused' beat (or a lesson reload) leaves max_watched at the last playing beat.
     * When such a beat finds the database more than BEHIND_SLACK s behind (heartbeats lost while playing),
     * the page's watched time drops to the database's, an open question it cannot accept yet
     * (at_second > max + 2) closes and pops again when reached. -> NONE | { type: 'seek', to }
     */
    server(serverMax, at, sent) {
      const m = Number(serverMax);
      if (!Number.isFinite(m)) return NONE;
      if (sent !== 'playing' && sent !== 'ended') return NONE;
      const a = Math.max(0, Number(at) || 0);
      if (Math.min(a, max) - m <= BEHIND_SLACK) return NONE;
      max = Math.max(0, Math.min(m, duration));
      if (open && open.at_second > max + 2) {
        shown.delete(open.id);
        open = null;
      }
      const back = clampSeek(a, max);
      return back !== null ? { type: 'seek', to: back } : NONE;
    },
    /**
     * The lesson's questions changed while watching (owner edited during the round): use the new list.
     * An open question that no longer exists closes. -> { closedOpen }
     */
    setQuestions(list) {
      qs = [...(list ?? [])].sort((a, b) => a.at_second - b.at_second);
      const ids = new Set(qs.map((x) => x.id));
      let closedOpen = false;
      if (open && !ids.has(open.id)) {
        open = null;
        closedOpen = true;
      }
      return { closedOpen };
    },
    /** Server truth (lesson_load's `answered`): finished questions become done, an open one closes. */
    sync(answered) {
      for (const a of answered ?? []) {
        if (a && (a.correct || a.attempt >= 2)) this.answered(a.question_id, { finished: true });
      }
    },
    nextQuestion() {
      return open ?? qs.find((x) => !done.has(x.id)) ?? null;
    },
    canResume() {
      return open === null;
    },
    maxWatched() {
      return max;
    },
    isDone(id) {
      return done.has(id);
    },
    openQuestion() {
      return open;
    },
  };
}

/**
 * After an answer whose reply was lost (net / timeout / a second 'bad'), the server may or may
 * not have recorded it, and answer_question is not idempotent. Decide from the server's
 * `answered` rows (lesson_load) instead of resending blindly.
 * @param {Array} answered  lesson_load().answered
 * @param {string} id  the question
 * @param {number} before  attempts this page knew of before the lost send
 * @returns {{kind: 'none'|'retry'|'finished', recorded: boolean, attempt: number, result?: object}}
 *   none = no attempt on the server (resend is safe); retry = 1 attempt used, one left;
 *   finished = correct or 2 attempts (close the sheet with `result`). recorded = the lost send counted.
 */
export function reconcileAnswer(answered, id, before = 0) {
  const a = (answered ?? []).find((x) => x && x.question_id === id);
  if (!a || !(Number(a.attempt) > 0)) return { kind: 'none', recorded: false, attempt: 0 };
  const attempt = Number(a.attempt);
  const finished = !!a.correct || attempt >= 2;
  const result = {
    correct: !!a.correct, attempt, points: Number(a.points) || 0, finished,
    reveal: finished ? (a.reveal ?? null) : null, explanation: null,
  };
  return { kind: finished ? 'finished' : 'retry', recorded: attempt > (Number(before) || 0), attempt, result };
}

/** Wait before the second server check when the first one found nothing new (see recheck). */
export const RECHECK_MS = 1500;

/**
 * An aborted answer request can still land on the server a moment after the first check said
 * "nothing recorded"; the student would then answer again and use 2 attempts. So a first check
 * that found nothing new is checked once more after RECHECK_MS before the student may resend.
 * @param {{kind: string, recorded: boolean}} rc  reconcileAnswer() result
 * @param {number} checks  how many server checks were made so far (1 after the first)
 * @returns {boolean} true = wait and check again
 */
export function recheck(rc, checks) {
  return !!rc && rc.kind !== 'finished' && !rc.recorded && checks < 2;
}

// ---------------------------------------------------------------- DOM part

const MESSAGES = {
  invalid: 'ข้อมูลไม่ถูกต้อง ตรวจรหัสรอบ รหัสนักเรียน และเลขประจำตัวประชาชนอีกครั้ง',
  locked: 'กรอกผิดหลายครั้ง ระบบล็อกไว้ 15 นาที ลองใหม่ภายหลัง',
  closed: 'รอบนี้ปิดแล้ว ติดต่อครูเพื่อขอเปิดรอบใหม่',
  replaced: 'เข้าใช้งานจากอุปกรณ์อื่น หน้านี้จึงหยุดทำงาน ความคืบหน้ายังอยู่ เข้าใหม่ได้',
  expired: 'หมดเวลาของรอบนี้แล้ว ความคืบหน้าบันทึกไว้แล้ว',
  bad: 'ข้อมูลที่ส่งไม่ถูกต้อง ลองใหม่อีกครั้ง',
  net: 'เชื่อมต่อไม่ได้ ลองอีกครั้ง',
};
const NETWORK_MSG = 'เชื่อมต่อไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่อีกครั้ง';
const HB_PAUSE_MSG = 'เชื่อมต่อไม่ได้ จึงหยุดวิดีโอไว้ก่อน (ระบบยังไม่นับเวลาที่ดู) กดเล่นต่อเมื่ออินเทอร์เน็ตกลับมา';
const behindMsg = (sec) => `ระบบบันทึกเวลาที่ดูได้ถึง ${fmtTime(sec)} (อินเทอร์เน็ตหลุดระหว่างดู) กดเล่นเพื่อดูต่อจากตรงนั้น`;
// These end the lesson: the student must sign in again.
const STOP_CODES = new Set(['replaced', 'expired', 'closed', 'invalid']);

/** Thai message for an API error (by its .code). */
export function messageFor(err) {
  return MESSAGES[err && err.code] ?? NETWORK_MSG;
}

// Static icon markup only (never data).
const ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.5" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.5" fill="currentColor"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7M8 12h12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  cross: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5.5" y="10.5" width="13" height="9" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
  spark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M4 20L20 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  replay: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

function icon(name, cls = 'ic') {
  const s = document.createElement('span');
  s.className = cls;
  s.innerHTML = ICONS[name];
  return s;
}

/** h('div', { class, text, attrs, on }, ...children) — text always through textContent. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text != null) el.textContent = String(props.text);
  for (const [k, v] of Object.entries(props.attrs ?? {})) {
    if (v === false || v == null) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const [k, fn] of Object.entries(props.on ?? {})) el.addEventListener(k, fn);
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const TYPE_LABEL = { mc: 'เลือกตอบ', tf: 'ถูก / ผิด', short: 'ตอบสั้น' };

function pointsText(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * @param {HTMLElement} root
 * @param {{ api, createSource, demo?: boolean, code?: string, storage?: Storage|null, sessionKey?: string }} opts
 */
export function mount(root, { api, createSource, demo = false, code = '', storage, sessionKey = 'vq-session' }) {
  let store = storage;
  if (store === undefined) {
    try {
      store = window.sessionStorage;
    } catch {
      store = null;
    }
  }
  const getSession = () => {
    try {
      return store?.getItem(sessionKey) || null;
    } catch {
      return null;
    }
  };
  const setSession = (v) => {
    try {
      if (v) store?.setItem(sessionKey, v);
      else store?.removeItem(sessionKey);
    } catch {
      /* private mode: the session just is not remembered */
    }
  };

  let teardown = () => {};

  const show = (screen) => {
    teardown();
    teardown = () => {};
    root.replaceChildren(screen);
    window.scrollTo(0, 0);
  };

  const who = (student) => student || (demo ? 'นักเรียนทดลอง' : 'นักเรียน');

  function topbar(left = null, right = null) {
    return h('header', { class: 'topbar' },
      left ?? h('span', { class: 'brand' }, h('span', { class: 'brand-dot', attrs: { 'aria-hidden': 'true' } }), h('span', { text: 'วิดีโอบทเรียน' })),
      right ?? (demo ? h('span', { class: 'chip soft', text: 'โหมดทดลอง' }) : h('span')));
  }

  let leaveEnd = null; // an open "leave the lesson?" box: closes when the page stops for another reason
  function stopWith(e) {
    leaveEnd?.(false);
    setSession(null);
    entry(messageFor(e));
  }

  /** "Leave the lesson?" — the session token lives only in this tab, so leaving means typing everything again. */
  function confirmLeave() {
    return new Promise((resolve) => {
      let scrim = null;
      const onKey = (ev) => {
        if (ev.key === 'Escape') end(false);
      };
      const end = (v) => {
        if (leaveEnd !== end) return;
        leaveEnd = null;
        scrim?.remove();
        // a question sheet may still be open under this box: keep the page locked for it
        if (!root.querySelector('.sheet-scrim')) document.body.classList.remove('sheet-open');
        document.removeEventListener('keydown', onKey);
        resolve(v);
      };
      leaveEnd?.(false);
      leaveEnd = end;
      const stay = h('button', { class: 'pill-btn wide', attrs: { type: 'button' }, on: { click: () => end(false) } },
        h('span', { text: 'ดูต่อ' }), icon('play'));
      const leave = h('button', { class: 'pill-btn outline wide', attrs: { type: 'button' }, on: { click: () => end(true) } },
        h('span', { text: 'ออกจากบทเรียน' }));
      scrim = h('div', { class: 'sheet-scrim' },
        h('section', { class: 'sheet', attrs: { role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'leave-t', 'aria-describedby': 'leave-d', tabindex: '-1' } },
          h('h2', { class: 'sheet-q', attrs: { id: 'leave-t' }, text: 'ออกจากบทเรียน?' }),
          h('p', { class: 'sheet-tries', attrs: { id: 'leave-d' }, text: 'ความคืบหน้าบันทึกไว้แล้ว ถ้าจะกลับมาดูต่อ ต้องกรอกรหัสรอบ รหัสนักเรียน และเลขประจำตัวประชาชนอีกครั้ง' }),
          h('div', { class: 'leave-actions' }, stay, leave)));
      root.append(scrim);
      document.body.classList.add('sheet-open');
      document.addEventListener('keydown', onKey);
      stay.focus({ preventScroll: true });
    });
  }

  // ------------------------------------------------------------ entry
  function entry(message = '') {
    const codeIn = h('input', {
      class: 'field-input code',
      attrs: {
        id: 'f-code', name: 'code', inputmode: 'text', autocomplete: 'off', autocapitalize: 'characters',
        spellcheck: 'false', maxlength: '6', placeholder: 'เช่น AB12CD', required: true,
      },
    });
    codeIn.value = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    codeIn.addEventListener('input', () => {
      const v = codeIn.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (v !== codeIn.value) codeIn.value = v;
    });
    const sidIn = h('input', {
      class: 'field-input',
      attrs: {
        id: 'f-sid', name: 'sid', type: 'text', inputmode: 'numeric', autocomplete: 'off',
        maxlength: '5', placeholder: '5 หลัก', required: true,
      },
    });
    sidIn.addEventListener('input', () => {
      const v = sidIn.value.replace(/[๐-๙]/g, (c) => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(c))).replace(/[^0-9]/g, '').slice(0, 5);
      if (v !== sidIn.value) sidIn.value = v;
    });
    // The national id is a secret: hidden by default, shown only while the student asks.
    const cidIn = h('input', {
      class: 'field-input secret',
      attrs: {
        id: 'f-cid', name: 'cid', type: 'password', inputmode: 'numeric', autocomplete: 'off',
        autocapitalize: 'off', spellcheck: 'false', maxlength: String(CID_MAX), placeholder: '13 หลัก', required: true,
      },
    });
    const eye = h('button', {
      class: 'eye-btn', attrs: { type: 'button', 'aria-label': 'แสดงเลขประจำตัวประชาชน', 'aria-pressed': 'false', 'aria-controls': 'f-cid' },
    }, icon('eye'));
    eye.addEventListener('click', () => {
      const showing = cidIn.type === 'text';
      cidIn.type = showing ? 'password' : 'text';
      eye.setAttribute('aria-pressed', showing ? 'false' : 'true');
      eye.setAttribute('aria-label', showing ? 'แสดงเลขประจำตัวประชาชน' : 'ซ่อนเลขประจำตัวประชาชน');
      eye.replaceChildren(icon(showing ? 'eye' : 'eyeOff'));
    });
    const cidBox = h('div', { class: 'secret-box' }, cidIn, eye);
    const err = h('p', { class: 'form-error', attrs: { role: 'alert' }, text: message });
    const btn = h('button', { class: 'pill-btn wide', attrs: { type: 'submit' } }, h('span', { text: 'เข้าสู่บทเรียน' }), icon('arrow'));

    const field = (id, label, hint, input) => h('div', { class: 'field' },
      h('label', { class: 'field-label', attrs: { for: id } }, h('span', { text: label }), h('span', { class: 'field-hint', text: hint })),
      input);

    // novalidate: the input listeners above clean what is typed and submit() checks the lengths with
    // Thai messages, so the fields carry no `pattern` (it would never be checked).
    const form = h('form', { class: 'card glass entry-card', attrs: { novalidate: true, autocomplete: 'off' } },
      h('h2', { class: 'card-title', text: 'เข้าสู่บทเรียน' }),
      field('f-code', 'รหัสรอบ', 'ครูเป็นผู้ให้', codeIn),
      field('f-sid', 'รหัสนักเรียน', '5 หลัก', sidIn),
      field('f-cid', 'เลขประจำตัวประชาชน', '13 หลัก', cidBox),
      err,
      btn);

    if (demo) {
      const fill = h('button', {
        class: 'chip-btn', attrs: { type: 'button' }, text: 'กรอกข้อมูลทดลองให้',
        on: { click: () => { codeIn.value = 'DEMO01'; sidIn.value = '12345'; cidIn.value = '1-2345-67890-12-3'; err.textContent = ''; } },
      });
      const reset = h('button', {
        class: 'chip-btn ghost', attrs: { type: 'button' }, text: 'ล้างผลทดลอง',
        on: { click: () => { try { store?.removeItem('vq-demo'); } catch { /* ignore */ } location.reload(); } },
      });
      form.append(h('div', { class: 'demo-hint' },
        h('p', { text: 'โหมดทดลอง · รหัสรอบ DEMO01 · รหัสนักเรียน 12345 · เลขประจำตัว 1234567890123' }),
        h('div', { class: 'demo-actions' }, fill, reset)));
    }

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const c = codeIn.value.trim().toUpperCase();
      const sid = sidIn.value.trim();
      const cid = normalizeCid(cidIn.value);
      let bad = '';
      if (!/^[A-Z0-9]{6}$/.test(c)) bad = 'รหัสรอบต้องมี 6 ตัว (ตัวอักษรหรือตัวเลข)';
      else if (!validSid(sid)) bad = 'รหัสนักเรียนต้องเป็นตัวเลข 5 หลัก';
      else if (!cid) bad = 'เลขประจำตัวประชาชนต้องมี 13 หลัก';
      if (bad) {
        err.textContent = bad;
        return;
      }
      err.textContent = '';
      btn.disabled = true;
      btn.classList.add('busy');
      try {
        const r = await api.login({ code: c, sid, cid });
        setSession(r.session);
        await openLesson(r.session, r.student);
      } catch (e) {
        err.textContent = messageFor(e);
        btn.classList.remove('busy');
        if (e && e.code === 'locked') setTimeout(() => { btn.disabled = false; }, LOCK_WAIT_MS);
        else btn.disabled = false;
      }
    });

    show(h('main', { class: 'screen entry' },
      topbar(),
      h('section', { class: 'entry-hero' },
        h('p', { class: 'eyebrow', text: 'สวัสดี' }),
        h('h1', { class: 'display' }, 'เรียนจากวิดีโอ', h('br'), 'ตอบไปพร้อมกัน'),
        h('p', { class: 'lead', text: 'กรอกรหัสรอบที่ครูให้ รหัสนักเรียน และเลขประจำตัวประชาชน แล้วเริ่มดูได้เลย' }),
        h('ul', { class: 'chips', attrs: { 'aria-label': 'วิธีเรียน' } },
          h('li', { class: 'chip', text: 'ดูต่อเนื่อง ข้ามไม่ได้' }),
          h('li', { class: 'chip', text: 'ตอบได้ข้อละ 2 ครั้ง' }),
          h('li', { class: 'chip', text: 'กลับมาดูต่อจากเดิม' }))),
      form));
  }

  // ------------------------------------------------------------ lesson
  async function openLesson(session, student = '') {
    show(h('main', { class: 'screen loading' }, topbar(),
      h('div', { class: 'card glass loading-card' },
        h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }),
        h('p', { text: 'กำลังโหลดบทเรียน…' }))));
    let data;
    try {
      data = await api.load(session);
    } catch (e) {
      // Only a stop code ends the session; a dropped connection keeps it and offers a retry.
      if (STOP_CODES.has(e && e.code)) stopWith(e);
      else loadFailed(session, student, e);
      return;
    }
    const results = new Map(data.answered.map((a) => [a.question_id, a]));
    if (data.progress.status === 'complete') done(session, data, results, student);
    else lesson(session, data, results, student);
  }

  function loadFailed(session, student, e) {
    const retry = h('button', {
      class: 'pill-btn', attrs: { type: 'button' },
      on: { click: () => openLesson(session, student) },
    }, icon('replay'), h('span', { text: 'ลองอีกครั้ง' }));
    const out = h('button', {
      class: 'pill-btn outline', attrs: { type: 'button' },
      on: { click: () => { setSession(null); entry(); } },
    }, h('span', { text: 'กลับหน้าเข้าสู่บทเรียน' }));
    show(h('main', { class: 'screen loading' }, topbar(),
      h('div', { class: 'card glass retry-card', attrs: { role: 'alert' } },
        h('h2', { class: 'card-title', text: 'โหลดบทเรียนไม่ได้' }),
        h('p', { text: messageFor(e) }),
        h('p', { class: 'muted', text: 'ความคืบหน้ายังอยู่ กด "ลองอีกครั้ง" เมื่ออินเทอร์เน็ตกลับมา' }),
        h('div', { class: 'retry-actions' }, retry, out))));
    retry.focus();
  }

  function lesson(session, data, results, student) {
    const L = data.lesson;
    const duration = Number(L.duration) || 1;
    let qs = [...data.questions].sort((a, b) => a.at_second - b.at_second);
    const previous = [...results.values()];
    const flow = createFlow({ questions: qs, duration, maxWatched: data.progress.max_watched, previous });
    let srcState = 'paused';
    let status = data.progress.status;
    const wasComplete = status === 'complete';
    let source = null;
    let sheet = null;
    let sheetFor = null; // the question the open sheet belongs to
    let alive = true;
    let serverMax = Number(data.progress.max_watched) || 0; // what the database has counted (progress card)
    let hbFails = 0; // failed heartbeats in a row
    let keepNote = null; // a message that player events must not overwrite

    // --- elements
    const videoEl = h('div', { class: 'video-el' });
    const playBtn = h('button', { class: 'play-btn', attrs: { type: 'button', 'aria-label': 'เล่น' } }, icon('play'));
    const timeEl = h('span', { class: 'time' });
    const watched = h('div', { class: 'bar-watched' });
    const headEl = h('div', { class: 'bar-head' });
    const makeMarks = () => qs.map((q, i) => {
      const m = h('span', { class: 'bar-mark', attrs: { title: `คำถามที่ ${i + 1} · ${fmtTime(q.at_second)}` } });
      m.style.setProperty('--x', `${(Math.min(q.at_second, duration) / duration) * 100}%`);
      return m;
    });
    let marks = makeMarks();
    const track = h('div', {
      class: 'bar',
      attrs: {
        role: 'slider', tabindex: '0', 'aria-label': 'ตำแหน่งวิดีโอ (ย้อนกลับได้เฉพาะส่วนที่ดูแล้ว)',
        'aria-valuemin': '0', 'aria-valuemax': String(Math.round(duration)),
      },
    }, watched, ...marks, headEl);
    const IDLE_NOTE = 'ดูต่อเนื่องจนจบ เลื่อนย้อนกลับได้เฉพาะส่วนที่ดูแล้ว';
    const note = h('p', { class: 'player-note', text: IDLE_NOTE });
    const pctEl = h('span', { class: 'big-num' });
    const pctBar = h('span', { class: 'mini-fill' });
    const subEl = h('p', { class: 'muted' });
    const listEl = h('ol', { class: 'q-list' });
    const vidErrText = h('p', { class: 'vid-err-text' });
    const vidRetry = h('button', { class: 'pill-btn', attrs: { type: 'button' } }, icon('replay'), h('span', { text: 'ลองเล่นอีกครั้ง' }));
    const vidErr = h('div', { class: 'card pink vid-err', attrs: { role: 'alert', hidden: true } }, vidErrText, vidRetry);

    const logout = h('button', {
      class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'ออกจากบทเรียน', title: 'ออก' },
      on: {
        click: async () => {
          if (source) source.pause();
          if (!(await confirmLeave())) return;
          setSession(null);
          entry();
        },
      },
    }, icon('back'));

    show(h('main', { class: 'screen lesson' },
      topbar(logout, h('span', { class: 'chip soft', text: who(student) })),
      h('section', { class: 'lesson-head' },
        h('p', { class: 'eyebrow', text: 'บทเรียน' }),
        h('h1', { class: 'display', text: L.title }),
        h('ul', { class: 'chips' },
          h('li', { class: 'chip dark', text: `วิดีโอ ${fmtTime(duration)} นาที` }),
          h('li', { class: 'chip', text: `${qs.length} คำถาม` }),
          h('li', { class: 'chip', text: 'ความเร็ว 1x' }))),
      h('div', { class: 'lesson-grid' },
        h('section', { class: 'player-col' },
          h('div', { class: 'video' }, videoEl),
          h('div', { class: 'controls' }, playBtn, h('div', { class: 'bar-wrap' }, track), timeEl),
          note,
          vidErr),
        h('aside', { class: 'side-col' },
          h('section', { class: 'card white progress-card', attrs: { 'aria-label': 'ความคืบหน้า' } },
            h('div', { class: 'pc-top' }, h('span', { class: 'label', text: 'ความคืบหน้า' }), icon('spark', 'round-ic')),
            pctEl,
            h('span', { class: 'mini-bar', attrs: { 'aria-hidden': 'true' } }, pctBar),
            subEl,
            h('span', { class: 'pc-ring', attrs: { 'aria-hidden': 'true' } })),
          h('section', { class: 'card lilac list-card' },
            h('h2', { class: 'card-title', text: 'คำถามในบทเรียน' }),
            listEl)))));

    // --- rendering
    const doneCount = () => qs.filter((q) => flow.isDone(q.id)).length;
    let lastIcon = '';
    function paint() {
      const pos = source ? source.pos() : flow.maxWatched();
      const max = flow.maxWatched();
      watched.style.width = `${(max / duration) * 100}%`;
      headEl.style.left = `${(pos / duration) * 100}%`;
      track.setAttribute('aria-valuenow', String(Math.round(pos)));
      track.setAttribute('aria-valuetext', `${fmtTime(pos)} จาก ${fmtTime(duration)}`);
      timeEl.textContent = `${fmtTime(pos)} / ${fmtTime(duration)}`;
      // the progress card shows what the database has counted, not the page's own number
      const saved = Math.max(0, Math.min(serverMax, duration));
      const pct = Math.min(100, Math.floor((saved / duration) * 100 + 1e-9));
      pctEl.textContent = `${pct}%`;
      pctBar.style.width = `${pct}%`;
      subEl.textContent = `บันทึกแล้ว ${fmtTime(saved)} จาก ${fmtTime(duration)} · ตอบแล้ว ${doneCount()} จาก ${qs.length} ข้อ`;
      const playing = srcState === 'playing';
      const name = playing ? 'pause' : 'play';
      if (name !== lastIcon) {
        playBtn.replaceChildren(icon(name));
        playBtn.setAttribute('aria-label', playing ? 'หยุด' : 'เล่น');
        lastIcon = name;
      }
      marks.forEach((m, i) => m.classList.toggle('done', !!qs[i] && flow.isDone(qs[i].id)));
    }

    function setNote(text, keep = false) {
      note.textContent = text;
      keepNote = keep ? text : null;
    }

    /** The database's max_watched arrived (`at` = the position the page reported). */
    function applyServer(m, at, sent) {
      const v = Number(m);
      if (!Number.isFinite(v)) return;
      serverMax = v;
      const before = flow.openQuestion();
      const act = flow.server(v, at, sent);
      if (before && !flow.openQuestion() && sheetFor === before) closeSheet();
      if (act.type === 'seek') {
        if (source) {
          source.pause();
          source.seek(act.to);
        }
        setNote(behindMsg(v), true);
      }
    }

    /** A fresh lesson_load: new / edited / deleted questions, answers and the database's time. */
    function refreshFrom(d, at) {
      for (const a of d.answered ?? []) results.set(a.question_id, a);
      const sig = (list) => JSON.stringify(list.map((q) => [q.id, q.at_second, q.type, q.text, q.options ?? null, q.points]));
      const next = [...(d.questions ?? [])].sort((a, b) => a.at_second - b.at_second);
      if (sig(next) !== sig(qs)) {
        qs = next;
        const r = flow.setQuestions(qs);
        marks.forEach((m) => m.remove());
        marks = makeMarks();
        headEl.before(...marks);
        if (r.closedOpen) {
          closeSheet();
          setNote('ครูแก้ไขคำถามในบทเรียนนี้ คำถามที่เปิดอยู่ถูกลบแล้ว ดูต่อได้เลย', true);
        }
      }
      flow.sync(d.answered);
      applyServer(d.progress?.max_watched, at);
      paintList(true);
      paint();
    }

    // The video ended but the database says "not complete": reload the lesson (the owner may have added a
    // question) and open what is left; a question the clock never reached opens here (final review I-1, I-5).
    let checkingEnd = false;
    async function checkEnd() {
      if (!alive || checkingEnd || finishing || sheet || !flow.canResume()) return;
      checkingEnd = true;
      try {
        const at = source ? source.pos() : flow.maxWatched();
        const d = await api.load(session);
        if (!alive) return;
        refreshFrom(d, at);
        if (d.progress?.status === 'complete') {
          finish();
          return;
        }
        const a = flow.atEnd();
        if (a.type === 'question' && !keepNote) openSheet(a.question);
      } catch (e) {
        if (!alive) return;
        if (STOP_CODES.has(e && e.code)) stopWith(e);
        else note.textContent = NETWORK_MSG;
      } finally {
        checkingEnd = false;
      }
    }

    let listKey = '';
    function paintList(force = false) {
      const open = flow.openQuestion();
      const max = flow.maxWatched();
      const key = qs.map((q) => `${q.at_second <= max + 0.01 ? 1 : 0}${flow.isDone(q.id) ? 1 : 0}${results.get(q.id)?.correct ? 1 : 0}`).join('') + (open ? open.id : '');
      if (!force && key === listKey) return;
      listKey = key;
      listEl.replaceChildren(...qs.map((q, i) => {
        const r = results.get(q.id);
        const isDone = flow.isDone(q.id);
        const reached = q.at_second <= max + 0.01;
        const isOpen = !!open && open.id === q.id;
        let cls = 'q-row';
        let badge;
        if (isDone && r && r.correct) {
          cls += ' ok';
          badge = icon('check', 'q-state');
        } else if (isDone) {
          cls += ' miss';
          badge = icon('cross', 'q-state');
        } else if (isOpen) {
          cls += ' now';
          badge = h('span', { class: 'q-state txt', text: 'ตอนนี้' });
        } else if (!reached) {
          cls += ' later';
          badge = icon('lock', 'q-state');
        } else {
          badge = h('span', { class: 'q-state' });
        }
        const btn = h('button', {
          class: cls,
          attrs: { type: 'button', disabled: !reached, 'aria-label': `คำถามที่ ${i + 1} เวลา ${fmtTime(q.at_second)}${reached ? '' : ' (ยังไม่ถึง)'}` },
          on: {
            click: () => {
              if (isOpen) openSheet(q);
              else if (reached && source && flow.canResume()) source.seek(Math.max(0, q.at_second - 2));
            },
          },
        },
        h('span', { class: 'q-play', attrs: { 'aria-hidden': 'true' } }, icon('play')),
        h('span', { class: 'q-body' },
          h('span', { class: 'q-title', text: `คำถามที่ ${i + 1} · ${TYPE_LABEL[q.type] ?? ''}` }),
          h('span', { class: 'q-text', text: q.text })),
        h('span', { class: 'q-time', text: fmtTime(q.at_second) }),
        badge);
        return h('li', {}, btn);
      }));
    }

    // --- heartbeat every 10 s; the database decides progress
    // One heartbeat at a time. heartbeat() joins the one in flight (the 10 s timer);
    // beatNow() waits for it and then sends its own (before a question / answer retry).
    let hbPromise = null;
    async function beat(state) {
      const st = state ?? (flow.canResume() ? srcState : 'paused');
      const at = source.pos();
      try {
        const r = await api.heartbeat(session, at, st);
        if (!alive) return;
        status = r.status;
        hbFails = 0;
        if (note.textContent === NETWORK_MSG || note.textContent === HB_PAUSE_MSG || keepNote === HB_PAUSE_MSG) setNote(IDLE_NOTE);
        applyServer(r.max_watched, at, st);
        paint();
        if (status === 'complete' && !wasComplete) finish();
        else if (srcState === 'ended' && status !== 'complete') checkEnd();
      } catch (e) {
        if (!alive) return;
        if (STOP_CODES.has(e && e.code)) {
          stopWith(e);
          return;
        }
        hbFails += 1;
        // the database is not counting: stop the video instead of letting the page run ahead of it
        if (hbFails >= HB_FAIL_PAUSE && source && srcState === 'playing') {
          source.pause();
          setNote(HB_PAUSE_MSG, true);
        } else if (note.textContent !== HB_PAUSE_MSG) {
          note.textContent = NETWORK_MSG;
        }
      }
    }
    function heartbeat(state) {
      if (!alive || !source) return Promise.resolve();
      if (hbPromise) return hbPromise;
      hbPromise = beat(state).finally(() => {
        hbPromise = null;
      });
      return hbPromise;
    }
    async function beatNow(state) {
      while (hbPromise) await hbPromise;
      return heartbeat(state);
    }

    let finishing = false;
    function finish() {
      if (!alive || finishing) return;
      finishing = true;
      api.load(session)
        .then((d) => done(session, d, new Map(d.answered.map((a) => [a.question_id, a])), student))
        .catch(() => done(session, { ...data, progress: { ...data.progress, status: 'complete' } }, results, student));
    }

    // --- question sheet (blocks resuming until the question is finished)
    function openSheet(q) {
      closeSheet();
      sheetFor = q;
      const i = qs.indexOf(q);
      const prev = results.get(q.id);
      const fb = h('p', { class: 'sheet-feedback', attrs: { role: 'status' } });
      const tries = h('p', { class: 'sheet-tries' });
      const setTries = (used) => {
        tries.textContent = used === 0
          ? 'ตอบได้ 2 ครั้ง · ถูกครั้งแรกได้คะแนนเต็ม'
          : `ตอบไปแล้ว ${used} ครั้ง · เหลืออีก 1 ครั้ง (ถูกได้ครึ่งคะแนน)`;
      };
      setTries(prev ? prev.attempt : 0);
      const answerBox = h('div', { class: 'answers' });
      const after = h('div', { class: 'sheet-after', attrs: { hidden: true } });

      let busy = false;
      let local = prev ? prev.attempt : 0; // attempts this sheet knows the server has

      function showWrong(chosen, text = 'ยังไม่ถูก ลองอีกครั้ง') {
        fb.textContent = text;
        fb.className = 'sheet-feedback warn';
        if (chosen) {
          chosen.classList.add('wrong');
          chosen.disabled = true;
        }
      }

      function showFinished(r) {
        answerBox.hidden = true;
        tries.hidden = true;
        fb.textContent = r.correct
          ? `ถูกต้อง ได้ ${pointsText(r.points)} จาก ${pointsText(q.points)} คะแนน`
          : 'ยังไม่ถูกทั้ง 2 ครั้ง ข้อนี้ได้ 0 คะแนน';
        fb.className = `sheet-feedback ${r.correct ? 'good' : 'bad'}`;
        const cont = h('button', {
          class: 'pill-btn wide', attrs: { type: 'button' },
          on: {
            click: () => {
              closeSheet();
              // at the end of the clip "continue" means: open what is left (or finish), not replay from 0
              if (srcState === 'ended') checkEnd();
              else if (source) source.play();
            },
          },
        }, h('span', { text: 'ดูต่อ' }), icon('play'));
        after.replaceChildren(...[
          !r.correct && r.reveal != null
            ? h('p', { class: 'reveal' }, h('span', { class: 'label', text: 'คำตอบที่ถูก' }), h('strong', { text: r.reveal }))
            : null,
          r.explanation ? h('p', { class: 'explain', text: r.explanation }) : null,
          cont,
        ].filter(Boolean));
        after.hidden = false;
        cont.focus();
        paintList();
        paint();
      }

      // The reply to an answer was lost (net / timeout / a second 'bad'). answer_question is not
      // idempotent, so never resend blindly: ask the server what it recorded, then show that.
      async function reconcile(chosen, checks = 0) {
        fb.textContent = 'กำลังตรวจสอบคำตอบกับระบบ…';
        fb.className = 'sheet-feedback';
        let d;
        try {
          if (checks > 0) await new Promise((r) => setTimeout(r, RECHECK_MS));
          if (!alive) return;
          d = await api.load(session);
        } catch (e) {
          if (!alive) return;
          if (STOP_CODES.has(e && e.code)) {
            stopWith(e);
            return;
          }
          // Still unknown: no answering until a check succeeds.
          answerBox.hidden = true;
          fb.textContent = 'เชื่อมต่อไม่ได้ ยังไม่ทราบว่าคำตอบถึงระบบหรือไม่ กด "ตรวจสอบอีกครั้ง" เมื่ออินเทอร์เน็ตกลับมา';
          fb.className = 'sheet-feedback warn';
          const again = h('button', { class: 'pill-btn wide', attrs: { type: 'button' } }, icon('replay'), h('span', { text: 'ตรวจสอบอีกครั้ง' }));
          again.addEventListener('click', async () => {
            if (busy) return;
            busy = true;
            again.disabled = true;
            try {
              await reconcile(chosen);
            } finally {
              busy = false;
            }
          });
          after.replaceChildren(again);
          after.hidden = false;
          return;
        }
        if (!alive) return;
        refreshFrom(d, source ? source.pos() : q.at_second);
        if (!sheet || sheetFor !== q) return; // the question was deleted, or the database is behind: sheet closed
        const rc = reconcileAnswer(d.answered, q.id, local);
        // nothing new yet: the lost request may still land, look once more before allowing a resend
        if (recheck(rc, checks + 1)) {
          await reconcile(chosen, checks + 1);
          return;
        }
        after.hidden = true;
        after.replaceChildren();
        if (rc.kind === 'finished') {
          local = rc.attempt;
          showFinished(rc.result);
          return;
        }
        answerBox.hidden = false;
        if (rc.kind === 'retry' && rc.recorded) showWrong(chosen);
        else showWrong(null, 'คำตอบยังไม่ถึงระบบ ตอบใหม่ได้');
        local = rc.attempt;
        setTries(rc.attempt);
        paintList();
        paint();
      }

      async function submit(value, chosen) {
        if (busy) return;
        busy = true;
        answerBox.classList.add('busy');
        fb.textContent = 'กำลังตรวจคำตอบ…';
        fb.className = 'sheet-feedback';
        try {
          let r;
          try {
            r = await api.answer(session, q.id, value);
          } catch (e) {
            if (!alive) return;
            if (STOP_CODES.has(e && e.code)) throw e;
            if (!(e && e.code === 'bad')) {
              await reconcile(chosen); // net: the attempt may or may not have been recorded
              return;
            }
            // 'bad' usually means the server has not seen us reach this second yet (a heartbeat
            // lost on the way): tell it where we are, then try once more.
            await beatNow('playing');
            if (!alive) return;
            try {
              r = await api.answer(session, q.id, value);
            } catch (e2) {
              if (!alive) return;
              if (STOP_CODES.has(e2 && e2.code)) throw e2;
              await reconcile(chosen); // still refused (e.g. already finished) or lost: server decides
              return;
            }
          }
          if (!alive) return;
          results.set(q.id, { question_id: q.id, correct: r.correct, attempt: r.attempt, points: r.points, reveal: r.reveal });
          flow.answered(q.id, r);
          local = r.attempt;
          if (!r.finished) {
            showWrong(chosen);
            setTries(r.attempt);
          } else {
            showFinished(r);
          }
        } catch (e) {
          if (STOP_CODES.has(e && e.code)) {
            stopWith(e);
            return;
          }
          fb.textContent = messageFor(e);
          fb.className = 'sheet-feedback warn';
        } finally {
          busy = false;
          answerBox.classList.remove('busy');
        }
      }

      if (q.type === 'mc' || q.type === 'tf') {
        const opts = q.type === 'mc' ? (q.options ?? []).map((t, k) => [t, k]) : [['ถูก', true], ['ผิด', false]];
        const letters = 'กขคง';
        answerBox.classList.add(q.type);
        for (const [t, v] of opts) {
          const b = h('button', { class: 'opt', attrs: { type: 'button' } },
            q.type === 'mc' ? h('span', { class: 'opt-key', text: letters[v] ?? '' }) : null,
            h('span', { class: 'opt-text', text: t }));
          b.addEventListener('click', () => submit(v, b));
          answerBox.append(b);
        }
      } else {
        const inp = h('input', { class: 'field-input', attrs: { type: 'text', autocomplete: 'off', placeholder: 'พิมพ์คำตอบ', 'aria-label': 'คำตอบ', maxlength: '200' } });
        const send = h('button', { class: 'pill-btn', attrs: { type: 'submit' } }, h('span', { text: 'ส่งคำตอบ' }));
        const f = h('form', { class: 'short-form' }, inp, send);
        f.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          if (!inp.value.trim()) {
            fb.textContent = 'พิมพ์คำตอบก่อนส่ง';
            fb.className = 'sheet-feedback warn';
            return;
          }
          await submit(inp.value, null);
          if (alive && !flow.isDone(q.id)) {
            inp.value = '';
            inp.focus();
          }
        });
        answerBox.append(f);
      }

      const titleId = `sheet-q-${i}`;
      sheet = h('div', { class: 'sheet-scrim' },
        h('section', { class: 'sheet', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' } },
          h('div', { class: 'sheet-top' },
            h('span', { class: 'chip dark', text: `คำถามที่ ${i + 1} จาก ${qs.length}` }),
            h('span', { class: 'chip', text: `${fmtTime(q.at_second)} · ${pointsText(q.points)} คะแนน` })),
          h('h2', { class: 'sheet-q', attrs: { id: titleId }, text: q.text }),
          tries,
          answerBox,
          fb,
          after));
      root.append(sheet);
      document.body.classList.add('sheet-open');
      sheet.querySelector('.sheet').focus({ preventScroll: true });
    }

    function closeSheet() {
      if (sheet) sheet.remove();
      sheet = null;
      sheetFor = null;
      document.body.classList.remove('sheet-open');
    }

    // --- player events
    function onState(s) {
      srcState = s;
      const act = flow.onState(s);
      if (act.type === 'pause' && source) source.pause();
      if (s === 'ended') beatNow('ended'); // never lost behind a heartbeat in flight
      if (s === 'playing' && keepNote) keepNote = null; // the student pressed play: the message has been read
      if (s === 'ad') note.textContent = 'กำลังเล่นโฆษณา ช่วงนี้ไม่นับเวลาและไม่มีคำถาม';
      else if (s === 'ended' && status !== 'complete') note.textContent = 'ดูจบแล้ว กำลังบันทึกผล…';
      else if (keepNote) note.textContent = keepNote;
      else if (note.textContent !== NETWORK_MSG) note.textContent = IDLE_NOTE;
      paint();
    }

    function onTime(pos) {
      if (!source) return; // a real player can fire before createSource() has returned
      const act = flow.onTime(pos);
      if (act.type === 'seek') {
        source.seek(act.to);
        return;
      }
      if (act.type === 'question') {
        source.pause();
        // Keep the watched time before the question: wait for any heartbeat in flight, then send
        // one from here, so the server knows this second is reached before the first answer.
        const q = act.question;
        note.textContent = 'กำลังบันทึกเวลาที่ดู…';
        beatNow('playing').then(() => {
          if (!alive || flow.openQuestion() !== q || sheetFor === q) return;
          if (note.textContent === 'กำลังบันทึกเวลาที่ดู…') note.textContent = IDLE_NOTE;
          openSheet(q);
        });
      }
      paint();
      paintList();
    }

    playBtn.addEventListener('click', () => {
      if (!source) return;
      if (!flow.canResume()) {
        openSheet(flow.openQuestion());
        return;
      }
      if (srcState === 'playing') source.pause();
      else source.play();
    });

    track.addEventListener('click', (ev) => {
      if (!source || !flow.canResume()) return;
      const r = track.getBoundingClientRect();
      const x = Math.min(Math.max(0, ev.clientX - r.left), r.width);
      source.seek(Math.min((x / r.width) * duration, flow.maxWatched()));
    });
    track.addEventListener('keydown', (ev) => {
      if (!source || !flow.canResume()) return;
      if (ev.key === 'ArrowLeft') source.seek(Math.max(0, source.pos() - 5));
      else if (ev.key === 'ArrowRight') source.seek(Math.min(flow.maxWatched(), source.pos() + 5));
      else return;
      ev.preventDefault();
    });

    const onVis = () => {
      if (document.hidden && source) source.pause();
    };
    document.addEventListener('visibilitychange', onVis);

    // The player failed (blocked, removed, network): say so, never advance anything.
    function onError(code) {
      if (!alive) return;
      srcState = 'paused';
      const tag = code != null && code !== '' ? ` (รหัส ${String(code).slice(0, 12)})` : '';
      vidErrText.textContent = `วิดีโอเล่นไม่ได้${tag} กด "ลองเล่นอีกครั้ง" ถ้ายังไม่ได้ให้แจ้งครู`;
      vidErr.hidden = false;
      paint();
    }

    function startSource() {
      vidErr.hidden = true;
      if (source) source.destroy();
      source = null;
      srcState = 'paused';
      try {
        source = createSource(videoEl, { videoId: L.youtube_id, duration, onState, onTime, onError });
      } catch {
        onError('');
        return;
      }
      // Resume from the last position the database confirmed.
      source.seek(flow.maxWatched());
      paint();
    }
    vidRetry.addEventListener('click', startSource);
    startSource();
    const timer = setInterval(() => heartbeat(), 10_000);

    teardown = () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
      closeSheet();
      if (source) source.destroy();
      source = null;
    };
    paintList(true);
    paint();
  }

  // ------------------------------------------------------------ done
  function done(session, data, results, student) {
    const qs = [...data.questions].sort((a, b) => a.at_second - b.at_second);
    const total = qs.reduce((s, q) => s + (Number(q.points) || 0), 0);
    const got = qs.reduce((s, q) => s + (Number(results.get(q.id)?.points) || 0), 0);
    const pct = total > 0 ? Math.round((got / total) * 100) : 100;
    const right = qs.filter((q) => results.get(q.id)?.correct).length;

    const rows = qs.map((q, i) => {
      const r = results.get(q.id);
      const ok = !!(r && r.correct);
      return h('li', { class: `r-row ${ok ? 'ok' : 'miss'}` },
        icon(ok ? 'check' : 'cross', 'r-ic'),
        h('span', { class: 'q-body' },
          h('span', { class: 'q-title' },
            `คำถามที่ ${i + 1} · ${fmtTime(q.at_second)}`,
            ok && r.attempt >= 2 ? h('span', { class: 'r-tag', text: 'ถูกครั้งที่ 2' }) : null),
          h('span', { class: 'q-text', text: q.text }),
          !ok && r && r.reveal != null ? h('span', { class: 'r-reveal', text: `คำตอบที่ถูก: ${r.reveal}` }) : null),
        h('span', { class: 'r-pts', text: `${pointsText(Number(r?.points) || 0)}/${pointsText(Number(q.points) || 0)}` }));
    });

    const again = h('button', {
      class: 'pill-btn outline', attrs: { type: 'button' },
      on: { click: () => lesson(session, data, results, student) },
    }, icon('replay'), h('span', { text: 'ดูวิดีโออีกครั้ง' }));
    const out = h('button', {
      class: 'pill-btn', attrs: { type: 'button' },
      on: { click: () => { setSession(null); entry(); } },
    }, h('span', { text: 'ออกจากบทเรียน' }), icon('arrow'));

    show(h('main', { class: 'screen done' },
      topbar(null, h('span', { class: 'chip soft', text: who(student) })),
      h('section', { class: 'lesson-head' },
        h('p', { class: 'eyebrow', text: 'เรียนจบแล้ว' }),
        h('h1', { class: 'display', text: data.lesson.title })),
      h('div', { class: 'done-grid' },
        h('section', { class: 'card white score-card', attrs: { 'aria-label': 'คะแนน' } },
          h('div', { class: 'pc-top' }, h('span', { class: 'label', text: 'คะแนนของคุณ' }), icon('spark', 'round-ic')),
          h('span', { class: 'big-num huge', text: `${pct}%` }),
          h('p', { class: 'muted', text: `ได้ ${pointsText(got)} จาก ${pointsText(total)} คะแนน · ตอบถูก ${right} จาก ${qs.length} ข้อ` }),
          h('span', { class: 'pc-ring', attrs: { 'aria-hidden': 'true' } })),
        h('section', { class: 'card mint done-note' },
          icon('check', 'round-ic'),
          h('h2', { class: 'card-title', text: 'ดูครบและตอบครบแล้ว' }),
          h('p', { class: 'muted', text: 'ระบบบันทึกผลให้ครูแล้ว ดูวิดีโอซ้ำได้ แต่คะแนนจะไม่เปลี่ยน' })),
        h('section', { class: 'card lilac list-card' },
          h('h2', { class: 'card-title', text: 'ผลรายข้อ' }),
          h('ol', { class: 'r-list' }, rows))),
      h('div', { class: 'done-actions' }, again, out)));
  }

  // ------------------------------------------------------------ start
  const saved = getSession();
  if (saved) openLesson(saved);
  else entry();
}
