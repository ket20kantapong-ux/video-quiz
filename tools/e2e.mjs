// End-to-end run of the REAL student page (not demo) against the database, in headless Chrome.
//   E2E_CID=<13 digits of the made-up fixture student> node tools/e2e.mjs <round code> <sid> <out-dir>
// Needs tools/serve.mjs on 127.0.0.1:5190 and fixture rows in the database (see the Task 6 report):
// one made-up student, a lesson with a short public YouTube video, 3 questions, an open round.
// The national id comes from the environment so it is not in shell history; use only made-up ids.
// Steps: entry (password field + show/hide) -> login -> lesson -> play -> first question -> wrong twice ->
// answer revealed; if the video cannot play headless, the same RPC path is driven through the page's api
// (?e2e=1 hook). Then: the database blocked -> retry card (session kept) -> retry works; a second login
// elsewhere -> this page says "เข้าใช้งานจากอุปกรณ์อื่น". Screenshots + overflow check at 375/768/1280.
// Prints one JSON summary; exits 1 when a step fails.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launch, evaluate, sleep, SMALL_TARGETS, OVERFLOWING } from './cdp.mjs';

const [code, sid, outDir] = process.argv.slice(2);
const cid = process.env.E2E_CID || '';
if (!code || !sid || !outDir || !/^[0-9]{13}$/.test(cid)) {
  console.error('usage: E2E_CID=<13 digits> node tools/e2e.mjs <round code> <sid> <out-dir>');
  process.exit(2);
}
const BASE = 'http://127.0.0.1:5190/index.html';
const URL = `${BASE}?e2e=1&selfcheck=1&code=${encodeURIComponent(code)}`;
const WIDTHS = [[375, 812], [768, 1024], [1280, 800]];

const waitFor = (sel, ms = 15000) => `new Promise((res, rej) => {
  const t0 = Date.now();
  (function poll() {
    if (document.querySelector(${JSON.stringify(sel)})) return res(true);
    if (Date.now() - t0 > ${ms}) return rej(new Error('timeout waiting for ' + ${JSON.stringify(sel)}));
    setTimeout(poll, 150);
  })();
})`;

const log = [];
let failed = false;
const step = (name, ok, detail = '') => {
  log.push({ step: name, ok, detail });
  if (!ok) failed = true;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function main() {
  await mkdir(outDir, { recursive: true });
  const cdp = await launch(['--autoplay-policy=no-user-gesture-required', '--mute-audio']);
  const shots = [];
  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: s } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, s);
    await cdp.send('Runtime.enable', {}, s);
    await cdp.send('Network.enable', {}, s);
    // Lose the REPLY of chosen answer_question calls: the request reaches the database, the page gets a
    // connection reset (what a dropped mobile connection looks like). lose.next arms it for one call.
    const lose = { next: false, failed: 0 };
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/rest/v1/rpc/answer_question*', requestStage: 'Response' }] }, s);
    cdp.on('Fetch.requestPaused', (p, from) => {
      if (from !== s) return;
      if (lose.next && p.request.method === 'POST') {
        lose.next = false;
        lose.failed += 1;
        cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionReset' }, s).catch(() => {});
      } else {
        cdp.send('Fetch.continueRequest', { requestId: p.requestId }, s).catch(() => {});
      }
    });
    const errors = [];
    cdp.on('Runtime.exceptionThrown', (p, from) => { if (from === s) errors.push(p); });
    const ev = (js) => evaluate(cdp, s, js);
    const size = async (w, hgt) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile: w < 768 }, s);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: w < 768, maxTouchPoints: 5 }, s);
    };
    const shoot = async (name, w) => {
      await sleep(400);
      const title = await ev('document.title');
      const over = await ev(OVERFLOWING);
      const small = w < 768 ? await ev(SMALL_TARGETS) : [];
      const m = await cdp.send('Page.getLayoutMetrics', {}, s);
      const csz = m.cssContentSize || m.contentSize;
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: Math.ceil(csz.height), scale: 1 },
      }, s);
      const file = path.join(outDir, `${name}-${w}.png`);
      await writeFile(file, Buffer.from(shot.data, 'base64'));
      const mm = /^W:(\d+)\/(\d+) O:0$/.exec(title);
      const ok = mm && mm[1] === mm[2] && !over.length && !small.length;
      shots.push({ file, title, over: over.slice(0, 5), small });
      step(`layout ${name} @${w}`, !!ok, `${title}${over.length ? ` over: ${over.slice(0, 3).join(' | ')}` : ''}${small.length ? ` small: ${small.join(', ')}` : ''}`);
    };
    const go = async (url) => {
      const loaded = cdp.once('Page.loadEventFired', s);
      await cdp.send('Page.navigate', { url }, s);
      await loaded;
      await ev('document.fonts.ready.then(() => true)');
    };

    // ---------------------------------------------------------------- entry + login
    await size(375, 812);
    await go(URL);
    await ev(waitFor('.screen.entry'));
    const fields = await ev(`(() => {
      const c = document.getElementById('f-cid');
      const e = document.querySelector('.eye-btn');
      const t0 = c.type; e.click(); const t1 = c.type; const p1 = e.getAttribute('aria-pressed'); e.click(); const t2 = c.type;
      return { code: document.getElementById('f-code').value, t0, t1, t2, p1, ac: c.getAttribute('autocomplete'), im: c.getAttribute('inputmode') };
    })()`);
    step('entry: code prefilled from ?code=', fields.code === code, fields.code);
    step('entry: national id is a password field with a show/hide toggle', fields.t0 === 'password' && fields.t1 === 'text' && fields.t2 === 'password' && fields.p1 === 'true' && fields.ac === 'off' && fields.im === 'numeric', JSON.stringify({ ...fields, code: undefined }));
    for (const [w, hgt] of WIDTHS) {
      await size(w, hgt);
      await shoot('real-entry', w);
    }
    await size(375, 812);
    await ev(`(() => {
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('f-sid', ${JSON.stringify(sid)});
      set('f-cid', ${JSON.stringify(cid.replace(/(\d)(\d{4})(\d{5})(\d{2})(\d)/, '$1-$2-$3-$4-$5'))});
      document.querySelector('.entry-card button[type=submit]').click();
      return true;
    })()`);
    try {
      await ev(waitFor('.screen.lesson .play-btn', 20000));
      step('login with the dashed national id -> lesson page', true, await ev('document.querySelector(".lesson-head .display").textContent'));
    } catch (e) {
      step('login with the dashed national id -> lesson page', false, await ev('(document.querySelector(".form-error")||{}).textContent || ""'));
      throw e;
    }
    const token = await ev("sessionStorage.getItem('vq-session')");
    step('session token kept in sessionStorage only', /^[0-9a-f-]{36}$/.test(token || '') && !(await ev("Object.keys(localStorage).some((k) => /vq|supabase|sb-/.test(k))")));
    for (const [w, hgt] of WIDTHS) {
      await size(w, hgt);
      await shoot('real-lesson', w);
    }
    await size(375, 812);

    // ---------------------------------------------------------------- play until the first question
    await ev('document.querySelector(".play-btn").click()');
    const t0 = Date.now();
    let outcome = 'none';
    while (Date.now() - t0 < 40000) {
      outcome = await ev(`document.querySelector('.sheet .opt') ? 'sheet' : (document.querySelector('.vid-err:not([hidden])') ? 'video-error' : 'none')`);
      if (outcome !== 'none') break;
      await sleep(500);
    }
    const noteNow = await ev('document.querySelector(".player-note")?.textContent || ""');
    const timeNow = await ev('document.querySelector(".time")?.textContent || ""');
    step('playback in headless Chrome', outcome === 'sheet', `outcome=${outcome} time=${timeNow} note=${noteNow}`);
    if (outcome === 'video-error') {
      for (const [w, hgt] of WIDTHS) {
        await size(w, hgt);
        await shoot('real-video-error', w);
      }
      await size(375, 812);
    }

    let revealed = '';
    if (outcome === 'sheet') {
      for (const [w, hgt] of WIDTHS) {
        await size(w, hgt);
        await shoot('real-question', w);
      }
      await size(375, 812);
      // q1 (mc): the FIRST wrong answer reaches the database but its reply is lost (connection reset
      // at the response stage). The page must ask the server, show the attempt as used, never resend.
      lose.next = true;
      await ev('document.querySelectorAll(".sheet .opt:not(:disabled)")[0].click()');
      await ev(waitFor('.sheet-feedback.warn', 20000));
      const afterLost = await ev(`({ fb: document.querySelector('.sheet-feedback').textContent, tries: document.querySelector('.sheet-tries').textContent, first: document.querySelectorAll('.sheet .opt')[0].disabled })`);
      step('lost reply of a wrong answer -> server checked, attempt 1 shown as used, option disabled',
        lose.failed === 1 && afterLost.fb.includes('ยังไม่ถูก') && afterLost.tries.includes('1 ครั้ง') && afterLost.first, JSON.stringify(afterLost));
      await ev('document.querySelectorAll(".sheet .opt:not(:disabled)")[0].click()');
      await ev(waitFor('.sheet-after:not([hidden]) .reveal', 15000));
      revealed = await ev('document.querySelector(".sheet-after .reveal strong").textContent');
      step('UI: wrong twice -> answer revealed, page alive', !!revealed, revealed);
      for (const [w, hgt] of WIDTHS) {
        await size(w, hgt);
        await shoot('real-revealed', w);
      }
      await size(375, 812);
      await ev('document.querySelector(".sheet-after button").click()');

      // q2 (tf): a CORRECT first answer whose reply is lost -> the sheet must close as finished.
      await ev(waitFor('.sheet .answers.tf', 30000));
      lose.next = true;
      await ev('[...document.querySelectorAll(".sheet .opt")].find((o) => o.textContent.trim() === "ถูก").click()');
      await ev(waitFor('.sheet-feedback.good', 20000));
      const goodText = await ev('document.querySelector(".sheet-feedback").textContent');
      step('lost reply of a correct answer -> finished from the server, sheet can continue', lose.failed === 2 && goodText.includes('ถูกต้อง') && await ev('!!document.querySelector(".sheet-after:not([hidden]) button")'), goodText);
      await ev('document.querySelector(".sheet-after button").click()');

      // q3 (short): the database is unreachable for the send AND the check -> answering is blocked
      // until a check succeeds; the check then says nothing was recorded, and a new answer works.
      await ev(waitFor('.sheet .short-form', 30000));
      await cdp.send('Network.setBlockedURLs', { urls: ['*supabase.co*'] }, s);
      await ev(`(() => { const i = document.querySelector('.short-form input'); i.value = 'ช้าง'; document.querySelector('.short-form button').click(); return true; })()`);
      await ev(`new Promise((res, rej) => { const t0 = Date.now(); (function p() {
        const b = [...document.querySelectorAll('.sheet-after:not([hidden]) button')].find((x) => x.textContent.includes('ตรวจสอบอีกครั้ง'));
        if (b) return res(true); if (Date.now() - t0 > 30000) return rej(new Error('no check button')); setTimeout(p, 200); })(); })`);
      const blocked = await ev(`({ answersHidden: document.querySelector('.sheet .answers').hidden, fb: document.querySelector('.sheet-feedback').textContent })`);
      step('reply and check both fail -> answering blocked, "ตรวจสอบอีกครั้ง" offered', blocked.answersHidden === true, blocked.fb);
      for (const [w, hgt] of WIDTHS) {
        await size(w, hgt);
        await shoot('real-unknown', w);
      }
      await size(375, 812);
      await cdp.send('Network.setBlockedURLs', { urls: [] }, s);
      await ev('[...document.querySelectorAll(".sheet-after button")].find((x) => x.textContent.includes("ตรวจสอบอีกครั้ง")).click()');
      await ev(`new Promise((res, rej) => { const t0 = Date.now(); (function p() {
        if (document.querySelector('.sheet-feedback').textContent.includes('ยังไม่ถึงระบบ') && !document.querySelector('.sheet .answers').hidden) return res(true);
        if (Date.now() - t0 > 20000) return rej(new Error('check never answered')); setTimeout(p, 200); })(); })`);
      step('check after the connection is back -> "not recorded", answering open again', true);
      await ev(`(() => { const i = document.querySelector('.short-form input'); i.value = 'ช้าง'; document.querySelector('.short-form button').click(); return true; })()`);
      await ev(waitFor('.sheet-feedback.good', 20000));
      step('short answer after the check -> correct', true, await ev('document.querySelector(".sheet-feedback").textContent'));
      // the sheet is left open (finished): the video stays before its end, so the lesson page stays
    } else {
      // Same RPC path through the page's own api object (?e2e=1): watch time, then answer wrong twice.
      const r = await ev(`(async () => {
        const api = window.__vq.api; const t = sessionStorage.getItem('vq-session');
        const d = await api.load(t);
        await new Promise((ok) => setTimeout(ok, 9000));
        const hb = await api.heartbeat(t, d.questions[0].at_second + 1, 'playing');
        const q = d.questions.find((x) => x.type === 'mc');
        const a1 = await api.answer(t, q.id, 0);
        const a2 = await api.answer(t, q.id, 1);
        return { hb, a1, a2 };
      })()`);
      revealed = r.a2.reveal || '';
      step('api: heartbeat advanced max_watched', r.hb.max_watched > 0, JSON.stringify(r.hb));
      step('api: wrong twice -> finished + reveal', !r.a1.finished && r.a2.finished && !!revealed, JSON.stringify({ a1: r.a1, a2: r.a2 }));
    }
    const hbDirect = await ev(`window.__vq.api.heartbeat(sessionStorage.getItem('vq-session'), 0, 'paused').then((r) => r, (e) => ({ code: e.code }))`);
    step('heartbeat RPC from the page', typeof hbDirect.max_watched === 'number', JSON.stringify(hbDirect));

    // ---------------------------------------------------------------- database unreachable -> retry, session kept
    await cdp.send('Network.setBlockedURLs', { urls: ['*supabase.co*'] }, s);
    await go(URL);
    try {
      await ev(waitFor('.retry-card', 25000));
      const kept = await ev("sessionStorage.getItem('vq-session')");
      step('load fails (database blocked) -> retry card, session kept', kept === token, await ev('document.querySelector(".retry-card p").textContent'));
      for (const [w, hgt] of WIDTHS) {
        await size(w, hgt);
        await shoot('real-retry', w);
      }
      await size(375, 812);
    } catch {
      step('load fails (database blocked) -> retry card, session kept', false, await ev('document.body.innerText.slice(0, 200)'));
    }
    await cdp.send('Network.setBlockedURLs', { urls: [] }, s);
    await ev('document.querySelector(".retry-card .pill-btn")?.click()');
    try {
      await ev(waitFor('.screen.lesson .play-btn', 20000));
      step('retry after the connection is back -> lesson again', true);
    } catch {
      step('retry after the connection is back -> lesson again', false);
    }

    // ---------------------------------------------------------------- second login elsewhere -> replaced
    const second = await ev(`window.__vq.api.login({ code: ${JSON.stringify(code)}, sid: ${JSON.stringify(sid)}, cid: ${JSON.stringify(cid)} }).then((r) => !!r.session, (e) => e.code)`);
    step('second login (another device) succeeds', second === true, String(second));
    try {
      await ev(waitFor('.screen.entry .form-error:not(:empty)', 20000));
      const msg = await ev('document.querySelector(".form-error").textContent');
      step('first device told "เข้าใช้งานจากอุปกรณ์อื่น"', msg.includes('อุปกรณ์อื่น'), msg);
    } catch {
      step('first device told "เข้าใช้งานจากอุปกรณ์อื่น"', false, 'no message within 20 s');
    }
    step('no uncaught page errors', errors.length === 0, errors.map((e) => e.exceptionDetails?.text).join(' | '));
    await cdp.send('Target.closeTarget', { targetId });
  } finally {
    await cdp.close();
  }
  console.log(JSON.stringify({ failed, steps: log.length, shots: shots.map((x) => x.file) }));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('E2E aborted:', e.message);
  process.exit(1);
});
