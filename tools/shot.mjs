// Screenshots + width self-check at 375 / 768 / 1280 with headless Chrome over CDP.
//   node tools/shot.mjs <url> <out-prefix> [--flow | --teacher] [--eval "<js>"]
// The page must be opened with ?selfcheck=1: its title reads W:<scrollWidth>/<innerWidth> O:<n>, where n counts
// elements sticking out of the viewport (js/lib/selfcheck.js; .app clips overflow, so scrollWidth alone proves nothing).
// Prints each shot's title, the overflowing elements, and controls whose hit area is under 44 px at phone width;
// exits 1 when any width overflows, has a small control, or a scene fails.
// --flow (demo pages only): also drives entry -> entry errors -> lesson -> ad pause (needs &ad=<sec>, e.g. 14)
//   -> question -> wrong / right answer -> reload resumes -> done.
// --eval: JS run once after load (used for the negative control: inject a too-wide element).
// Chrome: env CHROME_PATH, else the usual Windows install paths.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launch, evaluate, sleep, SMALL_TARGETS, OVERFLOWING } from './cdp.mjs';

const WIDTHS = [[375, 812], [768, 1024], [1280, 800]];

// ---- in-page scripts (strings evaluated in the page)
const WAIT_FOR = (sel, ms = 15000) => `new Promise((res, rej) => {
  const t0 = Date.now();
  (function poll() {
    if (document.querySelector(${JSON.stringify(sel)})) return res(true);
    if (Date.now() - t0 > ${ms}) return rej(new Error('timeout waiting for ${sel}'));
    setTimeout(poll, 100);
  })();
})`;

const SCENES_FLOW = [
  { name: 'entry', full: true, js: WAIT_FOR('.screen.entry') },
  {
    // checked in the page: a 3-digit student id is refused before anything is sent
    name: 'entry-short', full: true,
    js: `(async () => {
      document.querySelector('#f-code').value = 'DEMO01';
      document.querySelector('#f-sid').value = '123';
      document.querySelector('#f-cid').value = '1234567890123';
      document.querySelector('.entry-card button[type=submit]').click();
      await new Promise((r) => setTimeout(r, 300));
      const t = document.querySelector('.entry-card [role=alert]')?.textContent || '';
      if (!/5 หลัก/.test(t)) throw new Error('no 5-digit message: ' + t);
    })()`,
  },
  {
    // refused by the (demo) server: the same message for every failure
    name: 'entry-invalid', full: true,
    js: `(async () => {
      document.querySelector('#f-sid').value = '12345';
      document.querySelector('#f-cid').value = '1234567890000';
      document.querySelector('.entry-card button[type=submit]').click();
      const t0 = Date.now();
      while (!/ไม่ถูกต้อง/.test(document.querySelector('.entry-card [role=alert]')?.textContent || '')) {
        if (Date.now() - t0 > 8000) throw new Error('no invalid message');
        await new Promise((r) => setTimeout(r, 100));
      }
    })()`,
  },
  {
    name: 'lesson', full: true,
    js: `(async () => {
      [...document.querySelectorAll('.chip-btn')].find((b) => b.textContent.includes('กรอก')).click();
      document.querySelector('.entry-card button[type=submit]').click();
      await ${WAIT_FOR('.screen.lesson .play-btn')};
      document.querySelector('.play-btn').click();
      await new Promise((r) => setTimeout(r, 1100));
      document.querySelector('.play-btn').click();
    })()`,
  },
  {
    // the fake video plays a pretend ad at &ad=<sec>: the note says time is not counted
    name: 'ad', full: false,
    js: `(async () => {
      if (!new URLSearchParams(location.search).get('ad')) return;
      document.querySelector('.play-btn').click();
      await ${WAIT_FOR('.fake-ad:not([hidden])')};
      if (!/โฆษณา/.test(document.querySelector('.player-note')?.textContent || '')) throw new Error('no ad note');
    })()`,
  },
  {
    name: 'question', full: false,
    js: `(async () => {
      // the ad may still be on, or already over and playing: press play only when it shows "เล่น"
      if (!document.querySelector('.fake-ad:not([hidden])')) document.querySelector('.play-btn[aria-label="เล่น"]')?.click();
      await ${WAIT_FOR('.sheet .opt')};
    })()`,
  },
  {
    name: 'wrong', full: false,
    js: `(async () => {
      document.querySelectorAll('.sheet .opt')[0].click();
      await ${WAIT_FOR('.sheet-feedback.warn')};
    })()`,
  },
  {
    name: 'right', full: false,
    js: `(async () => {
      [...document.querySelectorAll('.sheet .opt')].find((o) => o.textContent.includes('การควบแน่น')).click();
      await ${WAIT_FOR('.sheet-after:not([hidden]) button')};
    })()`,
  },
  {
    // reload in the middle of the lesson: same session, watched time and the answered question come back
    name: 'resumed', full: true, reload: true,
    js: `(async () => {
      await ${WAIT_FOR('.screen.lesson .play-btn')};
      await new Promise((r) => setTimeout(r, 400));
      if (!document.querySelector('.q-row.ok')) throw new Error('answered question not restored after reload');
    })()`,
  },
  {
    name: 'done', full: true,
    js: `(async () => {
      const t0 = Date.now();
      const tfTries = {};
      while (!document.querySelector('.screen.done')) {
        if (Date.now() - t0 > 60000) throw new Error('never reached the done screen');
        const sheet = document.querySelector('.sheet');
        const cont = document.querySelector('.sheet-after:not([hidden]) button');
        const busy = document.querySelector('.answers.busy');
        if (cont) cont.click();
        else if (sheet && !busy) {
          const n = (sheet.querySelector('.chip.dark')?.textContent || '').match(/\\d+/)?.[0];
          const opts = [...sheet.querySelectorAll('.opt:not(:disabled)')];
          if (n === '1') opts.find((o) => o.textContent.includes('การควบแน่น'))?.click();
          else if (n === '2') {
            const want = tfTries[2] ? 'ถูก' : 'ผิด';
            const o = opts.find((x) => x.textContent.trim() === want);
            if (o) { tfTries[2] = (tfTries[2] || 0) + 1; o.click(); }
          } else if (n === '3') {
            const inp = sheet.querySelector('.short-form input');
            // wrong twice on purpose, so the done screen shows a miss with the revealed answer
            if (inp && !inp.value) { inp.value = 'ไม่ทราบ'; sheet.querySelector('.short-form button').click(); }
          }
        } else if (!sheet && document.querySelector('.play-btn[aria-label="เล่น"]')
          && !/บันทึกผล/.test(document.querySelector('.player-note')?.textContent || '')) {
          document.querySelector('.play-btn').click();
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    })()`,
  },
];

// --teacher (teacher.html?demo=1 only): every owner screen, the question form and a freshly opened round.
const SCENES_TEACHER = [
  { name: 'lessons', full: true, js: `(async () => { location.hash = '#/lessons'; await ${WAIT_FOR('.t-lesson')}; })()` },
  {
    name: 'editor', full: true,
    js: `(async () => {
      location.hash = '#/lessons/L1';
      await ${WAIT_FOR('.t-qrow')};
      [...document.querySelectorAll('.t-now-row button')][0].click();
      await ${WAIT_FOR('.t-qform')};
    })()`,
  },
  {
    name: 'rounds', full: true,
    js: `(async () => {
      location.hash = '#/rounds/L1';
      await ${WAIT_FOR('.t-round')};
      await new Promise((r) => setTimeout(r, 300));
      document.querySelector('form.card.white button[type=submit]').click();
      await ${WAIT_FOR('.t-newround')};
    })()`,
  },
  { name: 'results', full: true, js: `(async () => { location.hash = '#/results/R1'; await ${WAIT_FOR('.t-table tbody tr')}; await ${WAIT_FOR('.t-ans-row')}; })()` },
  { name: 'students', full: true, js: `(async () => { location.hash = '#/students'; await ${WAIT_FOR('.t-table tbody tr')}; })()` },
  {
    name: 'confirm', full: false,
    js: `(async () => {
      document.querySelector('.t-locked button').click();
      await new Promise((r) => setTimeout(r, 400));
      location.hash = '#/lessons';
      await ${WAIT_FOR('.t-lesson .icon-btn')};
      document.querySelector('.t-lesson .icon-btn').click();
      await ${WAIT_FOR('.t-dialog')};
    })()`,
  },
];

const SCENES_PLAIN = [{ name: '', full: true, js: 'true' }];

async function main() {
  const [url, prefix, ...flags] = process.argv.slice(2);
  if (!url || !prefix) {
    console.error('usage: node tools/shot.mjs <url> <out-prefix> [--flow] [--eval "<js run after load>"]');
    process.exit(2);
  }
  const scenes = flags.includes('--flow') ? SCENES_FLOW : flags.includes('--teacher') ? SCENES_TEACHER : SCENES_PLAIN;
  const ei = flags.indexOf('--eval');
  const extra = ei >= 0 ? flags[ei + 1] : null; // e.g. a negative control that injects a too-wide element
  await mkdir(path.dirname(path.resolve(prefix)), { recursive: true });
  const cdp = await launch();
  let failed = false;
  try {
    for (const [w, hgt] of WIDTHS) {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Page.enable', {}, sid);
      await cdp.send('Runtime.enable', {}, sid);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile: w < 768 }, sid);
      if (w < 768) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sid);
      const loaded = cdp.once('Page.loadEventFired', sid);
      await cdp.send('Page.navigate', { url }, sid);
      await loaded;
      await evaluate(cdp, sid, 'document.fonts.ready.then(() => true)');
      await sleep(700);
      if (extra) await evaluate(cdp, sid, extra);
      for (const sc of scenes) {
        try {
          if (sc.reload) {
            const again = cdp.once('Page.loadEventFired', sid);
            await cdp.send('Page.reload', {}, sid);
            await again;
            await sleep(700);
          }
          await evaluate(cdp, sid, sc.js);
        } catch (e) {
          failed = true;
          console.log(`${w} ${sc.name}: scene failed: ${e.message}`);
        }
        await sleep(500);
        const title = await evaluate(cdp, sid, 'document.title');
        const small = w < 768 ? await evaluate(cdp, sid, SMALL_TARGETS) : [];
        const over = await evaluate(cdp, sid, OVERFLOWING);
        let clip;
        if (sc.full) {
          const m = await cdp.send('Page.getLayoutMetrics', {}, sid);
          const size = m.cssContentSize || m.contentSize;
          clip = { x: 0, y: 0, width: w, height: Math.ceil(size.height), scale: 1 };
        }
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: !!sc.full, ...(clip ? { clip } : {}),
        }, sid);
        const file = `${prefix}${sc.name ? '-' + sc.name : ''}-${w}.png`;
        await writeFile(file, Buffer.from(shot.data, 'base64'));
        const ok = /^W:(\d+)\/(\d+) O:(\d+)$/.exec(title);
        if (!ok || ok[1] !== ok[2] || ok[3] !== '0') failed = true;
        console.log(`${w} ${sc.name || 'page'}: ${title}  -> ${file}${small.length ? `  small: ${small.join(', ')}` : ''}`);
        if (over.length) console.log(`    overflowing (${over.length}): ${over.slice(0, 12).join(' | ')}${over.length > 12 ? ' …' : ''}`);
        if (small.length || over.length) failed = true;
      }
      await cdp.send('Target.closeTarget', { targetId });
    }
  } finally {
    await cdp.close();
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
