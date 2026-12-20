// Owner-side preview players (the owner may scrub freely; no tracking, no seek guard).
// createPreview(el, videoId) -> { duration: Promise<number>, time(), seek(s), pause(), destroy() }
//   duration resolves to the clip length in seconds read from the IFrame API (0 = could not read it),
//   or rejects with { code: 'video', yt } when YouTube refuses the clip (private, not embeddable, gone).
// createFakePreview(el, { duration }) = the same contract on a timer, for teacher.html?demo=1.
import { loadApi } from './youtube.js';
import { fmtTime } from '../lib/guard.js';

const POLL_MS = 300;
const NUDGE_MS = 2500; // no duration yet: start muted to make YouTube load the metadata
const GIVE_UP_MS = 15000;

export function createPreview(el, videoId) {
  const host = document.createElement('div');
  el.replaceChildren(host);
  let player = null;
  let destroyed = false;
  let poll = null;
  let settle;
  let refuse;
  const duration = new Promise((res, rej) => { settle = res; refuse = rej; });
  duration.catch(() => {}); // the page may not wait for it

  const stop = () => { if (poll) clearInterval(poll); poll = null; };

  loadApi().then((YT) => {
    if (destroyed) return;
    player = new YT.Player(host, {
      host: 'https://www.youtube-nocookie.com',
      videoId,
      width: '100%',
      height: '100%',
      playerVars: { controls: 1, rel: 0, playsinline: 1, modestbranding: 1, iv_load_policy: 3, origin: globalThis.location?.origin },
      events: {
        onReady: () => {
          if (destroyed) return;
          const t0 = Date.now();
          let last = 0;
          let nudged = false;
          poll = setInterval(() => {
            if (destroyed || !player) return stop();
            let d = 0;
            let id = '';
            try {
              d = Number(player.getDuration()) || 0;
              id = player.getVideoData()?.video_id ?? '';
            } catch { /* not ready */ }
            // only a reading of OUR clip, the same twice in a row (an ad would report another length)
            if (d > 0 && id === videoId && Math.abs(d - last) < 0.01) {
              stop();
              if (nudged) {
                try { player.pauseVideo(); player.seekTo(0, true); player.unMute(); } catch { /* ignore */ }
              }
              settle(d);
              return;
            }
            last = d;
            const waited = Date.now() - t0;
            if (!nudged && waited > NUDGE_MS) {
              nudged = true;
              try { player.mute(); player.playVideo(); } catch { /* ignore */ }
            }
            if (waited > GIVE_UP_MS) {
              stop();
              settle(0);
            }
          }, POLL_MS);
        },
        onError: (e) => {
          stop();
          refuse({ code: 'video', yt: e && e.data });
        },
      },
    });
  }).catch(() => refuse({ code: 'video', yt: 'api' }));

  return {
    duration,
    time() {
      try { return Number(player?.getCurrentTime()) || 0; } catch { return 0; }
    },
    seek(s) {
      try { player?.seekTo(Math.max(0, Number(s) || 0), true); } catch { /* not ready */ }
    },
    pause() {
      try { player?.pauseVideo(); } catch { /* not ready */ }
    },
    destroy() {
      destroyed = true;
      stop();
      try { player?.destroy(); } catch { /* gone */ }
      player = null;
      el.replaceChildren();
    },
  };
}

/** Demo preview: a calm placeholder with a clock, a play button and a scrub bar. */
export function createFakePreview(el, { duration = 180 } = {}) {
  const dur = Math.max(1, Math.round(Number(duration) || 180));
  let pos = 0;
  let timer = null;

  const box = document.createElement('div');
  box.className = 'fake-video';
  for (const c of ['a', 'b']) {
    const orb = document.createElement('span');
    orb.className = `fake-orb ${c}`;
    orb.setAttribute('aria-hidden', 'true');
    box.append(orb);
  }
  const label = document.createElement('span');
  label.className = 'fake-label';
  label.textContent = 'ตัวอย่างวิดีโอ (โหมดทดลอง)';
  const clock = document.createElement('span');
  clock.className = 'fake-clock';
  const bar = document.createElement('div');
  bar.className = 'fake-bar';
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'fake-play';
  const range = document.createElement('input');
  range.type = 'range';
  range.min = '0';
  range.max = String(dur);
  range.step = '1';
  range.setAttribute('aria-label', 'เลื่อนตำแหน่งวิดีโอ');
  bar.append(play, range);
  box.append(label, clock, bar);
  el.replaceChildren(box);

  const draw = () => {
    clock.textContent = `${fmtTime(pos)} / ${fmtTime(dur)}`;
    range.value = String(Math.floor(pos));
    play.textContent = timer ? 'หยุด' : 'เล่น';
    play.setAttribute('aria-label', timer ? 'หยุดวิดีโอ' : 'เล่นวิดีโอ');
    box.style.setProperty('--t', String(pos / dur));
  };
  const pause = () => { if (timer) clearInterval(timer); timer = null; draw(); };
  play.addEventListener('click', () => {
    if (timer) return pause();
    timer = setInterval(() => {
      pos = Math.min(dur, pos + 0.25);
      if (pos >= dur) pause();
      draw();
    }, 250);
    draw();
  });
  range.addEventListener('input', () => { pos = Number(range.value) || 0; draw(); });
  draw();

  return {
    duration: Promise.resolve(dur),
    time: () => pos,
    seek(s) { pos = Math.max(0, Math.min(dur, Number(s) || 0)); draw(); },
    pause,
    destroy() { pause(); el.replaceChildren(); },
  };
}
