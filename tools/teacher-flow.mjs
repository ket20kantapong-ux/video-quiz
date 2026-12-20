// Owner page flow on teacher.html?demo=1 (fake owner API, made-up data, no network to Supabase):
//   create a lesson from a YouTube link -> add a question (a too-late time is refused first) ->
//   open a round -> import a roster file with bad rows (nothing imported, rows listed by file line,
//   no national id on the page) -> results -> Excel export (SheetJS replaced by a recorder, so no CDN).
// Runs at 375 and 1280 px and checks the width self-check (O:0) after every step.
//   node tools/serve.mjs   (another terminal)
//   node tools/teacher-flow.mjs [base-url]     default http://127.0.0.1:5190
// Exit 0 = every check passed. Chrome: env CHROME_PATH, else the usual Windows paths.
import { launch, evaluate, sleep, OVERFLOWING } from './cdp.mjs';

const BASE = (process.argv[2] || 'http://127.0.0.1:5190').replace(/\/$/, '');
const URL_ = `${BASE}/teacher.html?demo=1&selfcheck=1`;

const WAIT = `window.__w = (test, ms = 15000, what = 'condition') => new Promise((res, rej) => {
  const t0 = Date.now();
  (function poll() {
    let v; try { v = test(); } catch { v = null; }
    if (v) return res(v);
    if (Date.now() - t0 > ms) return rej(new Error('timeout: ' + what));
    setTimeout(poll, 100);
  })();
}); true`;

// Each step: [name, page script returning a short text for the log]. Throwing = FAIL.
const STEPS = [
  ['signed in, lessons listed', `(async () => {
    await __w(() => document.querySelector('.t-lesson'), 15000, 'lesson list');
    return document.querySelectorAll('.t-lesson').length + ' lessons';
  })()`],
  ['create a lesson from a YouTube link', `(async () => {
    const f = document.querySelector('form.t-create');
    f.querySelector('input[type=url]').value = 'https://youtu.be/abcDEF12345';
    [...f.querySelectorAll('button')].find((b) => b.textContent.includes('ตรวจลิงก์')).click();
    const dur = f.querySelectorAll('input.t-text')[2];
    await __w(() => dur.value, 8000, 'duration read from the preview');
    f.querySelectorAll('input.t-text')[1].value = 'บทเรียนทดสอบ (flow)';
    f.querySelector('button[type=submit]').click();
    await __w(() => /^#\\/lessons\\/.+/.test(location.hash) && document.querySelector('.t-now-row'), 8000, 'editor opened');
    window.__lesson = decodeURIComponent(location.hash.split('/')[2]);
    return 'lesson ' + window.__lesson + ', length ' + dur.value;
  })()`],
  ['question after the end of the clip is refused', `(async () => {
    await __w(() => document.querySelector('.t-qhead button'), 8000, 'add-question button');
    document.querySelector('.t-qhead button').click();
    const f = await __w(() => document.querySelector('form.t-qform'), 5000, 'question form');
    const [at] = f.querySelectorAll('.t-at input');
    at.value = '59:00';
    f.querySelector('textarea').value = 'คำถามทดสอบ: น้ำเดือดที่กี่องศาเซลเซียส';
    const opts = f.querySelectorAll('.t-opt input.t-text');
    opts[0].value = '90'; opts[1].value = '100';
    f.querySelectorAll('.t-opt input[type=radio]')[1].click();
    f.querySelector('button[type=submit]').click();
    await __w(() => f.querySelector('.form-error').textContent.trim(), 3000, 'late-time message');
    if (document.querySelector('.t-qrow')) throw new Error('a too-late question was saved');
    return 'refused: ' + f.querySelector('.form-error').textContent.trim();
  })()`],
  ['add a question', `(async () => {
    const f = document.querySelector('form.t-qform');
    f.querySelector('.t-at input').value = '0:30';
    f.querySelector('button[type=submit]').click();
    await __w(() => document.querySelectorAll('.t-qrow').length === 1, 5000, 'question row');
    return document.querySelector('.t-qrow').textContent.replace(/\\s+/g, ' ').trim().slice(0, 60);
  })()`],
  ['open a round', `(async () => {
    location.hash = '#/rounds/' + encodeURIComponent(window.__lesson);
    const sel = await __w(() => { const s = document.querySelector('form.card.white select'); return s && s.value === window.__lesson && s; }, 8000, 'lesson pre-selected');
    sel.closest('form').querySelector('button[type=submit]').click();
    const code = await __w(() => document.querySelector('.t-newround .t-code')?.textContent, 8000, 'new round code');
    if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error('bad round code ' + code);
    if (!document.querySelector('.t-newround .t-link').textContent.includes('code=' + code)) throw new Error('link has no code');
    return 'code ' + code;
  })()`],
  ['roster with bad rows: nothing imported, rows listed', `(async () => {
    location.hash = '#/students';
    await __w(() => document.querySelector('.t-table tbody tr'), 8000, 'roster list');
    const before = document.querySelector('.t-kpi-line')?.textContent;
    // made-up rows; a title line above the header; 4-digit id, short national id, duplicate id
    const csv = '\\ufeffรายชื่อทดสอบ\\r\\nรหัสนักเรียน,ชื่อ,ชั้น,ห้อง,เลขประจำตัวประชาชน\\r\\n'
      + '90001,ด.ช.ทดสอบ หนึ่ง,ม.1,9,1-1111-11111-11-1\\r\\n'
      + '9002,ด.ญ.ทดสอบ สอง,ม.1,9,2222222222222\\r\\n'
      + '90003,ด.ช.ทดสอบ สาม,ม.1,9,333\\r\\n'
      + '90001,ด.ญ.ทดสอบ สี่,ม.1,9,4444444444444\\r\\n';
    const input = document.querySelector('input.t-file');
    const dt = new DataTransfer();
    dt.items.add(new File([csv], 'roster-test.csv', { type: 'text/csv' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const go = await __w(() => [...document.querySelectorAll('button')].find((b) => /ตรวจและนำเข้า 4 คน/.test(b.textContent)), 5000, 'import button');
    const preview = document.querySelector('.t-mini')?.textContent || '';
    if (!preview.includes('ม.1/9')) throw new Error('ชั้น + ห้อง not joined in the preview');
    go.click();
    const bad = await __w(() => document.querySelector('.t-bad'), 8000, 'bad rows card');
    const lines = [...bad.querySelectorAll('tbody tr')].map((tr) => tr.firstChild.textContent);
    if (lines.join(',') !== '4,5,6') throw new Error('bad file lines ' + lines.join(','));
    const page = document.body.textContent;
    for (const cid of ['1111111111111', '2222222222222', '4444444444444', '1-1111-11111-11-1']) {
      if (page.includes(cid)) throw new Error('a national id is shown on the page');
    }
    await sleep(300);
    if (document.querySelector('.t-kpi-line')?.textContent !== before) throw new Error('roster changed after a refused import');
    return 'bad file lines ' + lines.join(', ') + '; roster unchanged';
    function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  })()`],
  ['results + Excel export', `(async () => {
    location.hash = '#/results/R1';
    const btn = await __w(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('ส่งออก Excel')), 8000, 'export button');
    await __w(() => document.querySelector('.t-ans-row') || document.querySelector('.t-stats li'), 8000, 'results drawn');
    // replace SheetJS by a recorder (loadSheetJs uses window.XLSX when it is there)
    const rec = { sheets: [], file: null };
    window.XLSX = { utils: {
      book_new: () => ({ s: [] }),
      aoa_to_sheet: (rows) => ({ rows }),
      book_append_sheet: (wb, sh, name) => rec.sheets.push({ name, rows: sh.rows }),
    }, writeFile: (wb, name) => { rec.file = name; } };
    btn.click();
    await __w(() => rec.file, 5000, 'export file');
    if (!/^ผล-[A-Z0-9]{6}\\.xlsx$/.test(rec.file)) throw new Error('file name ' + rec.file);
    const names = rec.sheets.map((s) => s.name).join(',');
    if (names !== 'นักเรียน,รายข้อ') throw new Error('sheets ' + names);
    const flat = JSON.stringify(rec.sheets);
    if (/\\d{13}/.test(flat) || /cid/i.test(flat)) throw new Error('export carries a national id field');
    return rec.file + ' (' + (rec.sheets[0].rows.length - 1) + ' students)';
  })()`],
];

async function main() {
  const cdp = await launch();
  let failed = 0;
  try {
    for (const [w, hgt] of [[375, 812], [1280, 800]]) {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Page.enable', {}, sid);
      await cdp.send('Runtime.enable', {}, sid);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile: w < 768 }, sid);
      const loaded = cdp.once('Page.loadEventFired', sid);
      await cdp.send('Page.navigate', { url: URL_ }, sid);
      await loaded;
      await evaluate(cdp, sid, WAIT);
      for (const [name, js] of STEPS) {
        let note;
        try {
          note = await evaluate(cdp, sid, js);
          await sleep(400);
          const over = await evaluate(cdp, sid, OVERFLOWING);
          if (over.length) throw new Error(`sticks out of the screen: ${over.slice(0, 5).join(' | ')}`);
          console.log(`PASS ${w} ${name}: ${note}`);
        } catch (e) {
          failed += 1;
          console.log(`FAIL ${w} ${name}: ${e.message.split('\n')[0]}`);
          break; // later steps depend on this one
        }
      }
      await cdp.send('Target.closeTarget', { targetId });
    }
  } finally {
    await cdp.close();
  }
  console.log(failed ? `${failed} FAIL` : 'all PASS');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
