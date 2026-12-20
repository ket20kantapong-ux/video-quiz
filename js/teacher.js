// Owner page: sign-in (e-mail link, Google when the project has it), the shell (bottom pill nav on
// phones, top pills >= 900 px) and a small hash router over the four screens.
// Screens live in js/teacher/*.js; data goes through the owner API (js/teacher.api.js or the demo one).
import { h, icon, iconBtn, btn, busy, field, toast, confirmBox } from './teacher/ui.js';
import { ownerMessage } from './lib/owner.js';
import { lessonsScreen } from './teacher/lessons.js';
import { roundsScreen } from './teacher/rounds.js';
import { resultsScreen } from './teacher/results.js';
import { studentsScreen } from './teacher/students.js';

const TABS = [
  { key: 'lessons', label: 'บทเรียน', icon: 'book', screen: lessonsScreen },
  { key: 'rounds', label: 'รอบ', icon: 'broadcast', screen: roundsScreen },
  { key: 'results', label: 'ผล', icon: 'chart', screen: resultsScreen },
  { key: 'students', label: 'นักเรียน', icon: 'people', screen: studentsScreen },
];

/** '#/results/abc' -> { tab: 'results', arg: 'abc' }; anything else -> lessons. A broken % escape -> arg null. */
export function parseRoute(hash) {
  const m = /^#\/([a-z]+)(?:\/([^/?#]+))?/.exec(String(hash ?? ''));
  const tab = m && TABS.some((t) => t.key === m[1]) ? m[1] : 'lessons';
  let arg = null;
  if (m && m[2]) {
    try { arg = decodeURIComponent(m[2]); } catch { arg = null; }
  }
  return { tab, arg };
}

/** Thai text for the error part of an auth redirect (#error=…&error_code=…), or ''. */
function authErrorText(hash) {
  const p = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  if (!p.get('error') && !p.get('error_code')) return '';
  if (/expired/i.test(p.get('error_code') ?? '')) return 'ลิงก์เข้าสู่ระบบหมดอายุหรือถูกใช้ไปแล้ว ขอลิงก์ใหม่อีกครั้ง';
  return 'เข้าสู่ระบบไม่สำเร็จ ลองขอลิงก์ใหม่อีกครั้ง';
}

/**
 * @param {HTMLElement} root
 * @param {{ api, createPreview, demo?: boolean, pageHref?: string, initialHash?: string }} opts
 */
export function mount(root, { api, createPreview, demo = false, pageHref = location.href, initialHash = '' }) {
  let current = null; // { destroy }
  let unsub = () => {};
  let signedIn = false;
  const cache = {};

  const brand = () => h('span', { class: 'brand' },
    h('span', { class: 'brand-dot', attrs: { 'aria-hidden': 'true' } }), h('span', { text: 'วิดีโอบทเรียน · ครู' }));

  const clean = () => {
    if (current?.destroy) current.destroy();
    current = null;
  };
  const show = (node) => {
    clean();
    root.replaceChildren(node);
  };

  const redirectTo = () => {
    const u = new URL(pageHref);
    u.hash = '';
    if (!demo) u.search = '';
    return u.href;
  };

  // ------------------------------------------------------------ signed out
  async function signInScreen(message = '') {
    signedIn = false;
    const email = h('input', {
      class: 'field-input', attrs: { type: 'email', autocomplete: 'email', inputmode: 'email', required: true, placeholder: 'อีเมลของคุณ', maxlength: '200' },
    });
    const err = h('p', { class: 'form-error', attrs: { role: 'alert' }, text: message });
    const send = btn('ส่งลิงก์เข้าสู่ระบบ', { icon: 'mail', type: 'submit' });
    send.classList.add('wide');
    const form = h('form', { class: 'card glass entry-card', attrs: { novalidate: true } },
      h('h2', { class: 'card-title', text: 'เข้าสู่ระบบ' }),
      field('อีเมล', email),
      err,
      send,
      h('p', { class: 'muted t-note', text: 'ระบบจะส่งลิงก์ไปที่อีเมล กดลิงก์บนเครื่องนี้เพื่อเข้าใช้งาน (ลิงก์ใช้ได้ครั้งเดียว)' }));
    const google = h('div', { class: 't-google', attrs: { hidden: true } },
      h('div', { class: 't-or', text: 'หรือ' }),
      btn('เข้าด้วยบัญชี Google', { kind: 'outline', on: async (e) => {
        await busy(e.currentTarget, async () => {
          try { await api.signInGoogle(redirectTo()); } catch (x) { err.textContent = ownerMessage(x); }
        });
      } }));
    form.append(google);
    api.providers().then((p) => { if (p.google) google.hidden = false; }).catch(() => {});

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const v = email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
        err.textContent = 'กรอกอีเมลให้ถูกต้อง';
        email.focus();
        return;
      }
      err.textContent = '';
      await busy(send, async () => {
        try {
          await api.sendLink(v, redirectTo());
          form.replaceChildren(
            h('span', { class: 'round-ic t-sent' }, icon('mail')),
            h('h2', { class: 'card-title', text: 'ตรวจอีเมลของคุณ' }),
            h('p', { class: 'muted', text: 'ถ้าอีเมลนี้มีสิทธิ์ใช้งาน จะได้รับลิงก์เข้าสู่ระบบภายในไม่กี่นาที (ดูในกล่องจดหมายขยะด้วย)' }),
            btn('ส่งอีกครั้ง / ใช้อีเมลอื่น', { kind: 'outline', on: () => signInScreen() }));
        } catch (x) {
          err.textContent = x.code === 'check'
            ? 'ขอลิงก์บ่อยเกินไป รอสักครู่แล้วลองใหม่'
            : 'ส่งลิงก์ไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง';
        }
      });
    });

    show(h('main', { class: 'screen entry t-signin' },
      h('header', { class: 'topbar' }, brand(), demo ? h('span', { class: 'chip soft', text: 'โหมดทดลอง' }) : h('span')),
      h('section', { class: 'entry-hero' },
        h('p', { class: 'eyebrow', text: 'สำหรับครู' }),
        h('h1', { class: 'display' }, 'จัดการบทเรียน', h('br'), 'วิดีโอของคุณ'),
        h('p', { class: 'lead', text: 'สร้างบทเรียนจาก YouTube ใส่คำถามตามเวลา เปิดรอบให้นักเรียน และดูผลรายห้อง' }),
        h('ul', { class: 'chips', attrs: { 'aria-label': 'ทำอะไรได้บ้าง' } },
          h('li', { class: 'chip', text: 'คำถามแทรกในคลิป' }),
          h('li', { class: 'chip', text: 'รหัสรอบ 6 ตัว' }),
          h('li', { class: 'chip', text: 'ส่งออก Excel' }))),
      form));
  }

  function notOwnerScreen(email) {
    show(h('main', { class: 'screen t-plain' },
      h('header', { class: 'topbar' }, brand(), h('span')),
      h('div', { class: 'card glass t-narrow' },
        h('h1', { class: 'card-title', text: 'บัญชีนี้ไม่ใช่เจ้าของระบบ' }),
        h('p', { class: 'muted', text: `เข้าสู่ระบบอยู่ด้วย ${email || 'บัญชีนี้'} ซึ่งไม่มีสิทธิ์จัดการบทเรียน` }),
        // signedIn is false here, so onAuth(null) does nothing: go back to sign-in ourselves
        btn('ออกจากระบบ', { icon: 'logout', on: () => api.signOut().catch(() => {}).then(() => signInScreen()) }))));
  }

  function loadingScreen(text = 'กำลังโหลด…') {
    show(h('main', { class: 'screen t-plain' },
      h('header', { class: 'topbar' }, brand(), h('span')),
      h('div', { class: 'card glass loading-card' }, h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('p', { text }))));
  }

  // ------------------------------------------------------------ signed in
  let shell = null;
  let mainEl = null;
  let navLinks = [];

  function buildShell(email) {
    navLinks = TABS.map((t) => h('a', { class: 't-nav-link', attrs: { href: `#/${t.key}`, 'data-tab': t.key } },
      icon(t.icon), h('span', { text: t.label })));
    mainEl = h('div', { class: 't-view' });
    shell = h('div', { class: 'screen t-shell' },
      h('header', { class: 'topbar' },
        brand(),
        h('div', { class: 't-top-right' },
          demo ? h('span', { class: 'chip soft', text: 'โหมดทดลอง' }) : null,
          h('span', { class: 'chip soft t-email', text: email, attrs: { title: email } }),
          iconBtn('logout', 'ออกจากระบบ', async () => {
            if (await confirmBox('ออกจากระบบตอนนี้?', { ok: 'ออกจากระบบ' })) api.signOut();
          }))),
      h('nav', { class: 't-nav', attrs: { 'aria-label': 'เมนูหลัก' } }, navLinks),
      mainEl);
    show(shell);
  }

  const ctx = {
    api, demo, toast, confirm: confirmBox, cache, pageHref,
    go: (hash) => { if (location.hash === hash) route(); else location.hash = hash; },
    createPreview,
    /** Shared error path: shows the Thai message; a lost session goes back to sign-in. */
    fail(e, what) {
      if (e && (e.code === 'auth' || e.code === 'forbidden')) {
        toast(ownerMessage(e), 'bad');
        if (e.code === 'auth') signInScreen(ownerMessage(e));
        return;
      }
      toast(ownerMessage(e, what), 'bad');
    },
  };

  function route() {
    if (!signedIn || !mainEl) return;
    const { tab, arg } = parseRoute(location.hash);
    for (const a of navLinks) {
      const on = a.dataset.tab === tab;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    if (current?.destroy) current.destroy();
    const def = TABS.find((t) => t.key === tab);
    current = def.screen(ctx, arg) ?? null;
    mainEl.replaceChildren(current?.node ?? h('div'));
    window.scrollTo(0, 0);
    const head = mainEl.querySelector('h1');
    if (head) { head.setAttribute('tabindex', '-1'); head.focus({ preventScroll: true }); }
  }

  // INITIAL_SESSION (onAuth) and getSession() both arrive at start: check the owner once at a time
  let entering = false;
  async function enter(session) {
    if (!session) return signInScreen();
    if (entering || signedIn) return;
    entering = true;
    loadingScreen('กำลังตรวจสิทธิ์…');
    let ok;
    try {
      ok = await api.isOwner();
    } catch (e) {
      entering = false;
      if (e && e.code === 'auth') {
        // the stored session is no longer valid: drop it and ask to sign in again
        api.signOut().catch(() => {});
        return signInScreen(ownerMessage(e));
      }
      show(h('main', { class: 'screen t-plain' },
        h('header', { class: 'topbar' }, brand(), h('span')),
        h('div', { class: 'card glass t-narrow' },
          h('p', { text: ownerMessage(e) }),
          btn('ลองอีกครั้ง', { icon: 'refresh', on: () => enter(session) }))));
      return;
    }
    entering = false;
    if (!ok) return notOwnerScreen(session.email);
    signedIn = true;
    if (!/^#\/[a-z]/.test(location.hash)) history.replaceState(null, '', `${location.pathname}${location.search}#/lessons`);
    buildShell(session.email);
    route();
  }

  window.addEventListener('hashchange', route);
  unsub = api.onAuth((s) => {
    if (s && !signedIn) enter(s);
    if (!s && signedIn) { signedIn = false; signInScreen(); }
  });

  loadingScreen();
  api.getSession().then((s) => {
    const err = authErrorText(initialHash);
    if (!s && err) {
      history.replaceState(null, '', `${location.pathname}${location.search}`);
      return signInScreen(err);
    }
    return enter(s);
  }).catch(() => signInScreen());

  return { destroy() { clean(); unsub(); window.removeEventListener('hashchange', route); } };
}
