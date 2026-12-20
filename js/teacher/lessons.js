// บทเรียน: list + create from a YouTube link (#/lessons) and the question editor (#/lessons/<id>).
import { h, fill, icon, btn, iconBtn, busy, field } from './ui.js';
import { parseYoutubeId, fmtTime } from '../lib/guard.js';
import { parseTime, buildQuestion, questionToForm, durationMismatch, ownerMessage, storedDuration, lastQuestionSecond, openRoundFor } from '../lib/owner.js';

const TYPE_LABEL = { mc: 'เลือกตอบ', tf: 'ถูก / ผิด', short: 'ตอบสั้น' };
const TONES = ['lilac', 'mint', 'pink', 'white'];
const VIDEO_ERR = 'YouTube ไม่ให้เปิดคลิปนี้ในเว็บอื่น (เป็นคลิปส่วนตัว ถูกลบ หรือเจ้าของปิดการฝัง) เลือกคลิปอื่น';
const API_ERR = 'โหลดเครื่องเล่น YouTube ไม่ได้ ตรวจอินเทอร์เน็ตแล้วโหลดหน้าใหม่';
/** preview.duration rejection -> Thai text: the player script did not load (offline) vs YouTube refused the clip. */
const videoErrText = (e) => (e && e.yt === 'api' ? API_ERR : VIDEO_ERR);

export function lessonsScreen(ctx, arg) {
  return arg ? editor(ctx, arg) : list(ctx);
}

// ------------------------------------------------------------ list + create
function list(ctx) {
  let preview = null;
  const listBox = h('div', { class: 't-stack' }, h('div', { class: 'card glass loading-card' },
    h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('p', { text: 'กำลังโหลดบทเรียน…' })));

  const link = h('input', { class: 'field-input t-text', attrs: { type: 'url', inputmode: 'url', placeholder: 'https://youtu.be/…', autocomplete: 'off', spellcheck: 'false' } });
  const title = h('input', { class: 'field-input t-text', attrs: { type: 'text', maxlength: '200', placeholder: 'เช่น วัฏจักรของน้ำ', autocomplete: 'off' } });
  const dur = h('input', { class: 'field-input t-text', attrs: { type: 'text', inputmode: 'numeric', placeholder: 'นาที:วินาที', autocomplete: 'off' } });
  const err = h('p', { class: 'form-error', attrs: { role: 'alert' } });
  const status = h('p', { class: 'muted t-note', attrs: { 'aria-live': 'polite' } });
  const video = h('div', { class: 'video t-video' });
  const save = btn('สร้างบทเรียน', { icon: 'plus', type: 'submit' });
  save.classList.add('wide');
  const stage = h('div', { class: 't-stage', attrs: { hidden: true } }, video, status, field('ความยาวคลิป', dur, 'อ่านจาก YouTube ตรวจให้ตรง'));
  const check = btn('ตรวจลิงก์', { icon: 'link', kind: 'outline' });
  let videoId = null;

  const reset = () => {
    preview?.destroy();
    preview = null;
    videoId = null;
    stage.hidden = true;
    dur.value = '';
    status.textContent = '';
  };
  link.addEventListener('input', () => { if (videoId && parseYoutubeId(link.value) !== videoId) reset(); });

  const loadPreview = () => {
    const id = parseYoutubeId(link.value);
    if (!id) {
      err.textContent = 'ลิงก์ไม่ใช่วิดีโอ YouTube (ใช้ลิงก์แบบ youtube.com/watch?v=… youtu.be/… หรือ shorts/…)';
      link.focus();
      return false;
    }
    err.textContent = '';
    if (id === videoId) return true;
    reset();
    videoId = id;
    stage.hidden = false;
    status.textContent = 'กำลังอ่านความยาวคลิป…';
    preview = ctx.createPreview(video, { youtube_id: id });
    preview.duration.then((d) => {
      if (videoId !== id) return;
      if (d > 0) {
        // rounded down: the stored end must never be after the real end (final review I-1)
        dur.value = fmtTime(storedDuration(d));
        status.textContent = `อ่านความยาวคลิปได้ ${fmtTime(storedDuration(d))} ตรวจกับคลิปให้ตรงก่อนบันทึก`;
      } else {
        status.textContent = 'อ่านความยาวคลิปไม่ได้ เล่นคลิปสักครู่ หรือกรอกความยาวเอง';
      }
    }, (e) => {
      if (videoId !== id) return;
      status.textContent = '';
      err.textContent = videoErrText(e);
    });
    return true;
  };
  check.addEventListener('click', loadPreview);

  const form = h('form', { class: 'card white t-create', attrs: { novalidate: true } },
    h('h2', { class: 'card-title', text: 'สร้างบทเรียนใหม่' }),
    field('ลิงก์วิดีโอ YouTube', link),
    h('div', { class: 't-row-end' }, check),
    field('ชื่อบทเรียน', title),
    stage,
    err,
    save);

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!loadPreview()) return;
    const t = title.value.trim();
    const d = parseTime(dur.value);
    if (!t) { err.textContent = 'ตั้งชื่อบทเรียน'; title.focus(); return; }
    if (err.textContent === VIDEO_ERR || err.textContent === API_ERR) return;
    if (!d || d <= 0) { err.textContent = 'กรอกความยาวคลิป เช่น 4:35'; dur.focus(); return; }
    await busy(save, async () => {
      try {
        const l = await ctx.api.createLesson({ title: t, youtube_id: videoId, duration: d });
        ctx.cache.lessons = null;
        ctx.toast('สร้างบทเรียนแล้ว เพิ่มคำถามได้เลย');
        ctx.go(`#/lessons/${encodeURIComponent(l.id)}`);
      } catch (e) {
        ctx.fail(e, 'lesson');
      }
    });
  });

  const draw = (lessons) => {
    if (!lessons.length) {
      fill(listBox, h('div', { class: 'card glass' },
        h('p', { class: 't-empty', text: 'ยังไม่มีบทเรียน เริ่มจากวางลิงก์ YouTube ในการ์ด "สร้างบทเรียนใหม่"' })));
      return;
    }
    fill(listBox, ...lessons.map((l, i) => {
      const card = h('article', { class: `card ${TONES[i % TONES.length]} t-lesson` },
        h('h3', { class: 't-lesson-title', text: l.title }),
        h('ul', { class: 'chips' },
          h('li', { class: 'chip soft', text: `ยาว ${fmtTime(l.duration)}` }),
          h('li', { class: `chip ${l.questions ? 'soft' : 'warn'}`, text: l.questions ? `${l.questions} คำถาม` : 'ยังไม่มีคำถาม' })),
        h('div', { class: 't-actions' },
          btn('แก้ไขคำถาม', { icon: 'edit', small: true, on: () => ctx.go(`#/lessons/${encodeURIComponent(l.id)}`) }),
          btn('เปิดรอบ', { icon: 'broadcast', kind: 'outline', small: true, on: () => ctx.go(`#/rounds/${encodeURIComponent(l.id)}`) }),
          iconBtn('trash', `ลบบทเรียน ${l.title}`, async (e) => {
            const b = e.currentTarget;
            if (!(await ctx.confirm(`ลบบทเรียน "${l.title}" และคำถามทั้งหมดของบทเรียนนี้?`, { ok: 'ลบบทเรียน', danger: true }))) return;
            await busy(b, async () => {
              try {
                await ctx.api.deleteLesson(l.id);
                ctx.toast('ลบบทเรียนแล้ว');
                load();
              } catch (x) {
                ctx.fail(x, 'lesson');
              }
            });
          })));
      return card;
    }));
  };

  const load = () => ctx.api.listLessons().then((ls) => { ctx.cache.lessons = ls; draw(ls); }, (e) => {
    fill(listBox, h('div', { class: 'card glass' }, h('p', { text: ownerMessage(e) }), btn('ลองอีกครั้ง', { icon: 'refresh', on: load })));
    if (e.code === 'auth') ctx.fail(e);
  });
  load();

  const node = h('section', { class: 't-cols' },
    h('div', { class: 't-col' },
      h('div', { class: 't-head' }, h('p', { class: 'eyebrow', text: 'บทเรียน' }), h('h1', { class: 'display t-display', text: 'บทเรียนของฉัน' })),
      form),
    h('div', { class: 't-col' }, h('h2', { class: 't-sub', text: 'บทเรียนทั้งหมด' }), listBox));
  return { node, destroy: () => preview?.destroy() };
}

// ------------------------------------------------------------ editor
function editor(ctx, id) {
  let preview = null;
  let clock = null;
  let lesson = null;
  let questions = [];
  const left = h('div', { class: 't-col' });
  const right = h('div', { class: 't-col' });
  const node = h('section', { class: 't-cols t-editor' }, left, right);
  left.append(h('div', { class: 'card glass loading-card' }, h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('p', { text: 'กำลังโหลดบทเรียน…' })));

  const back = h('a', { class: 't-back', attrs: { href: '#/lessons' } }, icon('back'), h('span', { text: 'บทเรียนทั้งหมด' }));
  const nowText = h('span', { class: 't-now', attrs: { 'aria-live': 'off' }, text: 'ตอนนี้ 0:00' });
  const warn = h('div', { class: 'card pink t-warn', attrs: { hidden: true, role: 'status' } });
  const live = h('div', { class: 'card pink t-warn t-live', attrs: { hidden: true, role: 'status' } },
    h('p', { class: 't-warn-title', text: 'มีรอบที่เปิดอยู่ของบทเรียนนี้' }),
    h('p', { class: 't-note', text: 'แก้คำถามอาจกระทบนักเรียนที่กำลังดู: คำถามที่เพิ่มใหม่นักเรียนจะเห็นตอนดูจบ คำถามที่ลบจะหายไปจากหน้าของนักเรียน ถ้าไม่จำเป็นให้แก้หลังปิดรอบ' }));
  const qList = h('ol', { class: 't-qlist' });
  const formBox = h('div', { class: 't-qform-box' });

  async function start() {
    try {
      let lessons = ctx.cache.lessons;
      if (!lessons?.some((l) => l.id === id)) lessons = await ctx.api.listLessons();
      ctx.cache.lessons = lessons;
      lesson = lessons.find((l) => l.id === id) ?? null;
      if (!lesson) {
        fill(left, back, h('div', { class: 'card glass' }, h('p', { text: 'ไม่พบบทเรียนนี้ อาจถูกลบไปแล้ว' })));
        return;
      }
      questions = await ctx.api.listQuestions(id);
    } catch (e) {
      fill(left, back, h('div', { class: 'card glass' }, h('p', { text: ownerMessage(e) }), btn('ลองอีกครั้ง', { icon: 'refresh', on: start })));
      if (e.code === 'auth') ctx.fail(e);
      return;
    }
    drawLeft();
    drawQuestions();
    // a live round of this lesson: warn before edits reach students who are watching (final review I-5)
    ctx.api.listRounds().then((rs) => {
      ctx.cache.rounds = rs;
      live.hidden = !openRoundFor(rs, id);
    }, () => {});
    fill(formBox, h('div', { class: 'card glass t-hint' },
      h('p', { text: 'เล่นวิดีโอ หยุดตรงที่ต้องการ แล้วกด "เพิ่มคำถามตรงนี้" หรือกดเพิ่มคำถามแล้วพิมพ์เวลาเอง' })));
    fill(right, 
      live,
      h('div', { class: 't-qhead' }, h('h2', { class: 't-sub', text: 'คำถามในบทเรียน' }),
        btn('เพิ่มคำถาม', { icon: 'plus', small: true, on: () => openForm(null, Math.floor(preview?.time() ?? 0)) })),
      h('div', { class: 'card white t-qcard' }, qList),
      formBox);
  }

  function drawLeft() {
    const titleIn = h('input', { class: 'field-input t-text t-title-in', attrs: { type: 'text', maxlength: '200', 'aria-label': 'ชื่อบทเรียน' }, props: { value: lesson.title } });
    const saveTitle = btn('บันทึกชื่อ', { kind: 'outline', small: true, on: async (e) => {
      const t = titleIn.value.trim();
      if (!t || t === lesson.title) return;
      await busy(e.currentTarget, async () => {
        try {
          await ctx.api.updateLesson(lesson.id, { title: t });
          lesson.title = t;
          ctx.cache.lessons = null;
          ctx.toast('บันทึกชื่อแล้ว');
        } catch (x) { ctx.fail(x, 'lesson'); }
      });
    } });
    const video = h('div', { class: 'video t-video' });
    const add = btn('เพิ่มคำถามตรงนี้', { icon: 'plus', on: () => {
      preview?.pause();
      openForm(null, Math.floor(preview?.time() ?? 0));
    } });
    fill(left, 
      back,
      h('div', { class: 't-head' }, h('p', { class: 'eyebrow', text: 'แก้ไขบทเรียน' }), h('h1', { class: 'display t-display t-clip', text: lesson.title })),
      h('div', { class: 't-title-row' }, titleIn, saveTitle),
      video,
      h('div', { class: 't-now-row' }, nowText, add),
      h('p', { class: 'muted t-note', text: `ความยาวที่บันทึกไว้ ${fmtTime(lesson.duration)} · รหัสคลิป ${lesson.youtube_id}` }),
      warn);
    // drawn again after "ใช้ความยาวใหม่": stop the old clock and player first
    if (clock) clearInterval(clock);
    preview?.destroy();
    preview = ctx.createPreview(video, lesson);
    clock = setInterval(() => { nowText.textContent = `ตอนนี้ ${fmtTime(preview?.time() ?? 0)}`; }, 500);
    preview.duration.then((d) => {
      if (durationMismatch(lesson.duration, d)) showWarn(d);
    }, (e) => {
      warn.hidden = false;
      fill(warn, h('p', { text: e && e.yt === 'api' ? API_ERR : `${VIDEO_ERR} นักเรียนจะดูบทเรียนนี้ไม่ได้` }));
    });
  }

  function showWarn(d) {
    const nd = storedDuration(d);
    warn.hidden = false;
    fill(warn, 
      h('p', { class: 't-warn-title', text: `ความยาวคลิปจาก YouTube (${fmtTime(nd)}) ไม่ตรงกับที่บันทึกไว้ (${fmtTime(lesson.duration)})` }),
      h('p', { class: 't-note', text: 'ถ้าความยาวไม่ตรง ระบบของนักเรียนจะถือว่าวิดีโอเป็นโฆษณาและไม่นับเวลาดู ถ้าเพิ่งเปลี่ยนคลิปหรือบันทึกผิด ให้ใช้ความยาวใหม่ (ถ้าตอนนี้มีโฆษณาขึ้นอยู่ ให้รอโฆษณาจบแล้วโหลดหน้าใหม่ก่อน)' }),
      btn(`ใช้ความยาวใหม่ ${fmtTime(nd)}`, { small: true, on: async (e) => {
        if (!(await ctx.confirm(`เปลี่ยนความยาวบทเรียนเป็น ${fmtTime(nd)}?`, { ok: 'เปลี่ยนความยาว' }))) return;
        await busy(e.currentTarget, async () => {
          try {
            await ctx.api.updateLesson(lesson.id, { duration: nd });
            lesson.duration = nd;
            ctx.cache.lessons = null;
            warn.hidden = true;
            ctx.toast('บันทึกความยาวใหม่แล้ว');
            drawLeft();
          } catch (x) { ctx.fail(x, 'lesson'); }
        });
      } }));
  }

  function drawQuestions() {
    questions.sort((a, b) => a.at_second - b.at_second);
    if (!questions.length) {
      fill(qList, h('li', { class: 't-empty', text: 'ยังไม่มีคำถาม' }));
      return;
    }
    fill(qList, ...questions.map((q, i) => h('li', { class: 't-qrow' },
      h('button', { class: 't-qtime', attrs: { type: 'button', 'aria-label': `ไปที่ ${fmtTime(q.at_second)}` }, on: { click: () => preview?.seek(q.at_second) } },
        icon('play'), h('span', { text: fmtTime(q.at_second) })),
      h('div', { class: 't-qbody' },
        h('span', { class: 't-qmeta', text: `ข้อ ${i + 1} · ${TYPE_LABEL[q.type] ?? q.type} · ${q.points} คะแนน` }),
        h('span', { class: 't-qtext', text: q.text })),
      h('div', { class: 't-qacts' },
        iconBtn('edit', `แก้คำถามข้อ ${i + 1}`, () => openForm(q)),
        iconBtn('trash', `ลบคำถามข้อ ${i + 1}`, async (e) => {
          const b = e.currentTarget;
          if (!(await ctx.confirm(`ลบคำถามข้อ ${i + 1}?`, { ok: 'ลบคำถาม', danger: true }))) return;
          await busy(b, async () => {
            try {
              await ctx.api.deleteQuestion(q.id);
              questions = questions.filter((x) => x.id !== q.id);
              ctx.cache.lessons = null;
              drawQuestions();
              ctx.toast('ลบคำถามแล้ว');
            } catch (x) { ctx.fail(x, 'question'); }
          });
        })))));
  }

  function openForm(q, atSecond = 0) {
    const f = q ? questionToForm(q) : { type: 'mc', at: fmtTime(atSecond), text: '', options: ['', '', '', ''], correct: 0, tf: true, accepted: '', points: '1', explanation: '' };
    const name = `qt-${Math.random().toString(36).slice(2, 7)}`;
    const typeBox = h('div', { class: 't-seg', attrs: { role: 'radiogroup', 'aria-label': 'ชนิดคำถาม' } },
      ...['mc', 'tf', 'short'].map((t) => h('label', { class: 't-seg-opt' },
        h('input', { attrs: { type: 'radio', name, value: t }, props: { checked: f.type === t } }),
        h('span', { text: TYPE_LABEL[t] }))));
    const at = h('input', { class: 'field-input t-text', attrs: { type: 'text', inputmode: 'numeric', placeholder: 'นาที:วินาที' }, props: { value: f.at } });
    const useNow = btn('ใช้เวลาปัจจุบัน', { kind: 'outline', small: true, on: () => { at.value = fmtTime(Math.floor(preview?.time() ?? 0)); } });
    const text = h('textarea', { class: 'field-input t-area', attrs: { rows: '3', maxlength: '1000', placeholder: 'พิมพ์คำถาม' }, props: { value: f.text } });

    const optName = `qc-${Math.random().toString(36).slice(2, 7)}`;
    const opts = [0, 1, 2, 3].map((i) => {
      const input = h('input', { class: 'field-input t-text', attrs: { type: 'text', maxlength: '300', placeholder: i < 2 ? `ตัวเลือก ${i + 1}` : `ตัวเลือก ${i + 1} (ไม่บังคับ)`, 'aria-label': `ตัวเลือก ${i + 1}` }, props: { value: f.options[i] ?? '' } });
      const radio = h('input', { attrs: { type: 'radio', name: optName, value: String(i), 'aria-label': `ตัวเลือก ${i + 1} เป็นคำตอบที่ถูก` }, props: { checked: f.correct === i } });
      return { input, radio, row: h('div', { class: 't-opt' }, h('label', { class: 't-opt-ok' }, radio, h('span', { class: 't-dot', attrs: { 'aria-hidden': 'true' } }), h('span', { text: 'ถูก' })), input) };
    });
    const mcBox = h('div', { class: 't-kind' }, h('p', { class: 'field-label', text: 'ตัวเลือก (2–4 ข้อ) · ติ๊กข้อที่ถูก' }), ...opts.map((o) => o.row));
    const tfName = `qf-${Math.random().toString(36).slice(2, 7)}`;
    const tfBox = h('div', { class: 't-kind' }, h('p', { class: 'field-label', text: 'เฉลย' }),
      h('div', { class: 't-seg', attrs: { role: 'radiogroup', 'aria-label': 'เฉลย' } },
        h('label', { class: 't-seg-opt' }, h('input', { attrs: { type: 'radio', name: tfName, value: 'true' }, props: { checked: f.tf === true } }), h('span', { text: 'ถูก' })),
        h('label', { class: 't-seg-opt' }, h('input', { attrs: { type: 'radio', name: tfName, value: 'false' }, props: { checked: f.tf === false } }), h('span', { text: 'ผิด' }))));
    const accepted = h('textarea', { class: 'field-input t-area', attrs: { rows: '3', placeholder: 'บรรทัดละ 1 คำตอบ เช่น\nดวงอาทิตย์\nแสงแดด' }, props: { value: f.accepted } });
    const shortBox = h('div', { class: 't-kind' }, field('คำตอบที่ยอมรับ', accepted, 'บรรทัดละ 1 คำตอบ'),
      h('p', { class: 'muted t-note', text: 'ระบบไม่สนตัวพิมพ์เล็ก-ใหญ่ ช่องว่างซ้ำ และเลขไทย/อารบิก ตรวจคำตอบเพิ่มได้ภายหลังในหน้าผล' }));
    const points = h('input', { class: 'field-input t-text t-num', attrs: { type: 'text', inputmode: 'numeric', maxlength: '3' }, props: { value: f.points } });
    const explanation = h('textarea', { class: 'field-input t-area', attrs: { rows: '2', maxlength: '1000', placeholder: 'แสดงให้นักเรียนเห็นหลังตอบ' }, props: { value: f.explanation } });
    const err = h('p', { class: 'form-error', attrs: { role: 'alert' } });
    const save = btn(q ? 'บันทึกการแก้ไข' : 'บันทึกคำถาม', { icon: 'check', type: 'submit' });

    const type = () => typeBox.querySelector('input:checked')?.value ?? 'mc';
    const showKind = () => {
      mcBox.hidden = type() !== 'mc';
      tfBox.hidden = type() !== 'tf';
      shortBox.hidden = type() !== 'short';
    };
    typeBox.addEventListener('change', showKind);
    showKind();

    const form = h('form', { class: 'card white t-qform', attrs: { novalidate: true } },
      h('h2', { class: 'card-title', text: q ? 'แก้ไขคำถาม' : 'คำถามใหม่' }),
      q ? h('p', { class: 'muted t-note', text: 'แก้เฉลยหลังจากนักเรียนตอบแล้ว ไม่เปลี่ยนคะแนนที่นักเรียนได้ไปแล้ว' }) : null,
      typeBox,
      h('div', { class: 't-at' }, field('เวลาในคลิป', at, `ไม่เกิน ${fmtTime(lastQuestionSecond(lesson.duration))}`), useNow),
      field('คำถาม', text),
      mcBox, tfBox, shortBox,
      h('div', { class: 't-grid2' }, field('คะแนน', points, '1–100'), h('span')),
      field('คำอธิบายหลังตอบ', explanation, 'ไม่บังคับ'),
      err,
      h('div', { class: 't-actions' }, save, btn('ยกเลิก', { kind: 'outline', on: () => closeForm() })));

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const r = buildQuestion({
        type: type(), at: at.value, text: text.value,
        options: opts.map((o) => o.input.value),
        correct: (() => { const c = opts.findIndex((o) => o.radio.checked); return c < 0 ? null : c; })(),
        tf: (() => { const v = tfBox.querySelector('input:checked')?.value; return v === undefined ? null : v === 'true'; })(),
        accepted: accepted.value, points: points.value, explanation: explanation.value,
      }, lesson.duration);
      if (r.error) {
        err.textContent = r.error;
        ({ at, text, points, explanation, accepted }[r.field] ?? null)?.focus();
        return;
      }
      err.textContent = '';
      await busy(save, async () => {
        try {
          const saved = await ctx.api.saveQuestion(lesson.id, r.row, q?.id ?? null);
          questions = questions.filter((x) => x.id !== saved.id).concat(saved);
          ctx.cache.lessons = null;
          drawQuestions();
          closeForm();
          ctx.toast(q ? 'บันทึกการแก้ไขแล้ว' : 'เพิ่มคำถามแล้ว');
        } catch (e) {
          err.textContent = ownerMessage(e);
          if (e.code === 'auth') ctx.fail(e);
        }
      });
    });
    fill(formBox, form);
    form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    text.focus({ preventScroll: true });
  }

  function closeForm() {
    fill(formBox);
  }

  start();
  return {
    node,
    destroy() {
      if (clock) clearInterval(clock);
      preview?.destroy();
    },
  };
}
