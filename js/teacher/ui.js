// Shared DOM helpers for the owner page. Data is always set through textContent / attributes;
// innerHTML is used only for the static icon markup below (never for data).

const P = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
const ICONS = {
  book: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M4.5 5.5A2 2 0 0 1 6.5 3.5H19v15H6.5a2 2 0 0 0-2 2zM4.5 20.5v-15M8.5 7.5h6"/></svg>`,
  broadcast: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle ${P} cx="12" cy="12" r="2"/><path ${P} d="M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 19a10 10 0 0 1 0-14M19 5a10 10 0 0 1 0 14"/></svg>`,
  chart: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M4 20h16M7 16.5V11M12 16.5V6.5M17 16.5v-3.5"/></svg>`,
  people: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle ${P} cx="9" cy="8.5" r="3.2"/><path ${P} d="M3.5 19.5a5.5 5.5 0 0 1 11 0M15.5 5.6a3.2 3.2 0 0 1 0 6M17 14.2a5.5 5.5 0 0 1 3.5 5.3"/></svg>`,
  logout: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M14 4.5h4a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-4M10 16l-4-4 4-4M6 12h9"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M12 5v14M5 12h14"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7M10.5 11v5M13.5 11v5"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M4.5 19.5l1-4L15.8 5.2a1.8 1.8 0 0 1 2.5 0l.5.5a1.8 1.8 0 0 1 0 2.5L8.5 18.5zM13.5 7.5l3 3"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect ${P} x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path ${P} d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/></svg>`,
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M15 5l-7 7 7 7M8 12h12"/></svg>`,
  arrow: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M5 12h13M13 6l6 6-6 6"/></svg>`,
  check: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  cross: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M7 7l10 10M17 7L7 17"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M12 15.5V4.5M7.5 9L12 4.5 16.5 9M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/></svg>`,
  download: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M12 4.5v11M7.5 11L12 15.5 16.5 11M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/></svg>`,
  unlock: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect ${P} x="5.5" y="10.5" width="13" height="9" rx="2.5"/><path ${P} d="M8.5 10.5V8a3.5 3.5 0 0 1 6.8-1.2"/></svg>`,
  link: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>`,
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  stop: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect ${P} x="6" y="6" width="12" height="12" rx="2.5"/></svg>`,
  mail: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect ${P} x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path ${P} d="M4.5 7l7.5 6 7.5-6"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" aria-hidden="true"><path ${P} d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"/></svg>`,
};

export function icon(name, cls = 'ic') {
  const s = document.createElement('span');
  s.className = cls;
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] ?? '';
  return s;
}

/** h('div', { class, text, attrs, on, props }, ...children) — text always through textContent. */
export function h(tag, opt = {}, ...children) {
  const el = document.createElement(tag);
  if (opt.class) el.className = opt.class;
  if (opt.text != null) el.textContent = String(opt.text);
  for (const [k, v] of Object.entries(opt.attrs ?? {})) {
    if (v === false || v == null) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const [k, v] of Object.entries(opt.props ?? {})) el[k] = v;
  for (const [k, fn] of Object.entries(opt.on ?? {})) el.addEventListener(k, fn);
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Pill button with an optional icon. kind: '' (black) | 'outline' | 'soft' | 'danger'. */
export function btn(label, { icon: ic = null, kind = '', type = 'button', on = null, attrs = {}, small = false } = {}) {
  const cls = ['pill-btn', kind, small ? 'sm' : ''].filter(Boolean).join(' ');
  return h('button', { class: cls, attrs: { type, ...attrs }, on: on ? { click: on } : {} }, ic ? icon(ic) : null, h('span', { text: label }));
}

/** Round icon-only button with an accessible name. */
export function iconBtn(name, label, on, cls = 'icon-btn') {
  return h('button', { class: cls, attrs: { type: 'button', 'aria-label': label, title: label }, on: { click: on } }, icon(name));
}

/** Runs fn with the button busy (disabled) and restores it after. */
export async function busy(button, fn) {
  if (button.disabled) return undefined;
  button.disabled = true;
  button.classList.add('busy');
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.classList.remove('busy');
  }
}

export function field(label, input, hint = '') {
  const id = input.id || `f-${Math.random().toString(36).slice(2, 9)}`;
  input.id = id;
  return h('div', { class: 'field' },
    h('label', { class: 'field-label', attrs: { for: id } }, h('span', { text: label }), hint ? h('span', { class: 'field-hint', text: hint }) : null),
    input);
}

// ------------------------------------------------------------ toast + confirm

let toastBox = null;
export function toast(text, tone = '') {
  if (!toastBox || !toastBox.isConnected) {
    toastBox = h('div', { class: 't-toasts', attrs: { role: 'status', 'aria-live': 'polite' } });
    document.body.append(toastBox);
  }
  const t = h('div', { class: `t-toast ${tone}`, text });
  toastBox.append(t);
  setTimeout(() => t.remove(), tone === 'bad' ? 7000 : 3800);
}

/** Centered confirm box. Resolves true / false. Esc = no; outside taps do nothing. */
export function confirmBox(text, { ok = 'ยืนยัน', cancel = 'ยกเลิก', danger = false, title = '' } = {}) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const done = (v) => {
      scrim.remove();
      document.removeEventListener('keydown', onKey, true);
      if (prev && prev.focus) prev.focus();
      resolve(v);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
    const yes = btn(ok, { kind: danger ? 'danger' : '', on: () => done(true) });
    const box = h('div', { class: 't-dialog', attrs: { role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title || text, tabindex: '-1' } },
      title ? h('h2', { class: 'card-title', text: title }) : null,
      h('p', { class: 't-dialog-text', text }),
      h('div', { class: 't-dialog-actions' }, btn(cancel, { kind: 'outline', on: () => done(false) }), yes));
    const scrim = h('div', { class: 't-scrim' }, box);
    document.body.append(scrim);
    document.addEventListener('keydown', onKey, true);
    yes.focus();
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { class: 'sr-only', props: { value: text } });
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

export function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { attrs: { href: url, download: name } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ------------------------------------------------------------ dates (Bangkok)

export function fmtDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function fmtLeft(ms) {
  if (ms <= 0) return 'หมดเวลาแล้ว';
  const m = Math.round(ms / 60000);
  if (m < 60) return `เหลือ ${m} นาที`;
  const hrs = Math.floor(m / 60);
  if (hrs < 48) return `เหลือ ${hrs} ชม. ${m % 60} นาที`;
  return `เหลือ ${Math.floor(hrs / 24)} วัน`;
}

// ------------------------------------------------------------ SheetJS (loaded only when needed)

const SHEETJS = {
  src: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.mini.min.js',
  integrity: 'sha384-NG/W3xvO3ynQEcDQYIOcZTXRtwUs83cLv1FIl9PuqWPDuNhsMRF6wutlNLFwlb71',
};
let sheetPromise = null;
export function loadSheetJs() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (sheetPromise) return sheetPromise;
  sheetPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SHEETJS.src;
    s.integrity = SHEETJS.integrity;
    s.crossOrigin = 'anonymous';
    s.onload = () => (window.XLSX ? resolve(window.XLSX) : reject(new Error('xlsx')));
    s.onerror = () => {
      sheetPromise = null;
      reject(new Error('xlsx'));
    };
    document.head.append(s);
  });
  return sheetPromise;
}

/** el.replaceChildren(...) without the null / false entries (the native one would print "null"). */
export function fill(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c != null && c !== false));
  return el;
}
