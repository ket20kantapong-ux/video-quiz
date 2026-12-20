// VideoSource over the YouTube IFrame API. Same contract as fake.js:
// createSource(el, { videoId, duration, onState, onTime, onError? }) -> { play, pause, seek, pos, destroy }
// onState gets 'playing' | 'paused' | 'ad' | 'ended'; onTime gets only lesson seconds we trust.
//
// The rule (docs/spike-ads-result.md): a position is counted only when the player is playing,
// the video id is the lesson's, the duration matches the saved duration (isAdState), the
// metadata is loaded, and the clock moved forward since the last sample. Everything else is
// held back, so an ad's clock can never pop a question or move progress.
// Nothing here touches window/document at import time (createTracker is tested in Node).
import { isAdState } from '../lib/guard.js';

/** YT.PlayerState values (kept here so the tracker does not need the API loaded). */
export const YT_STATE = Object.freeze({ UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 });

const TICK_MS = 500;
const MOVED = 0.01; // seconds the clock must move forward between samples to count as playing
const SETTLE_TICKS = 4; // 2 s at 500 ms
const JUMP = 3; // seconds: a bigger step between two samples (outside our own seek) is a discontinuity
const CALM_STEPS = 2; // forward steps of <= JUMP needed after a discontinuity before counting again
const API_URL = 'https://www.youtube.com/iframe_api';

/**
 * Pure classifier for one 500 ms sample { yt, time, duration, id } of the player.
 * step() -> { state, emit } where emit is a lesson second to pass to onTime, or null.
 * - metadata not loaded (duration not a positive number, no id) -> 'paused'-like, nothing counted
 * - isAdState true for 2 samples in a row -> 'ad' (the first odd sample holds as 'paused')
 * - after an ad, 'ad' stays until the lesson clock really moves forward
 * - after seeked(), samples far from the target are ignored for up to 4 samples (stale clock)
 * - outside that window, a clock step of more than 3 s (either way) is untrusted: nothing is
 *   counted until the clock has moved forward normally (<= 3 s) twice in a row
 */
export function createTracker({ videoId, duration }) {
  const expectedId = String(videoId ?? '');
  const expectedDuration = Number(duration);
  let state = 'paused';
  let trusted = 0; // last lesson second we passed on (pos())
  let prevRaw = 0; // last raw lesson-clock sample, for "did it move"
  let streak = 0; // consecutive samples that look like an ad
  let afterAd = false;
  let target = 0; // our last seek target
  let settle = 0; // samples left in which the clock must land near target before it counts
  let calm = CALM_STEPS; // normal forward steps seen since the last discontinuity
  let anchored = false; // false until the first real sample or our own seek: the initial 0 is no reference

  const hold = () => (state === 'ad' ? 'ad' : 'paused');

  return {
    step(sample) {
      const { yt, time, id } = sample ?? {};
      const playerDuration = Number(sample?.duration);
      const metaOk = typeof id === 'string' && id !== '' && Number.isFinite(playerDuration) && playerDuration > 0;
      if (!metaOk) {
        streak = 0;
        state = hold();
        return { state, emit: null };
      }
      if (isAdState({ expectedId, expectedDuration, playerId: id, playerDuration })) {
        streak += 1;
        if (streak >= 2) {
          state = 'ad';
          afterAd = true;
        } else {
          state = hold();
        }
        return { state, emit: null };
      }
      streak = 0;
      const t = Number(time);
      if (!Number.isFinite(t) || t < 0) {
        state = hold();
        return { state, emit: null };
      }
      if (settle > 0) {
        // Right after our own seekTo the player may still report the old clock for a sample.
        if (t >= target - 1 && t <= target + 2) {
          settle = 0;
        } else {
          settle -= 1;
          if (settle === 0) prevRaw = null; // never landed: re-anchor on the next sample
          if (yt !== YT_STATE.PLAYING && yt !== YT_STATE.BUFFERING && yt !== YT_STATE.ENDED) state = 'paused';
          return { state, emit: null };
        }
      }
      const jumped = anchored && prevRaw !== null && Math.abs(t - prevRaw) > JUMP;
      const moved = prevRaw !== null && !jumped && t > prevRaw + MOVED;
      prevRaw = t;
      anchored = true;
      if (jumped) calm = 0;
      else if (moved && calm < CALM_STEPS) calm += 1;
      const trust = moved && calm >= CALM_STEPS;
      let emit = null;
      if (yt === YT_STATE.PLAYING) {
        if (trust) {
          afterAd = false;
          state = 'playing';
          trusted = Math.min(t, expectedDuration);
          emit = trusted;
        } else {
          state = afterAd ? 'ad' : 'playing';
        }
      } else if (yt === YT_STATE.ENDED && t < expectedDuration - 3) {
        state = 'paused'; // the player stopped early (error, network): not the lesson's end
      } else if (yt === YT_STATE.ENDED) {
        afterAd = false;
        state = 'ended';
        if (trust) {
          trusted = Math.min(t, expectedDuration);
          emit = trusted;
        }
      } else if (yt === YT_STATE.BUFFERING) {
        state = state === 'playing' || state === 'ad' ? state : 'paused';
      } else {
        state = 'paused';
      }
      return { state, emit };
    },
    /** Our own seek: the next samples count from here (samples far from it are ignored for up to 2 s). */
    seeked(sec) {
      trusted = sec;
      prevRaw = sec;
      target = sec;
      settle = SETTLE_TICKS;
      calm = CALM_STEPS; // our own seek is not a discontinuity
      anchored = true;
    },
    pos() {
      return trusted;
    },
    state() {
      return state;
    },
  };
}

let apiPromise = null;

export function loadApi() {
  const w = globalThis.window;
  if (w.YT && typeof w.YT.Player === 'function') return Promise.resolve(w.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      apiPromise = null;
      reject(new Error('youtube api timeout'));
    }, 20000);
    const prev = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      if (typeof prev === 'function') prev();
      resolve(w.YT);
    };
    const s = document.createElement('script');
    s.src = API_URL;
    s.async = true;
    s.onerror = () => {
      clearTimeout(timer);
      apiPromise = null;
      reject(new Error('youtube api failed to load'));
    };
    document.head.append(s);
  });
  return apiPromise;
}

export function createSource(el, opts) {
  const videoId = String(opts.videoId ?? '');
  const duration = Math.max(1, Number(opts.duration) || 1);
  const onState = opts.onState ?? (() => {});
  const onTime = opts.onTime ?? (() => {});
  const onError = opts.onError ?? (() => {});
  const tracker = createTracker({ videoId, duration });

  let player = null;
  let ready = false;
  let destroyed = false;
  let timer = null;
  let reported = 'paused';
  let wantPlay = false;
  let pending = null; // seek target to apply when playback starts

  const host = document.createElement('div');
  el.replaceChildren(host);

  const report = (s) => {
    if (s === reported) return;
    reported = s;
    onState(s);
  };

  const tick = () => {
    if (!ready || destroyed || !player) return;
    let sample;
    try {
      if (player.getPlaybackRate() !== 1) player.setPlaybackRate(1);
      const data = player.getVideoData() ?? {};
      sample = { yt: player.getPlayerState(), time: player.getCurrentTime(), duration: player.getDuration(), id: data.video_id };
    } catch {
      sample = null;
    }
    const r = tracker.step(sample);
    // time first: the flow may open a question at this second before it hears 'playing'
    if (r.emit !== null) onTime(r.emit);
    if (destroyed) return; // onTime may have torn the page down
    report(r.state);
  };

  const fail = (code) => {
    if (destroyed) return;
    report('paused');
    onError(code);
  };

  loadApi().then((YT) => {
    if (destroyed) return;
    player = new YT.Player(host, {
      host: 'https://www.youtube-nocookie.com',
      videoId,
      width: '100%',
      height: '100%',
      playerVars: {
        controls: 0, disablekb: 1, rel: 0, playsinline: 1, fs: 0, iv_load_policy: 3, modestbranding: 1,
        origin: globalThis.location?.origin,
      },
      events: {
        onReady: () => {
          if (destroyed) return;
          ready = true;
          try { player.setPlaybackRate(1); } catch { /* not ready yet */ }
          timer = setInterval(tick, TICK_MS);
          if (wantPlay) api.play();
        },
        onStateChange: () => tick(),
        onPlaybackRateChange: (e) => {
          if (destroyed || !player) return;
          if (e && e.data !== 1) {
            try { player.setPlaybackRate(1); } catch { /* player gone */ }
          }
        },
        onError: (e) => fail(e && e.data),
      },
    });
  }).catch(() => fail('api'));

  const api = {
    play() {
      if (destroyed) return;
      wantPlay = true;
      if (!ready) return;
      if (pending !== null) {
        // the settle window may have run out while the video sat cued: re-arm it for this seek
        tracker.seeked(pending);
        player.seekTo(pending, true);
        pending = null;
      }
      player.playVideo();
    },
    pause() {
      if (destroyed) return;
      wantPlay = false;
      if (ready) player.pauseVideo();
    },
    seek(sec) {
      if (destroyed) return;
      const to = Math.max(0, Math.min(duration, Number(sec) || 0));
      tracker.seeked(to);
      const st = ready ? player.getPlayerState() : YT_STATE.UNSTARTED;
      // seekTo on an unstarted / cued video starts it; keep the target for play() instead.
      if (st === YT_STATE.UNSTARTED || st === YT_STATE.CUED) pending = to;
      else player.seekTo(to, true);
      if (reported !== 'ad') onTime(to);
    },
    pos() {
      return tracker.pos();
    },
    destroy() {
      destroyed = true;
      ready = false;
      wantPlay = false;
      if (timer) clearInterval(timer);
      timer = null;
      try { if (player) player.destroy(); } catch { /* already gone */ }
      player = null;
      el.replaceChildren();
    },
  };
  return api;
}
