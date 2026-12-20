// Tiny Chrome DevTools Protocol client shared by tools/shot.mjs and tools/e2e.mjs (Node built-ins only).
// Chrome: env CHROME_PATH, else the usual Windows install paths.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts headless Chrome with a temporary profile. extraArgs are added to the command line. */
export async function launch(extraArgs = []) {
  const exe = CANDIDATES.find((p) => existsSync(p));
  if (!exe) throw new Error('Chrome not found: set CHROME_PATH');
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vq-shot-'));
  const proc = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', `--user-data-dir=${profile}`, '--remote-debugging-port=0', ...extraArgs, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) {
        clearTimeout(t);
        resolve(m[1]);
      }
    });
    proc.on('exit', () => reject(new Error('Chrome exited early')));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let next = 1;
  const waiting = new Map();
  const listeners = new Set();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const once = (method, sessionId, ms = 20000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { listeners.delete(fn); reject(new Error(`timeout ${method}`)); }, ms);
    const fn = (m) => {
      if (m.method === method && m.sessionId === sessionId) {
        clearTimeout(t);
        listeners.delete(fn);
        resolve(m.params);
      }
    };
    listeners.add(fn);
  });
  const close = async () => {
    try { await send('Browser.close'); } catch { /* already gone */ }
    ws.close();
    await Promise.race([new Promise((r) => proc.once('exit', r)), sleep(3000)]);
    if (proc.exitCode === null) proc.kill();
    await sleep(300);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  };
  // every event of this method, for the life of the browser
  const on = (method, fn) => listeners.add((m) => { if (m.method === method) fn(m.params, m.sessionId); });
  return { send, once, on, close };
}

export async function evaluate(cdp, sid, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sid);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

// ---- in-page checks shared by shot.mjs and e2e.mjs
// Hit area = the box, grown by an absolutely positioned ::before with negative insets (e.g. the seek bar).
export const SMALL_TARGETS = `(() => {
  const out = [];
  const sel = 'button:not(:disabled), input, select, a[href], [role=slider], [role=button]';
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (!r.width || !r.height || st.visibility === 'hidden') continue;
    let w = r.width;
    let h = r.height;
    const b = getComputedStyle(el, '::before');
    if (b.content !== 'none' && b.position === 'absolute') {
      const px = (v) => (v.endsWith('px') ? -Math.min(0, parseFloat(v)) : 0);
      h += px(b.top) + px(b.bottom);
      w += px(b.left) + px(b.right);
    }
    if (h < 44 || w < 44) out.push((el.getAttribute('role') || el.className || el.tagName) + ' ' + Math.round(w) + 'x' + Math.round(h));
  }
  return out;
})()`;

export const OVERFLOWING = 'window.__overflowing ? window.__overflowing() : ["(page has no ?selfcheck=1)"]';
