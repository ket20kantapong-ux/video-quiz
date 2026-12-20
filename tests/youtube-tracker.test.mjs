import test from 'node:test';
import assert from 'node:assert/strict';
import { createTracker, YT_STATE } from '../js/source/youtube.js';
import { createFlow } from '../js/student.js';

const ID = 'lesson01abc';
const DUR = 120;
const { PLAYING, PAUSED, BUFFERING, ENDED, UNSTARTED } = YT_STATE;

// One 500 ms sample of what the IFrame API reports.
const s = (yt, time, { id = ID, duration = DUR } = {}) => ({ yt, time, id, duration });

function run(tracker, samples) {
  return samples.map((x) => tracker.step(x));
}

test('tracker: metadata not loaded yet counts as paused, never playing or ad', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  for (const d of [0, NaN, undefined, null, -1]) {
    const r = t.step({ yt: PLAYING, time: 0.4, id: ID, duration: d });
    assert.equal(r.state, 'paused');
    assert.equal(r.emit, null);
  }
  const r = t.step(s(PLAYING, 0.4, { id: '' }));
  assert.equal(r.state, 'paused');
  assert.equal(r.emit, null);
});

test('tracker: the lesson playing with an advancing clock is counted', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  const out = run(t, [s(PLAYING, 0.5), s(PLAYING, 1.0), s(PLAYING, 1.5)]);
  assert.deepEqual(out.map((r) => r.state), ['playing', 'playing', 'playing']);
  assert.deepEqual(out.map((r) => r.emit), [0.5, 1.0, 1.5]);
  assert.equal(t.pos(), 1.5);
});

test('tracker: playing but the clock did not move is not counted', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 10));
  const r = t.step(s(PLAYING, 10));
  assert.equal(r.state, 'playing');
  assert.equal(r.emit, null);
});

test('tracker: another video id = ad after 2 ticks, nothing counted on either tick', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 20));
  const a1 = t.step(s(PLAYING, 0.5, { id: 'adVideo123', duration: 15 }));
  assert.equal(a1.state, 'paused'); // one odd tick: hold, do not claim ad yet
  assert.equal(a1.emit, null);
  const a2 = t.step(s(PLAYING, 1.0, { id: 'adVideo123', duration: 15 }));
  assert.equal(a2.state, 'ad');
  assert.equal(a2.emit, null);
  assert.equal(t.pos(), 20); // pos stays at the last trusted lesson second
});

test('tracker: same id but a different duration (ad clock) = ad', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 20));
  const out = run(t, [s(PLAYING, 3, { duration: 15 }), s(PLAYING, 3.5, { duration: 15 }), s(PLAYING, 4, { duration: 15 })]);
  assert.deepEqual(out.map((r) => r.state), ['paused', 'ad', 'ad']);
  assert.ok(out.every((r) => r.emit === null));
});

test('tracker: a duration off by exactly 2 s is still the lesson (isAdState boundary)', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  const r = t.step(s(PLAYING, 1, { duration: DUR + 2 }));
  assert.equal(r.state, 'playing');
  assert.equal(r.emit, 1);
});

test('tracker: after an ad the state stays ad until the lesson clock really moves', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 20));
  run(t, [s(PLAYING, 1, { id: 'adX' }), s(PLAYING, 2, { id: 'adX' })]);
  // the ad ended: metadata is the lesson again, but the clock is frozen at 20
  const frozen = run(t, [s(PLAYING, 20), s(PLAYING, 20), s(PLAYING, 20), s(PLAYING, 20)]);
  assert.deepEqual(frozen.map((r) => r.state), ['ad', 'ad', 'ad', 'ad']);
  assert.ok(frozen.every((r) => r.emit === null));
  const moving = t.step(s(PLAYING, 20.5));
  assert.equal(moving.state, 'playing');
  assert.equal(moving.emit, 20.5);
});

test('tracker: ad with the player paused or buffering is still ad, never playing', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  const out = run(t, [s(BUFFERING, 0, { id: 'adX', duration: 30 }), s(PAUSED, 0, { id: 'adX', duration: 30 }), s(PLAYING, 5, { id: 'adX', duration: 30 })]);
  assert.deepEqual(out.map((r) => r.state), ['paused', 'ad', 'ad']);
  assert.ok(out.every((r) => r.emit === null));
});

test('tracker: buffering keeps the last lesson state; paused / unstarted = paused', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 5));
  assert.equal(t.step(s(BUFFERING, 5)).state, 'playing');
  assert.equal(t.step(s(PAUSED, 5)).state, 'paused');
  assert.equal(t.step(s(UNSTARTED, 5)).state, 'paused');
});

test('tracker: the lesson ending reports ended with its last second', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 119.5));
  const r = t.step(s(ENDED, 120));
  assert.equal(r.state, 'ended');
  assert.equal(r.emit, 120);
});

test('tracker: the player saying "ended" far from the lesson end is not an end', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 49.5));
  const r = t.step(s(ENDED, 50));
  assert.equal(r.state, 'paused');
  assert.equal(r.emit, null);
});

test('tracker: a post-roll ad after the lesson end is ad, not a second "ended"', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 119.5));
  const out = run(t, [s(ENDED, 0, { id: 'adX', duration: 20 }), s(ENDED, 0, { id: 'adX', duration: 20 })]);
  assert.deepEqual(out.map((r) => r.state), ['paused', 'ad']);
});

test('tracker: seek moves the trusted position; the next tick counts only from there', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 40));
  t.seeked(10);
  assert.equal(t.pos(), 10);
  assert.equal(t.step(s(PLAYING, 10)).emit, null);
  assert.equal(t.step(s(PLAYING, 10.5)).emit, 10.5);
});

// Seen in the spike (docs/spike-logs): ~100 ms after seekTo(20.5) the player still reported 53.2.
test('tracker: a stale clock right after our own seek is not counted', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 53));
  t.seeked(20.5);
  const stale = t.step(s(PLAYING, 53.235));
  assert.equal(stale.emit, null);
  assert.equal(t.pos(), 20.5);
  assert.equal(t.step(s(BUFFERING, 20.5)).emit, null);
  assert.equal(t.step(s(PLAYING, 20.75)).emit, 20.75);
  assert.equal(t.step(s(PLAYING, 21.25)).emit, 21.25);
});

test('tracker: if the player never lands near our seek target, counting resumes after the settle window', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 40));
  t.seeked(10);
  for (let k = 0; k < 4; k += 1) assert.equal(t.step(s(PLAYING, 40 + k * 0.5)).emit, null);
  // after the window the clock is trusted again, but only once it moves
  const r = t.step(s(PLAYING, 42.5));
  assert.equal(r.emit, null);
  assert.equal(t.step(s(PLAYING, 43)).emit, 43);
});

// Review Focus 2: an ad playing at the second a question is due.
test('ad at the second a question is due: no question, nothing advances, then the question after the ad', () => {
  // resumed at 27.5 s like student.js does (source.seek(flow.maxWatched()))
  const flow = createFlow({ questions: [{ id: 'q1', at_second: 30, type: 'tf', points: 1 }], duration: DUR, maxWatched: 27.5 });
  const t = createTracker({ videoId: ID, duration: DUR });
  t.seeked(27.5);
  const acts = [];
  const feed = (sample) => {
    const r = t.step(sample);
    acts.push(flow.onState(r.state));
    if (r.emit !== null) acts.push(flow.onTime(r.emit));
    return r;
  };
  for (let p = 28; p <= 29.5; p += 0.5) feed(s(PLAYING, p));
  // mid-roll ad starts; its own clock (and even a lesson-like 30.0+) must not reach the flow
  const during = [];
  for (let k = 0; k < 20; k += 1) during.push(feed(s(PLAYING, 30 + k * 0.5, { id: 'midRollAd', duration: 15 })));
  assert.ok(during.slice(1).every((r) => r.state === 'ad'));
  assert.ok(during.every((r) => r.emit === null));
  assert.equal(acts.filter((a) => a.type === 'question').length, 0);
  assert.equal(flow.maxWatched(), 29.5);
  assert.equal(t.pos(), 29.5);
  // the lesson comes back where it was and moves on: now the question appears, once
  feed(s(PLAYING, 29.5));
  feed(s(PLAYING, 30));
  assert.equal(acts.filter((a) => a.type === 'question').length, 1);
  assert.equal(flow.maxWatched(), 30);
});

// ---- discontinuity guard (Task 6 hardening)

test('tracker: a forward jump of more than 3 s is not counted until the clock behaves again', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  run(t, [s(PLAYING, 29.5), s(PLAYING, 30)]);
  const out = run(t, [s(PLAYING, 95), s(PLAYING, 95.5), s(PLAYING, 96), s(PLAYING, 96.5)]);
  assert.deepEqual(out.map((r) => r.emit), [null, null, 96, 96.5]);
  assert.ok(out.every((r) => r.state !== 'ad'));
});

test('tracker: a backward jump of more than 3 s (a lesson-lookalike restarting) is held back the same way', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  run(t, [s(PLAYING, 40), s(PLAYING, 40.5)]);
  const out = run(t, [s(PLAYING, 0.3), s(PLAYING, 0.8)]);
  assert.ok(out.every((r) => r.emit === null));
  assert.equal(t.pos(), 40.5);
});

test('tracker: while held back after a jump, nothing moves pos() even if the clock keeps jumping', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 10));
  const out = run(t, [s(PLAYING, 50), s(PLAYING, 50.5), s(PLAYING, 90), s(PLAYING, 90.5)]);
  assert.ok(out.every((r) => r.emit === null));
  assert.equal(t.pos(), 10);
});

test('tracker: a step of up to 3 s (a late tick) still counts', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 10));
  assert.equal(t.step(s(PLAYING, 13)).emit, 13);
  assert.equal(t.step(s(PLAYING, 13.5)).emit, 13.5);
});

test('tracker: our own seek is not a discontinuity (the settle window covers it)', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.step(s(PLAYING, 60));
  t.seeked(20);
  assert.equal(t.step(s(PLAYING, 20.1)).emit, 20.1);
  assert.equal(t.step(s(PLAYING, 20.6)).emit, 20.6);
});

test('tracker: seeked() again after the settle window expired re-arms it (pre-start seek applied on play)', () => {
  const t = createTracker({ videoId: ID, duration: DUR });
  t.seeked(30);
  // the player sits cued at 0 for a long time before the student presses play
  for (let k = 0; k < 8; k += 1) t.step(s(UNSTARTED, 0));
  t.seeked(30); // play() applies the pending seek and re-arms
  assert.equal(t.step(s(PLAYING, 0.2)).emit, null); // stale clock right after seekTo
  assert.equal(t.step(s(PLAYING, 30.2)).emit, 30.2);
});

// ---- createSource with a fake YT player (no network, no real DOM)

function fakeEnv() {
  const players = [];
  class Player {
    constructor(host, cfg) {
      this.cfg = cfg;
      this.calls = [];
      this.sample = { yt: UNSTARTED, time: 0, duration: DUR, id: ID };
      this.rate = 1;
      players.push(this);
    }
    getPlaybackRate() { return this.rate; }
    setPlaybackRate(r) { this.calls.push(['rate', r]); this.rate = r; }
    getVideoData() { return { video_id: this.sample.id }; }
    getPlayerState() { return this.sample.yt; }
    getCurrentTime() { return this.sample.time; }
    getDuration() { return this.sample.duration; }
    seekTo(t) { this.calls.push(['seekTo', t]); }
    playVideo() { this.calls.push(['play']); }
    pauseVideo() { this.calls.push(['pause']); }
    destroy() { this.calls.push(['destroy']); }
  }
  globalThis.window = { YT: { Player } };
  globalThis.document = { createElement: () => ({}) };
  return { players, el: { replaceChildren() {} } };
}

// Runs fn(src, player, log) with a ready fake player; always destroys the source and the globals.
async function withSource(fn, { ready = true } = {}) {
  const { createSource } = await import('../js/source/youtube.js');
  const env = fakeEnv();
  const log = [];
  const src = createSource(env.el, {
    videoId: ID,
    duration: DUR,
    onState: (x) => log.push(`state:${x}`),
    onTime: (x) => log.push(`time:${x}`),
    onError: (x) => log.push(`err:${x}`),
  });
  try {
    await new Promise((r) => setTimeout(r, 0));
    const p = env.players[0];
    if (ready) p.cfg.events.onReady();
    await fn(src, p, log);
  } finally {
    src.destroy();
    delete globalThis.window;
    delete globalThis.document;
  }
}

test('source: onTime is emitted before onState in a tick', () => withSource((src, p, log) => {
  p.sample = { yt: PLAYING, time: 5, duration: DUR, id: ID };
  p.cfg.events.onStateChange();
  assert.deepEqual(log, ['time:5', 'state:playing']);
}));

test('source: after destroy() nothing touches the player or calls back', () => withSource((src, p, log) => {
  src.destroy();
  const before = p.calls.length;
  src.play();
  src.pause();
  src.seek(10);
  p.cfg.events.onPlaybackRateChange({ data: 2 });
  p.cfg.events.onError({ data: 150 });
  p.cfg.events.onStateChange();
  p.cfg.events.onReady();
  assert.deepEqual(p.calls.slice(before), []);
  assert.deepEqual(log, []);
}));

test('source: a seek before playback starts is re-armed and applied on play()', () => withSource((src, p, log) => {
  src.seek(30); // player is UNSTARTED: kept for play()
  assert.equal(p.calls.some((c) => c[0] === 'seekTo'), false);
  for (let k = 0; k < 8; k += 1) p.cfg.events.onStateChange(); // the settle window runs out while cued
  log.length = 0;
  src.play();
  assert.deepEqual(p.calls.filter((c) => c[0] === 'seekTo'), [['seekTo', 30]]);
  p.sample = { yt: PLAYING, time: 0.3, duration: DUR, id: ID }; // stale clock right after seekTo
  p.cfg.events.onStateChange();
  assert.deepEqual(log.filter((x) => x.startsWith('time:')), []);
  p.sample = { yt: PLAYING, time: 30.4, duration: DUR, id: ID };
  p.cfg.events.onStateChange();
  assert.deepEqual(log.filter((x) => x.startsWith('time:')), ['time:30.4']);
}));

test('source: a player error reports onError, never a time', () => withSource((src, p, log) => {
  p.cfg.events.onError({ data: 150 });
  assert.deepEqual(log, ['err:150']);
}));
