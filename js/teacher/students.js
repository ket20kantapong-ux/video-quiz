// นักเรียน: import a roster (CSV / xlsx) -> whole-file dry run -> import in chunks; bad rows listed by
// file line; roster list with unlock. National ids live only in memory between "choose file" and the
// import call; they are never shown, logged or kept (the rows are dropped right after).
import { h, fill, icon, btn, busy, field, download, loadSheetJs, fmtDateTime } from './ui.js';
import { parseCsv, decodeText, rosterFromTable, reasonText, ownerMessage } from '../lib/owner.js';

const SHOW_MAX = 100;

export function studentsScreen(ctx) {
  let parsed = null; // { rows, lines, file }  (rows hold national ids: memory only)
  let roster = [];

  // ------------------------------------------------------------ import
  const file = h('input', { class: 't-file', attrs: { type: 'file', accept: '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
  const pick = h('label', { class: 'pill-btn outline t-pick' }, icon('upload'), h('span', { text: 'เลือกไฟล์ CSV หรือ Excel' }), file);
  const template = btn('ไฟล์ตัวอย่าง (หัวคอลัมน์)', { icon: 'download', kind: 'outline', small: true, on: () => {
    download('รายชื่อนักเรียน-ตัวอย่าง.csv', new Blob(['﻿รหัสนักเรียน,ชื่อ,ห้อง,เลขประจำตัวประชาชน\r\n'], { type: 'text/csv;charset=utf-8' }));
  } });
  const info = h('div', { attrs: { 'aria-live': 'polite' } });
  const err = h('p', { class: 'form-error', attrs: { role: 'alert' } });

  const forget = () => {
    parsed = null;
    file.value = '';
  };

  file.addEventListener('change', async () => {
    err.textContent = '';
    fill(info);
    const f = file.files && file.files[0];
    parsed = null;
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { err.textContent = 'ไฟล์ใหญ่เกิน 5 MB'; forget(); return; }
    let table;
    try {
      if (/\.xlsx$/i.test(f.name)) {
        const XLSX = await loadSheetJs();
        const wb = XLSX.read(new Uint8Array(await f.arrayBuffer()), { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        table = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
      } else if (/\.csv$/i.test(f.name) || f.type === 'text/csv') {
        table = parseCsv(decodeText(new Uint8Array(await f.arrayBuffer())));
      } else {
        err.textContent = 'รองรับเฉพาะไฟล์ .csv และ .xlsx';
        forget();
        return;
      }
    } catch {
      err.textContent = 'อ่านไฟล์ไม่ได้ (ถ้าเป็น Excel ตรวจอินเทอร์เน็ต เพราะต้องโหลดตัวอ่านไฟล์)';
      forget();
      return;
    }
    const r = rosterFromTable(table);
    if (r.error) { err.textContent = r.error; forget(); return; }
    parsed = { rows: r.rows, lines: r.lines, name: f.name };
    const go = btn(`ตรวจและนำเข้า ${r.rows.length} คน`, { icon: 'check' });
    go.classList.add('wide');
    go.addEventListener('click', () => runImport(go));
    // preview: id, name, class only (never the national id)
    fill(info, 
      h('p', { class: 't-pad0', text: `พบ ${r.rows.length} คน ในไฟล์ ${f.name}` }),
      h('div', { class: 'tbl-wrap t-mini' }, h('table', { class: 't-table' },
        h('thead', {}, h('tr', {}, ...['แถว', 'รหัส', 'ชื่อ', 'ห้อง'].map((t) => h('th', { attrs: { scope: 'col' }, text: t })))),
        h('tbody', {}, ...r.rows.slice(0, 5).map((s, i) => h('tr', {},
          h('td', { text: String(r.lines[i]) }), h('td', { class: 't-mono', text: s.sid }), h('td', { text: s.name }), h('td', { text: s.class })))))),
      r.rows.length > 5 ? h('p', { class: 'muted t-note', text: `แสดง 5 แถวแรก จาก ${r.rows.length} แถว` }) : null,
      go);
  });

  async function runImport(go) {
    if (!parsed) return;
    const { rows, lines } = parsed;
    const bar = h('span', { class: 'mini-fill' });
    const label = h('p', { class: 'muted t-note', text: 'กำลังตรวจทั้งไฟล์…' });
    const prog = h('div', { class: 't-prog' }, h('span', { class: 'mini-bar' }, bar), label);
    go.after(prog);
    await busy(go, async () => {
      try {
        const r = await ctx.api.importStudents(rows, {
          onProgress: (done, total) => {
            bar.style.width = `${Math.round((100 * done) / total)}%`;
            label.textContent = `นำเข้าแล้ว ${done} จาก ${total} คน`;
          },
        });
        if (r.bad) {
          fill(info, 
            h('div', { class: 'card pink t-bad' },
              h('p', { class: 't-warn-title', text: `ยังไม่ได้นำเข้าใครเลย: มี ${r.bad.length} แถวที่ต้องแก้` }),
              h('p', { class: 't-note', text: 'แก้ในไฟล์แล้วเลือกไฟล์ใหม่ ระบบนำเข้าเมื่อทุกแถวถูกต้องเท่านั้น' }),
              h('div', { class: 'tbl-wrap' }, h('table', { class: 't-table' },
                h('thead', {}, h('tr', {}, ...['แถวในไฟล์', 'รหัส', 'ต้องแก้'].map((t) => h('th', { attrs: { scope: 'col' }, text: t })))),
                h('tbody', {}, ...r.bad.slice(0, 200).map((b) => {
                  const i = Number(b.row) - 1;
                  return h('tr', {}, h('td', { class: 't-numc', text: String(lines[i] ?? b.row) }),
                    h('td', { class: 't-mono', text: rows[i]?.sid ?? '' }), h('td', { text: reasonText(b.reason, rows[i]) }));
                })))),
              r.bad.length > 200 ? h('p', { class: 't-note', text: `แสดง 200 แถวแรก จาก ${r.bad.length} แถว` }) : null));
        } else {
          fill(info, h('div', { class: 'card mint' },
            h('p', { class: 't-warn-title', text: `นำเข้าแล้ว ${r.imported} คน` }),
            h('p', { class: 't-note', text: 'รหัสที่มีอยู่แล้วถูกอัปเดตเป็นข้อมูลใหม่ เลขประจำตัวประชาชนเก็บแบบเข้ารหัสทางเดียว ลบไฟล์ต้นฉบับออกจากเครื่องได้เลย' })));
          loadRoster();
        }
      } catch (e) {
        prog.remove();
        go.remove(); // the rows are dropped below: choose the file again to retry
        if (e.code === 'auth' || e.code === 'forbidden') { ctx.fail(e); return; }
        const done = Number(e.imported) || 0;
        info.append(h('p', { class: 'form-error', text: done
          ? `นำเข้าได้ ${done} จาก ${rows.length} คน แล้วการเชื่อมต่อขัดข้อง เลือกไฟล์เดิมแล้วนำเข้าอีกครั้งได้ (คนที่นำเข้าแล้วจะถูกเขียนทับด้วยข้อมูลเดิม)`
          : ownerMessage(e) }));
        if (done) loadRoster();
        return;
      } finally {
        forget(); // the national ids leave memory with the parsed rows
      }
    });
  }

  const importCard = h('div', { class: 'card white' },
    h('h2', { class: 'card-title', text: 'นำเข้ารายชื่อ' }),
    h('p', { class: 'muted t-note', text: 'คอลัมน์: รหัสนักเรียน (5 หลัก), ชื่อ, ห้อง, เลขประจำตัวประชาชน (13 หลัก) แถวแรกเป็นหัวคอลัมน์ ถ้ามีแถวผิดแม้แถวเดียว ระบบไม่นำเข้าเลยและบอกแถวที่ต้องแก้' }),
    h('div', { class: 't-actions' }, pick, template),
    err,
    info,
    h('p', { class: 'muted t-note', text: 'ไฟล์ไม่ถูกอัปโหลดเก็บไว้ ระบบส่งเฉพาะข้อมูลที่ใช้ เลขประจำตัวประชาชนไม่ถูกแสดงในหน้านี้' }));

  // ------------------------------------------------------------ roster + unlock
  const count = h('p', { class: 't-kpi-line' });
  const classes = h('ul', { class: 'chips' });
  const search = h('input', { class: 'field-input t-text', attrs: { type: 'search', placeholder: 'รหัสหรือชื่อ', autocomplete: 'off' } });
  const tableBox = h('div', { class: 'tbl-wrap' });
  search.addEventListener('input', () => drawRoster());

  const sidIn = h('input', { class: 'field-input t-text t-num', attrs: { type: 'text', inputmode: 'numeric', maxlength: '5', placeholder: '5 หลัก', 'aria-label': 'รหัสนักเรียนที่จะปลดล็อก' } });
  const unlockAny = btn('ปลดล็อก', { icon: 'unlock', small: true, on: () => unlock(sidIn.value.trim(), unlockAny) });

  async function unlock(sid, b) {
    if (!/^[0-9]{5}$/.test(sid)) { ctx.toast('รหัสนักเรียนต้องเป็นตัวเลข 5 หลัก', 'bad'); return; }
    await busy(b, async () => {
      try {
        await ctx.api.unlock(sid);
        ctx.toast(`ปลดล็อก ${sid} แล้ว นักเรียนเข้าใหม่ได้ทันที`);
        loadRoster();
      } catch (e) { ctx.fail(e); }
    });
  }

  const lockedNow = (s) => s.locked_until && Date.parse(s.locked_until) > Date.now();

  function drawRoster() {
    const by = new Map();
    for (const s of roster) by.set(s.class_label || 'ไม่ระบุห้อง', (by.get(s.class_label || 'ไม่ระบุห้อง') ?? 0) + 1);
    const locked = roster.filter(lockedNow).length;
    fill(count, 
      h('span', { class: 't-kpi-n', text: String(roster.length) }), h('span', { class: 'label', text: ' คนในระบบ' }),
      locked ? h('span', { class: 'chip warn t-ml', text: `ถูกล็อก ${locked} คน` }) : null);
    fill(classes, ...[...by].sort((a, b) => a[0].localeCompare(b[0], 'th')).map(([c, n]) => h('li', { class: 'chip soft', text: `${c} · ${n}` })));
    const q = search.value.trim().toLowerCase();
    const list = roster.filter((s) => !q || s.student_id.includes(q) || s.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!!lockedNow(b)) - Number(!!lockedNow(a)) || (b.fails ?? 0) - (a.fails ?? 0));
    if (!roster.length) {
      fill(tableBox, h('p', { class: 't-pad muted', text: 'ยังไม่มีรายชื่อ นำเข้าจากไฟล์ทางซ้าย' }));
      return;
    }
    fill(tableBox, h('table', { class: 't-table t-roster' },
      h('thead', {}, h('tr', {}, ...['รหัส', 'ชื่อ', 'สถานะ', '', 'ห้อง'].map((t) => h('th', { attrs: { scope: 'col' }, text: t })))),
      h('tbody', {}, ...list.slice(0, SHOW_MAX).map((s) => {
        const lock = lockedNow(s);
        const st = lock ? `ล็อกถึง ${fmtDateTime(s.locked_until)}` : s.fails ? `กรอกผิด ${s.fails} ครั้ง` : 'ปกติ';
        const b = (lock || s.fails) ? btn('ปลดล็อก', { icon: 'unlock', kind: 'outline', small: true }) : null;
        b?.addEventListener('click', () => unlock(s.student_id, b));
        return h('tr', { class: lock ? 't-locked' : '' },
          h('td', { class: 't-mono', text: s.student_id }), h('td', { text: s.name }),
          h('td', { class: 't-nowrap', text: st }), h('td', {}, b), h('td', { class: 't-nowrap', text: s.class_label }));
      }))),
      list.length > SHOW_MAX ? h('p', { class: 'muted t-note t-pad', text: `แสดง ${SHOW_MAX} คนแรก จาก ${list.length} คน พิมพ์ค้นหาเพื่อหาคนที่ต้องการ` }) : null);
  }

  function loadRoster() {
    fill(tableBox, h('p', { class: 't-pad muted', text: 'กำลังโหลดรายชื่อ…' }));
    ctx.api.listStudents().then((rs) => { roster = rs; drawRoster(); }, (e) => {
      fill(tableBox, h('p', { class: 't-pad', text: ownerMessage(e) }));
      if (e.code === 'auth') ctx.fail(e);
    });
  }
  loadRoster();

  const node = h('section', { class: 't-cols t-wide-right' },
    h('div', { class: 't-col' },
      h('div', { class: 't-head' }, h('p', { class: 'eyebrow', text: 'นักเรียน' }), h('h1', { class: 'display t-display', text: 'รายชื่อนักเรียน' })),
      importCard),
    h('div', { class: 't-col' },
      h('div', { class: 'card lilac' },
        count, classes,
        h('div', { class: 't-unlock' }, field('ปลดล็อกด้วยรหัส', sidIn, 'กรอกผิด 5 ครั้งจะล็อก 15 นาที'), unlockAny)),
      h('div', { class: 'card white t-tablecard' }, field('ค้นหา', search), tableBox)));
  return { node, destroy: forget };
}
