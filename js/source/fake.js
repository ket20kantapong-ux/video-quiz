// VideoSource over a timer (demo mode + tests). Same contract as youtube.js:
// createSource(el, { videoId, duration, onState, onTime, speed? }) -> { play, pause, seek, pos, destroy }
// speed: opts.speed, else the page's ?speed= (tests use it to run faster).
// adAt: demo only (index.html?demo=1&ad=<sec>): when playback first reaches that second, the source
//   reports state 'ad' for adMs (default 4 s of real time, ?speed= does not shorten it) with the lesson clock frozen and no onTime, like a
//   mid-roll ad, then goes back to 'playing'. Lets the student page's ad pause be seen and screenshotted.

const TICK_MS = 250;

function urlSpeed() {
  try {
    return Number(new URLSearchParams(globalThis.location?.search ?? '').get('speed')) || 1;
  } catch {
    return 1;
  }
}

function pad(n) {
  return String(n).padStart(2, '0');
}

export function createSource(el, opts) {
  const duration = Math.max(1, Number(opts.duration) || 1);
  const speed = Number(opts.speed) > 0 ? Number(opts.speed) : urlSpeed();
  const onState = opts.onState ?? (() => {});
  const onTime = opts.onTime ?? (() => {});

  // Keep each step <= 0.5 s of video even when sped up, like a real player polled twice a second
  // (bigger jumps would look like skipping and get seeked back).
  const tickMs = Math.max(16, Math.min(TICK_MS, 500 / speed));
  let position = 0;
  let state = 'paused';
  let timer = null;
  const adAt = Number(opts.adAt) > 0 ? Number(opts.adAt) : null;
  const adMs = Number(opts.adMs) > 0 ? Number(opts.adMs) : 4000;
  let adDone = false;
  let adTimer = null;

  // A calm placeholder "video": soft shapes and a clock, nothing copied from anywhere.
  const screen = document.createElement('div');
  screen.className = 'fake-video';
  const orbA = document.createElement('span');
  orbA.className = 'fake-orb a';
  orbA.setAttribute('aria-hidden', 'true');
  const orbB = document.createElement('span');
  orbB.className = 'fake-orb b';
  orbB.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'fake-label';
  label.textContent = 'วิดีโอทดลอง';
  const clock = document.createElement('span');
  clock.className = 'fake-clock';
  const adTag = document.createElement('span');
  adTag.className = 'fake-ad';
  adTag.textContent = 'โฆษณา (จำลอง)';
  adTag.hidden = true;
  screen.append(orbA, orbB, label, clock, adTag);
  el.replaceChildren(screen);

  const paint = () => {
    const t = Math.floor(position);
    clock.textContent = `${Math.floor(t / 60)}:${pad(t % 60)}`;
    screen.style.setProperty('--t', String(position / duration));
    screen.classList.toggle('is-playing', state === 'playing');
    adTag.hidden = state !== 'ad';
  };

  const setState = (s) => {
    if (s === state) return;
    state = s;
    paint();
    onState(s);
  };

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
    if (adTimer) clearTimeout(adTimer);
    adTimer = null;
  };

  const tick = () => {
    if (adAt !== null && !adDone && position >= adAt) {
      // mid-roll ad: the lesson clock stops, no onTime, then playback carries on
      stop();
      setState('ad');
      adTimer = setTimeout(() => {
        adTimer = null;
        adDone = true;
        setState('playing');
        timer = setInterval(tick, tickMs);
      }, adMs); // real time, not sped up, so the pause can be seen
      return;
    }
    position = Math.min(duration, position + (tickMs / 1000) * speed);
    paint();
    onTime(position);
    if (position >= duration && state === 'playing') {
      stop();
      setState('ended');
    }
  };

  paint();

  return {
    play() {
      if (state === 'playing' || state === 'ad') return;
      if (position >= duration) position = 0;
      setState('playing');
      stop();
      timer = setInterval(tick, tickMs);
    },
    pause() {
      stop();
      if (state === 'playing' || state === 'ad') setState('paused');
    },
    seek(sec) {
      position = Math.max(0, Math.min(duration, Number(sec) || 0));
      paint();
      onTime(position);
    },
    pos() {
      return position;
    },
    destroy() {
      stop();
      screen.remove();
    },
  };
}
