// Drives spike/ads.html in headless Chrome and saves its log.
//   node tools/serve.mjs   (in another terminal: http://127.0.0.1:5190/)
//   node spike/run.mjs "<query>" <out.json> [shots-dir]
// e.g. node spike/run.mjs "ids=dQw4w9WgXcQ&durs=213&secs=60" shots/spike-run1.json
// SPIKE_HEADED=1 opens a normal (visible) Chrome window instead of headless.
// Also counts ad-related network requests made by the player frames (host + path only, no query),
// and with a shots-dir saves a screenshot every 5 s so an ad on screen can be seen.
// Probe: 20 s into each video it seeks +30 s, then 3 s later back to where it was.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);
const AD_RE = /doubleclick\.net|googlesyndication|googleadservices|\/pagead\/|\/api\/stats\/ads|\/ptracking|get_midroll|ad_break|adformat|\/ads\b|imasdk/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [query = 'ids=dQw4w9WgXcQ', outFile = 'spike-log.json', shotsDir] = process.argv.slice(2);
const exe = CANDIDATES.find((p) => existsSync(p));
if (!exe) throw new Error('Chrome not found: set CHROME_PATH');
const profile = await mkdtemp(path.join(os.tmpdir(), 'vq-spike-'));
const proc = spawn(exe, [
  ...(process.env.SPIKE_HEADED ? [] : ['--headless=new']), '--no-first-run', '--no-default-browser-check', '--mute-audio',
  '--autoplay-policy=no-user-gesture-required', '--window-size=900,900',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

const wsUrl = await new Promise((resolve, reject) => {
  let buf = '';
  const t = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
  proc.stderr.on('data', (d) => {
    buf += d;
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) { clearTimeout(t); resolve(m[1]); }
  });
});
const ws = new WebSocket(wsUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let next = 1;
const waiting = new Map();
const net = { ad: new Map(), frames: 0, total: 0 };
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = next++;
  waiting.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && waiting.has(msg.id)) {
    const { resolve, reject } = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    return;
  }
  if (msg.method === 'Target.attachedToTarget') {
    const child = msg.params.sessionId;
    net.frames += 1;
    send('Network.enable', {}, child).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, child).catch(() => {});
    send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {});
  } else if (msg.method === 'Network.requestWillBeSent') {
    net.total += 1;
    let u;
    try { u = new URL(msg.params.request.url); } catch { return; }
    if (u.hostname === '127.0.0.1') return; // our own page (its name contains /ads)
    const key = `${u.host}${u.pathname}`;
    if (AD_RE.test(key)) net.ad.set(key, (net.ad.get(key) || 0) + 1);
  }
};

const evaluate = async (sid, expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sid);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

let result;
try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: sid } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sid);
  await send('Runtime.enable', {}, sid);
  await send('Network.enable', {}, sid);
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sid);
  await send('Page.navigate', { url: `http://127.0.0.1:5190/spike/ads.html?${query}` }, sid);
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  const t0 = Date.now();
  let lastShot = 0;
  const probed = new Set();
  for (;;) {
    await sleep(1000);
    const st = await evaluate(sid, `(() => { const s = window.__spike; if (!s) return null;
      const l = s.log; const last = [...l].reverse().find((e) => e.ev === 'tick');
      return { done: s.done, n: l.length, vid: last && last.vid, time: last && last.time }; })()`).catch(() => null);
    if (st && st.done) break;
    if (Date.now() - t0 > 30 * 60 * 1000) break;
    // seek probe (not in mode=source)
    if (st && st.vid && !query.includes('mode=source') && !probed.has(st.vid) && st.time > 20) {
      probed.add(st.vid);
      const from = st.time;
      await evaluate(sid, `window.__spikeSeek(${from + 30})`);
      await sleep(3000);
      await evaluate(sid, `window.__spikeSeek(${from})`);
    }
    if (shotsDir && Date.now() - lastShot > 5000) {
      lastShot = Date.now();
      const shot = await send('Page.captureScreenshot', { format: 'png' }, sid).catch(() => null);
      if (shot) await writeFile(path.join(shotsDir, `t${String(Math.round((Date.now() - t0) / 1000)).padStart(4, '0')}.png`), Buffer.from(shot.data, 'base64'));
    }
  }
  result = await evaluate(sid, 'window.__spike ? window.__spike.log : []');
} finally {
  try { await send('Browser.close'); } catch { /* gone */ }
  ws.close();
  await Promise.race([new Promise((r) => proc.once('exit', r)), sleep(3000)]);
  if (proc.exitCode === null) proc.kill();
  await sleep(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}

const adRequests = Object.fromEntries([...net.ad.entries()].sort((a, b) => b[1] - a[1]));
await mkdir(path.dirname(path.resolve(outFile)), { recursive: true });
await writeFile(outFile, JSON.stringify({ query, at: new Date().toISOString(), frames: net.frames, requests: net.total, adRequests, log: result }, null, 1));
console.log(`samples ${result.length}, frames ${net.frames}, requests ${net.total}, ad-like requests ${net.ad.size} kinds`);
console.log(JSON.stringify(adRequests, null, 1));
