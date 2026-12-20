// รอบ: open a round for a lesson (minutes 5..10080) -> code + student link; list, copy, close early.
// #/rounds/<lessonId> pre-selects that lesson.
import { h, fill, icon, btn, iconBtn, busy, field, copyText, fmtDateTime, fmtLeft } from './ui.js';
import { clampMinutes, roundLink, roundState, ownerMessage } from '../lib/owner.js';

const PRESETS = [
  { label: '30 นาที', min: 30 },
  { label: '1 ชม.', min: 60 },
  { label: '3 ชม.', min: 180 },
  { label: '1 วัน', min: 1440 },
  { label: '7 วัน', min: 10080 },
  { label: 'กำหนดเอง', min: 0 },
];
const STATE_TH = { open: 'เปิดอยู่', closed: 'ปิดก่อนเวลา', ended: 'หมดเวลาแล้ว' };

export function roundsScreen(ctx, lessonArg) {
  let timer = null;
  let rounds = [];
  const listBox = h('div', { class: 't-stack' }, h('div', { class: 'card glass loading-card' },
    h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('p', { text: 'กำลังโหลดรอบ…' })));
  const resultBox = h('div', { attrs: { 'aria-live': 'polite' } });

  const lessonSel = h('select', { class: 'field-input t-select', attrs: { required: true } },
    h('option', { attrs: { value: '' }, text: 'กำลังโหลดบทเรียน…' }));
  const name = `rd-${Math.random().toString(36).slice(2, 7)}`;
  const presets = h('div', { class: 't-seg t-seg-wrap', attrs: { role: 'radiogroup', 'aria-label': 'เปิดให้เข้านานเท่าไร' } },
    ...PRESETS.map((p, i) => h('label', { class: 't-seg-opt' },
      h('input', { attrs: { type: 'radio', name, value: String(p.min) }, props: { checked: i === 1 } }),
      h('span', { text: p.label }))));
  const customN = h('input', { class: 'field-input t-text t-num', attrs: { type: 'text', inputmode: 'numeric', maxlength: '5', 'aria-label': 'จำนวน' }, props: { value: '45' } });
  const customU = h('select', { class: 'field-input t-select', attrs: { 'aria-label': 'หน่วย' } },
    h('option', { attrs: { value: '1' }, text: 'นาที' }),
    h('option', { attrs: { value: '60' }, text: 'ชั่วโมง' }),
    h('option', { attrs: { value: '1440' }, text: 'วัน' }));
  const custom = h('div', { class: 't-custom', attrs: { hidden: true } }, customN, customU);
  presets.addEventListener('change', () => {
    custom.hidden = presets.querySelector('input:checked')?.value !== '0';
  });
  const err = h('p', { class: 'form-error', attrs: { role: 'alert' } });
  const open = btn('เปิดรอบ', { icon: 'broadcast', type: 'submit' });
  open.classList.add('wide');

  const form = h('form', { class: 'card white', attrs: { novalidate: true } },
    h('h2', { class: 'card-title', text: 'เปิดรอบใหม่' }),
    field('บทเรียน', lessonSel),
    h('div', { class: 'field' }, h('p', { class: 'field-label', text: 'เปิดให้เข้านานเท่าไร' }), presets, custom),
    err,
    open,
    h('p', { class: 'muted t-note', text: 'เมื่อหมดเวลา นักเรียนเข้าใหม่ไม่ได้ ใครที่เข้าแล้วดูต่อได้อีก 3 ชั่วโมง ความคืบหน้าเก็บไว้ ถ้าต้องให้ดูต่ออีก เปิดรอบใหม่ได้' }));

  ctx.api.listLessons().then((ls) => {
    ctx.cache.lessons = ls;
    fill(lessonSel, h('option', { attrs: { value: '' }, text: ls.length ? 'เลือกบทเรียน' : 'ยังไม่มีบทเรียน สร้างก่อนในเมนูบทเรียน' }),
      ...ls.map((l) => h('option', { attrs: { value: l.id }, text: `${l.title}${l.questions ? '' : ' (ยังไม่มีคำถาม)'}` })));
    if (lessonArg && ls.some((l) => l.id === lessonArg)) lessonSel.value = lessonArg;
  }, (e) => { err.textContent = ownerMessage(e); if (e.code === 'auth') ctx.fail(e); });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const lessonId = lessonSel.value;
    if (!lessonId) { err.textContent = 'เลือกบทเรียน'; lessonSel.focus(); return; }
    const p = Number(presets.querySelector('input:checked')?.value ?? 60);
    const minutes = p > 0 ? p : clampMinutes(String(customN.value).trim(), Number(customU.value));
    if (!minutes) { err.textContent = 'ระยะเวลาต้องอยู่ระหว่าง 5 นาที ถึง 7 วัน'; customN.focus(); return; }
    const l = (ctx.cache.lessons ?? []).find((x) => x.id === lessonId);
    if (l && !l.questions && !(await ctx.confirm('บทเรียนนี้ยังไม่มีคำถาม นักเรียนจะดูวิดีโออย่างเดียว เปิดรอบต่อไหม?', { ok: 'เปิดรอบ' }))) return;
    err.textContent = '';
    await busy(open, async () => {
      try {
        const r = await ctx.api.openRound(lessonId, minutes);
        showResult({ ...r, title: l?.title ?? '' });
        ctx.toast('เปิดรอบแล้ว');
        load();
      } catch (e) {
        if (e.code === 'auth' || e.code === 'forbidden') ctx.fail(e);
        else err.textContent = ownerMessage(e);
      }
    });
  });

  function showResult(r) {
    const link = roundLink(ctx.pageHref, r.code);
    fill(resultBox, h('div', { class: 'card mint t-newround' },
      h('p', { class: 'label', text: `รหัสรอบ · ${r.title}` }),
      h('span', { class: 'big-num t-code', text: r.code }),
      h('p', { class: 't-link', text: link }),
      h('p', { class: 'muted t-note', text: `เข้าได้ถึง ${fmtDateTime(r.closes_at)}` }),
      h('div', { class: 't-actions' },
        btn('คัดลอกรหัส', { icon: 'copy', small: true, on: () => copy(r.code, 'คัดลอกรหัสแล้ว') }),
        btn('คัดลอกลิงก์', { icon: 'link', kind: 'outline', small: true, on: () => copy(link, 'คัดลอกลิงก์แล้ว') }))));
    resultBox.firstChild?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }

  async function copy(text, ok) {
    ctx.toast((await copyText(text)) ? ok : 'คัดลอกไม่ได้ เลือกข้อความแล้วคัดลอกเอง', '');
  }

  function draw() {
    if (!rounds.length) {
      fill(listBox, h('div', { class: 'card glass' }, h('p', { class: 't-empty', text: 'ยังไม่มีรอบ' })));
      return;
    }
    const now = Date.now();
    fill(listBox, ...rounds.map((r) => {
      const st = roundState(r, now);
      const link = roundLink(ctx.pageHref, r.code);
      const acts = h('div', { class: 't-actions' },
        btn('ดูผล', { icon: 'chart', small: true, on: () => ctx.go(`#/results/${encodeURIComponent(r.id)}`) }),
        iconBtn('copy', `คัดลอกลิงก์รอบ ${r.code}`, () => copy(link, 'คัดลอกลิงก์แล้ว')));
      if (st === 'open') {
        acts.append(btn('ปิดรอบ', { icon: 'stop', kind: 'outline', small: true, on: async (e) => {
          const b = e.currentTarget;
          if (!(await ctx.confirm(`ปิดรอบ ${r.code} ตอนนี้? นักเรียนจะเข้าใหม่ไม่ได้ (คนที่เข้าแล้วดูต่อได้อีก 3 ชั่วโมง)`, { ok: 'ปิดรอบ', danger: true }))) return;
          await busy(b, async () => {
            try { await ctx.api.closeRound(r.id); ctx.toast('ปิดรอบแล้ว'); load(); } catch (x) { ctx.fail(x, 'round'); }
          });
        } }));
      } else {
        acts.append(iconBtn('trash', `ลบรอบ ${r.code}`, async (e) => {
          const b = e.currentTarget;
          if (!(await ctx.confirm(`ลบรอบ ${r.code}? (ลบได้เฉพาะรอบที่ยังไม่มีนักเรียนเข้า)`, { ok: 'ลบรอบ', danger: true }))) return;
          await busy(b, async () => {
            try { await ctx.api.deleteRound(r.id); ctx.toast('ลบรอบแล้ว'); load(); } catch (x) { ctx.fail(x, 'round'); }
          });
        }));
      }
      return h('article', { class: `card ${st === 'open' ? 'mint' : 'lilac'} t-round` },
        h('div', { class: 't-round-top' },
          h('span', { class: 't-code-sm', text: r.code }),
          h('span', { class: `chip ${st === 'open' ? 'dark' : 'soft'}`, text: st === 'open' ? `${STATE_TH.open} · ${fmtLeft(Date.parse(r.closes_at) - now)}` : STATE_TH[st] })),
        h('p', { class: 't-round-title', text: r.title || 'บทเรียน' }),
        h('p', { class: 'muted t-note', text: `เปิด ${fmtDateTime(r.opens_at)} · ${st === 'open' ? 'ปิด' : 'ปิดเมื่อ'} ${fmtDateTime(r.closes_at)}` }),
        acts);
    }));
  }

  function load() {
    return ctx.api.listRounds().then((rs) => { rounds = rs; ctx.cache.rounds = rs; draw(); }, (e) => {
      fill(listBox, h('div', { class: 'card glass' }, h('p', { text: ownerMessage(e) }), btn('ลองอีกครั้ง', { icon: 'refresh', on: load })));
      if (e.code === 'auth') ctx.fail(e);
    });
  }
  load();
  timer = setInterval(() => { if (rounds.length) draw(); }, 30000);

  const node = h('section', { class: 't-cols' },
    h('div', { class: 't-col' },
      h('div', { class: 't-head' }, h('p', { class: 'eyebrow', text: 'รอบ' }), h('h1', { class: 'display t-display', text: 'เปิดรอบให้นักเรียน' })),
      form,
      resultBox),
    h('div', { class: 't-col' },
      h('h2', { class: 't-sub', text: 'รอบทั้งหมด' }),
      listBox,
      h('div', { class: 'card glass t-hint' },
        h('p', { class: 't-hint-title' }, icon('broadcast'), h('span', { text: 'นักเรียนทั้งห้องเข้าไม่ได้?' })),
        h('p', { class: 't-note', text: 'ถ้ามีการกรอกผิดกับรหัสรอบเดียวกันเกิน 100 ครั้งใน 15 นาที ระบบจะพักรหัสนั้นชั่วคราว นักเรียนจะเห็นว่า "ข้อมูลไม่ถูกต้อง" ทุกคน ให้กดเปิดรอบใหม่แล้วแจกรหัสใหม่ ความคืบหน้าเดิมยังอยู่' }))));
  return { node, destroy: () => clearInterval(timer) };
}
