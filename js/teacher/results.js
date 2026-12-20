// ผล: per-round table (every roster student), wrong % per question, owner review of short answers
// (answer_override), Excel export (SheetJS loaded only on click). #/results/<roundId>.
// round_results never carries a national id; the export copies named fields only (resultsSheets).
import { h, fill, btn, busy, field, fmtDateTime, loadSheetJs } from './ui.js';
import { fmtTime } from '../lib/guard.js';
import { resultsSheets, latestAnswers, STATUS_TH, ownerMessage } from '../lib/owner.js';

export function resultsScreen(ctx, roundArg) {
  let rounds = [];
  let round = null;
  let cls = '';
  let classes = [];
  let data = null;
  let shortQs = [];
  let answers = [];

  const roundSel = h('select', { class: 'field-input t-select' }, h('option', { text: 'กำลังโหลด…', attrs: { value: '' } }));
  const classSel = h('select', { class: 'field-input t-select' }, h('option', { text: 'ทุกห้อง', attrs: { value: '' } }));
  const summary = h('div', { class: 't-summary' });
  const exportBtn = btn('ส่งออก Excel', { icon: 'download', kind: 'outline', small: true });
  const qStats = h('ol', { class: 't-stats' });
  const tableBox = h('div', { class: 'tbl-wrap' });
  const shortBox = h('div', { class: 't-stack' });
  const msg = h('div');

  roundSel.addEventListener('change', () => ctx.go(`#/results/${encodeURIComponent(roundSel.value)}`));
  classSel.addEventListener('change', () => { cls = classSel.value; loadResults(); });

  exportBtn.addEventListener('click', () => busy(exportBtn, async () => {
    if (!data || !round) return;
    let XLSX;
    try {
      XLSX = await loadSheetJs();
    } catch {
      ctx.toast('โหลดตัวสร้างไฟล์ Excel ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง', 'bad');
      return;
    }
    const s = resultsSheets(data);
    const wb = XLSX.utils.book_new();
    const a = XLSX.utils.aoa_to_sheet(s.students);
    a['!cols'] = [{ wch: 12 }, { wch: 28 }, { wch: 10 }, { wch: 11 }, { wch: 11 }, { wch: 12 }, { wch: 18 }];
    const b = XLSX.utils.aoa_to_sheet(s.questions);
    b['!cols'] = [{ wch: 5 }, { wch: 8 }, { wch: 60 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, a, 'นักเรียน');
    XLSX.utils.book_append_sheet(wb, b, 'รายข้อ');
    XLSX.writeFile(wb, `ผล-${round.code}${cls ? `-${cls.replace(/[\\/:*?"<>|]/g, '-')}` : ''}.xlsx`);
  }));

  async function start() {
    try {
      rounds = await ctx.api.listRounds();
      ctx.cache.rounds = rounds;
    } catch (e) {
      fill(msg, h('div', { class: 'card glass' }, h('p', { text: ownerMessage(e) })));
      if (e.code === 'auth') ctx.fail(e);
      return;
    }
    if (!rounds.length) {
      fill(roundSel, h('option', { text: 'ยังไม่มีรอบ', attrs: { value: '' } }));
      fill(msg, h('div', { class: 'card glass' }, h('p', { class: 't-empty', text: 'ยังไม่มีรอบ เปิดรอบในเมนู "รอบ" แล้วผลจะมาแสดงที่นี่' })));
      return;
    }
    round = rounds.find((r) => r.id === roundArg) ?? rounds[0];
    fill(roundSel, ...rounds.map((r) => h('option', { attrs: { value: r.id }, text: `${r.code} · ${r.title}` })));
    roundSel.value = round.id;
    try {
      const qs = await ctx.api.listQuestions(round.lesson_id);
      shortQs = qs.filter((q) => q.type === 'short');
    } catch { shortQs = []; }
    await loadResults(true);
  }

  async function loadResults(first = false) {
    fill(tableBox, h('p', { class: 't-pad muted', text: 'กำลังโหลดผล…' }));
    try {
      data = await ctx.api.results(round.id, cls || null);
      if (first) {
        classes = [...new Set(data.students.map((s) => s.class).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'th'));
        fill(classSel, h('option', { text: 'ทุกห้อง', attrs: { value: '' } }), ...classes.map((c) => h('option', { attrs: { value: c }, text: c })));
      }
      answers = latestAnswers(await ctx.api.shortAnswers(round.id, shortQs.map((q) => q.id)));
    } catch (e) {
      fill(tableBox, h('p', { class: 't-pad', text: ownerMessage(e) }));
      if (e.code === 'auth') ctx.fail(e);
      return;
    }
    draw();
  }

  function draw() {
    const st = data.students;
    const n = (k) => st.filter((s) => s.status === k).length;
    const scored = st.filter((s) => s.status !== 'new' && s.score_percent !== null);
    const avg = scored.length ? Math.round(scored.reduce((a, s) => a + Number(s.score_percent), 0) / scored.length) : null;
    fill(summary, 
      h('div', { class: 't-kpi' }, h('span', { class: 'label', text: 'ครบแล้ว' }), h('span', { class: 't-kpi-n', text: `${n('done')}/${st.length}` })),
      h('div', { class: 't-kpi' }, h('span', { class: 'label', text: 'กำลังดู' }), h('span', { class: 't-kpi-n', text: String(n('watching')) })),
      h('div', { class: 't-kpi' }, h('span', { class: 'label', text: 'ยังไม่เริ่ม' }), h('span', { class: 't-kpi-n', text: String(n('new')) })),
      h('div', { class: 't-kpi' }, h('span', { class: 'label', text: 'คะแนนเฉลี่ย' }), h('span', { class: 't-kpi-n', text: avg === null ? '–' : `${avg}%` })));

    fill(qStats, ...(data.questions.length ? data.questions.map((q, i) => h('li', { class: 't-stat' },
      h('div', { class: 't-stat-top' },
        h('span', { class: 't-qmeta', text: `ข้อ ${i + 1} · ${fmtTime(q.at_second)}` }),
        h('span', { class: 't-stat-n', text: `ผิด ${Number(q.wrong_percent) || 0}%` })),
      h('span', { class: 't-qtext', text: q.text }),
      h('span', { class: 'mini-bar', attrs: { role: 'img', 'aria-label': `ตอบผิดครั้งแรก ${Number(q.wrong_percent) || 0} เปอร์เซ็นต์` } },
        h('span', { class: 'mini-fill t-bad-fill', attrs: { style: `width:${Math.max(0, Math.min(100, Number(q.wrong_percent) || 0))}%` } }))))
      : [h('li', { class: 't-empty', text: 'บทเรียนนี้ไม่มีคำถาม' })]));

    if (!st.length) {
      fill(tableBox, h('p', { class: 't-pad muted', text: 'ยังไม่มีรายชื่อนักเรียน นำเข้าในเมนู "นักเรียน"' }));
    } else {
      fill(tableBox, h('table', { class: 't-table t-res' },
        h('caption', { class: 'sr-only', text: `ผลรอบ ${round.code}` }),
        h('thead', {}, h('tr', {}, ...['รหัส', 'ชื่อ', 'ห้อง', 'ดูแล้ว', 'คะแนน', 'สถานะ', 'เสร็จเมื่อ'].map((t) => h('th', { attrs: { scope: 'col' }, text: t })))),
        h('tbody', {}, ...st.map((s) => h('tr', {},
          h('td', { class: 't-mono', text: s.sid }),
          h('td', { text: s.name }),
          h('td', { text: s.class }),
          h('td', { class: 't-numc', text: `${Number(s.percent_watched) || 0}%` }),
          h('td', { class: 't-numc', text: s.score_percent === null || s.score_percent === undefined ? '–' : `${s.score_percent}%` }),
          h('td', {}, h('span', { class: `t-status ${s.status}`, text: STATUS_TH[s.status] ?? s.status })),
          h('td', { class: 't-nowrap', text: s.completed_at ? fmtDateTime(s.completed_at) : '' }))))));
    }
    drawShort();
  }

  function drawShort() {
    if (!shortQs.length) {
      fill(shortBox);
      return;
    }
    const people = new Map(data.students.map((s) => [s.sid, s]));
    fill(shortBox, 
      h('h2', { class: 't-sub', text: 'ตรวจคำตอบสั้น' }),
      h('p', { class: 'muted t-note t-on-bg', text: 'คำตอบที่ระบบให้ผิดแต่ความหมายถูก กด "ให้ถูก" ได้ ระบบคิดคะแนนเต็มของข้อนั้นและคำนวณใหม่ (แสดงคำตอบครั้งล่าสุดของแต่ละคน)' }),
      ...shortQs.map((q) => {
        const rows = answers.filter((a) => a.question_id === q.id && people.has(a.student_id))
          .sort((a, b) => Number(a.correct) - Number(b.correct) || a.student_id.localeCompare(b.student_id));
        return h('article', { class: 'card white t-short' },
          h('p', { class: 't-qmeta', text: `${fmtTime(q.at_second)} · เฉลย: ${(q.accepted ?? []).join(' / ')}` }),
          h('h3', { class: 't-short-q', text: q.text }),
          rows.length ? h('ul', { class: 't-ans' }, ...rows.map((a) => {
            const p = people.get(a.student_id);
            const toggle = btn(a.correct ? 'ให้ผิด' : 'ให้ถูก', { kind: a.correct ? 'outline' : '', small: true, on: async (e) => {
              await busy(e.currentTarget, async () => {
                try {
                  await ctx.api.override(round.id, a.student_id, q.id, !a.correct);
                  ctx.toast(a.correct ? 'เปลี่ยนเป็นผิดแล้ว' : 'เปลี่ยนเป็นถูกแล้ว คะแนนคำนวณใหม่');
                  await loadResults();
                } catch (x) { ctx.fail(x); }
              });
            } });
            return h('li', { class: `t-ans-row ${a.correct ? 'ok' : 'miss'}` },
              h('div', { class: 't-ans-who' }, h('span', { text: p.name }), h('span', { class: 'muted t-note', text: `${a.student_id} · ${p.class}` })),
              h('p', { class: 't-ans-text', text: a.answer }),
              h('span', { class: `chip ${a.correct ? 'ok' : 'warn'}`, text: `${a.correct ? 'ถูก' : 'ผิด'}${a.override ? ' · ครูแก้' : ''}` }),
              toggle);
          })) : h('p', { class: 'muted t-note', text: 'ยังไม่มีใครตอบข้อนี้' }));
      }));
  }

  start();
  const node = h('section', { class: 't-results' },
    h('div', { class: 't-cols' },
      h('div', { class: 't-col' },
        h('div', { class: 't-head' }, h('p', { class: 'eyebrow', text: 'ผล' }), h('h1', { class: 'display t-display', text: 'ผลรายรอบ' })),
        h('div', { class: 'card white' },
          field('รอบ', roundSel),
          field('ห้อง', classSel),
          summary,
          h('div', { class: 't-actions' }, exportBtn))),
      h('div', { class: 't-col' },
        h('h2', { class: 't-sub', text: 'ตอบผิดครั้งแรกรายข้อ' }),
        h('div', { class: 'card lilac' }, qStats))),
    msg,
    h('h2', { class: 't-sub', text: 'รายชื่อนักเรียน' }),
    h('div', { class: 'card white t-tablecard' }, tableBox),
    shortBox);
  return { node };
}
