# Video Quiz (กรอข้ามไม่ได้) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Thai web app where the owner puts YouTube lessons with timed questions, opens a timed "round" code, and students (student id + national id + round code) watch without skipping and answer; the database decides progress and score.

**Architecture:** Static HTML/CSS/JS (no build) on GitHub Pages. Supabase (new free project) holds data; all student actions go through SECURITY DEFINER RPCs keyed by a session token; the owner works through RLS-protected tables + a few RPCs. Video playback sits behind a `VideoSource` interface (YouTube now, R2/HTML5 later). The student UI runs in `?demo=1` mode on a fake API and fake source so it can be seen without a backend.

**Tech Stack:** Vanilla JS ES modules, `node:test` (no dependencies), Supabase (Postgres + Auth + RPC, pgcrypto bcrypt), YouTube IFrame API, SheetJS 0.20.3 (lazy, for Excel export), headless Chrome for screenshots.

**Spec:** `c:\Big Projects\video-quiz\docs\2026-12-19-video-quiz-design.html`

## Global Constraints

- UI language Thai. Mobile first; check at 375, 768, 1280 px: `document.documentElement.scrollWidth` = screen width; main buttons ≥ 44 px; tables scroll inside their own box.
- Student id = exactly 5 digits. National id = 13 digits, accepted with spaces / dashes / Thai digits, stored only as bcrypt hash, never returned, logged or exported.
- Login: wrong 5 times per student → locked 15 minutes. Same error message for every failure. One active session per student (new login replaces the old).
- Round: owner picks the minutes the round stays open; after closing nobody can log in; a session lasts until `closes_at + 3 hours`.
- Player: `youtube-nocookie.com`, `controls=0`, `disablekb=1`, `rel=0`, speed fixed 1x, pause when the tab is hidden. Seek-back guard: if `pos > maxWatched + 1.5` seek to `maxWatched`.
- Heartbeat every 10 s with `state` in `playing|paused|ad|ended`. Server advances `max_watched` by at most `min(elapsed, 120) × 1.25 + 2` seconds, only for `playing`; `ad` / `paused` never advance it.
- Questions: types `mc` (2–4 options), `tf`, `short` (accepted answers list). 2 attempts: first correct = full points, second correct = half, otherwise 0 then reveal answer. Answer keys never reach the browser before the student is done with that question.
- Complete = `max_watched >= duration - 3` and every question has a correct answer or 2 attempts. Score = sum points ÷ sum max points (percent). Rewatching never changes score.
- Short answers normalised: trim, lower-case, collapse spaces, Thai digits → Arabic, zero-width removed. Owner can mark a short answer correct afterwards.
- Roster import is all-or-nothing: any bad row → nothing imported and bad rows listed.
- Only the owner (one allowlisted e-mail) reads anything; anon may call only the four student RPCs. No secrets in git; the site holds only the publishable key; no roster files in git.
- Visual direction (from the user's reference image): lavender background `#B9AFCB`, cards `#D3CBE0` / pink `#D9AAB4` / mint `#BFE3DE` / white, ink `#1C1830`, secondary text `#4A4460` (≥ 4.5:1 on the cards), black pill buttons and bottom pill nav `#111`, card radius 28 px, round translucent icon buttons, large light headings (Kanit 300, Sarabun body).

## Review Focus

1. National id typed as `1-2345-67890-12-3`, with spaces, or in Thai digits → must log in, not fail. (Task 1 tests, Task 5 check)
2. An ad playing at the second a question is due → no question pops up, nothing advances, no false "complete". (Task 3 spike, Task 5 check)
3. Student signs in on a second device → the first device gets a clear "เข้าใช้งานจากอุปกรณ์อื่น" message, not a silent failure. (Task 5, Task 6)
4. Round closes (or `closes_at + 3 h` passes) while the student is watching → progress is kept, session rejected with a clear message after the grace period. (Task 5)
5. Roster file with one bad row (4-digit id, short national id, duplicate id) → nothing imported, bad rows shown with row numbers. (Task 6)

---

## File structure

```
video-quiz/
  index.html              student page (entry → lesson → done)
  teacher.html            owner page
  css/theme.css           tokens + components (cards, pills, nav)
  css/student.css, css/teacher.css
  js/config.js            SUPABASE_URL, SUPABASE_KEY (publishable)
  js/lib/guard.js         pure helpers (tested)
  js/api.js               real API (supabase-js rpc wrappers)
  js/api.demo.js          fake API for ?demo=1
  js/source/youtube.js    VideoSource over IFrame API
  js/source/fake.js       VideoSource over a timer (demo + tests)
  js/student.js           student flow
  js/teacher.js           owner flow
  spike/ads.html          ad-behaviour spike
  tools/serve.mjs         static server on 127.0.0.1:5190
  tools/shot.mjs          screenshots + width self-check at 375/768/1280
  db/migrations/*.sql     schema + RPCs
  db/checks/*.sql         one-block DO checks ending in a deliberate rollback
  tests/*.test.mjs
  CLAUDE.md               handoff notes (decisions, how to run, what is not tested)
```

---

### Task 1: Scaffold + pure helpers

**Files:**
- Create: `js/lib/guard.js`, `tests/guard.test.mjs`, `tools/serve.mjs`, `.gitignore`
- Run: `git init`

**Interfaces:**
- Produces (`js/lib/guard.js`, ES module exports):
  - `normalizeCid(input: string): string | null` — 13 digits or null
  - `validSid(input: string): boolean`
  - `normalizeAnswer(input: string): string`
  - `clampSeek(pos: number, maxWatched: number, tolerance?: number): number | null` — null = fine, number = seek here (tolerance default 1.5)
  - `isAdState(i: { expectedId: string, expectedDuration: number, playerId: string, playerDuration: number }): boolean`
  - `fmtTime(sec: number): string` — `m:ss`

- [ ] **Step 1: Write failing tests** in `tests/guard.test.mjs` (`node:test`):
  - `normalizeCid('1-2345-67890-12-3') === '1234567890123'`; `normalizeCid(' 1234567890123 ')` same; Thai digits `'๑๒๓๔๕๖๗๘๙๐๑๒๓'` → `'1234567890123'`; `normalizeCid('123') === null`; 14 digits → null; letters → null
  - `validSid('00123') === true`; `'123'`, `'123456'`, `'abcde'`, `''` → false
  - `normalizeAnswer('  ABC  ') === 'abc'`; `'a   b' → 'a b'`; `'๑๒' → '12'`; `'a\u200Bb' → 'ab'`
  - `clampSeek(30, 20) === 20`; `clampSeek(21, 20) === null`; `clampSeek(5, 20) === null`; `clampSeek(21.6, 20) === 20`
  - `isAdState` true when `playerId !== expectedId`, true when `|playerDuration - expectedDuration| > 2`, false when both match
  - `fmtTime(75) === '1:15'`, `fmtTime(5) === '0:05'`, `fmtTime(3725) === '62:05'`
- [ ] **Step 2: Run** `node --test tests/` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the six functions in `js/lib/guard.js` (pure, no DOM). `tools/serve.mjs` = tiny static server (node `http`, path-safe, correct MIME for html/css/js/webp/png/svg, port 5190, host 127.0.0.1).
- [ ] **Step 4: Run** `node --test tests/` — Expected: all PASS.
- [ ] **Step 5: Commit** `git add -A && git commit -m "scaffold, guard helpers, static server"`

### Task 2: Theme + student page in demo mode (the first thing the user sees)

**Files:**
- Create: `index.html`, `css/theme.css`, `css/student.css`, `js/student.js`, `js/api.demo.js`, `js/source/fake.js`, `tools/shot.mjs`
- Test: `tests/student-flow.test.mjs`

**Interfaces:**
- Consumes: `guard.js` (`normalizeCid`, `validSid`, `fmtTime`).
- Produces:
  - API contract (every method returns a Promise; failures `throw` an `Error` whose `.code` is `'invalid' | 'locked' | 'closed' | 'replaced' | 'expired' | 'bad'`):
    - `api.login({ code, sid, cid }) -> { session: string, title: string, student: string, expires: string }`
    - `api.load(session) -> { lesson: { title, youtube_id, duration }, questions: [{ id, at_second, type, text, options, points }], progress: { max_watched, status }, answered: [{ question_id, correct, attempt, points, reveal }] }`
    - `api.heartbeat(session, pos, state) -> { max_watched, status }`
    - `api.answer(session, questionId, answer) -> { correct, attempt, points, finished, reveal, explanation }`
  - `VideoSource` contract (`js/source/*.js`): `createSource(el: HTMLElement, opts: { videoId, duration, onState(state), onTime(pos) }) -> { play(), pause(), seek(sec), pos(): number, destroy() }` where `state` is `'playing'|'paused'|'ad'|'ended'`; `fake.js` advances `pos` with a timer (speed-up query `?speed=` for tests).
  - `js/student.js` exports `mount(root, { api, createSource })`.

- [ ] **Step 1: Write failing test** `tests/student-flow.test.mjs` using the demo API + fake source with a minimal DOM stub (or `linkedom` is NOT allowed: no dependencies — test the state machine only): export from `student.js` a pure `createFlow({ api, session, questions, duration }) -> { onTime(pos), onState(state), answered(id, result), nextQuestion(), canResume() }`. Assert: at `onTime(q.at_second)` the flow reports `pause + show question` once; while state `ad` it never reports a question; after both attempts used it allows continue; `onTime(pos)` past `maxWatched + 1.5` returns a seek-back.
- [ ] **Step 2: Run** `node --test tests/` — Expected: FAIL.
- [ ] **Step 3: Implement** `createFlow` in `js/student.js` and the three screens (entry, lesson, done) following the Visual direction:
  - Entry: greeting, big heading, glass card with 3 numeric fields (`inputmode="numeric"`; round code uppercase), black pill "เข้าสู่บทเรียน", Thai error messages per `.code`.
  - Lesson: title, rounded 16:9 video, custom pill play/pause, progress bar showing the watched part only, question list rows (play-circle, text, time via `fmtTime`; unreached ones muted), white progress card ("ความคืบหน้า n%"); question as full-screen sheet on phones.
  - Done: large percent score card, per-question ✓ / ✗.
  - `api.demo.js`: one lesson (3 questions, duration 120 s), round `DEMO01`, sid `12345`, cid `1234567890123`; behaves per the contract including 2 attempts.
  - `index.html?demo=1` loads demo API + `fake.js`; `?selfcheck=1` sets `document.title = 'W:' + scrollWidth + '/' + innerWidth`.
- [ ] **Step 4: Run** `node --test tests/` — Expected: PASS.
- [ ] **Step 5: Look at it.** `tools/shot.mjs <url> <out-prefix>`: launches headless Chrome (`C:/Program Files/Google/Chrome/Application/chrome.exe`) for widths 375×812, 768×1024, 1280×800, saves PNGs, prints the self-check title. Run `node tools/serve.mjs &` then `node tools/shot.mjs "http://127.0.0.1:5190/index.html?demo=1&selfcheck=1" shots/student`. Expected: titles `W:375/375`, `W:768/768`, `W:1280/1280`; Read the PNGs and fix anything cut off or overlapping.
- [ ] **Step 6: Commit** `git add -A && git commit -m "student page in demo mode with lavender theme"`

**→ Show the user the screenshots here before continuing.**

### Task 3: YouTube VideoSource + ad spike

**Files:**
- Create: `js/source/youtube.js`, `spike/ads.html`, `docs/spike-ads-result.md`

**Interfaces:**
- Consumes: `VideoSource` contract (Task 2), `isAdState`, `clampSeek`.
- Produces: `js/source/youtube.js` exports `createSource` with the same contract; `state` is `'ad'` whenever `isAdState` is true for 2 consecutive 500 ms ticks, or when the state is `playing` but `pos` has not moved for 3 ticks right after an ad ended.

- [ ] **Step 1: Write `spike/ads.html`**: loads the IFrame API with the options in Global Constraints, a video id list from the query (`?ids=a,b,c`), logs every `onStateChange`, `getCurrentTime()`, `getDuration()`, `getVideoData().video_id` each 500 ms to the page and to `console`; buttons to seek ahead by 30 s.
- [ ] **Step 2: Run it** in headless Chrome against 3 real videos (one with pre-roll ads if one can be found; ask the user for a monetised link they know shows ads). Save raw logs.
- [ ] **Step 3: Write `docs/spike-ads-result.md`**: what the API reported during an ad (duration / id / position), whether `isAdState` caught it, whether seek-back worked, any case where a position advanced during an ad.
- [ ] **Step 4: Decision gate.** Pass bar: during an ad the source never reports `playing` with an advancing position, and no sample shows a false advance. **Pass →** implement `youtube.js` per the Interfaces block and continue. **Fail →** STOP and tell the user (they decide whether to move to R2/HTML5 first); `fake.js` and the UI stay valid because of the interface.
- [ ] **Step 5: Wire** `youtube.js` into `index.html` when `?demo` is absent; keep `fake.js` for demo.
- [ ] **Step 6: Commit** `git add -A && git commit -m "youtube source and ad spike result"`

### Task 4: Supabase project + schema + RLS

**Files:**
- Create: `db/migrations/001_schema.sql`, `db/checks/001_rls.sql`, `js/config.js`

**Interfaces:**
- Produces tables (all `public`, RLS on, `anon` has no table rights): `owner(email text pk)`, `students(student_id text pk check ~ '^[0-9]{5}$', name text, class_label text, cid_hash text, fails int default 0, locked_until timestamptz)`, `lessons(id uuid pk, title, youtube_id, duration int)`, `questions(id uuid pk, lesson_id, at_second int, type, text, options jsonb, accepted jsonb, points int, explanation text)`, `rounds(id uuid pk, lesson_id, code text unique, opens_at, closes_at, closed bool)`, `sessions(token uuid pk, student_id unique, round_id, until timestamptz)`, `progress(student_id, round_id, max_watched numeric, watch_seconds numeric, status text, completed_at, last_heartbeat timestamptz, pk(student_id, round_id))`, `answers(student_id, round_id, question_id, attempt int, answer text, correct bool, points numeric, override bool default false, pk(student_id, round_id, question_id, attempt))`.
- `private.is_owner() returns boolean` = JWT e-mail in `owner`. Policies: owner may select / insert / update / delete on `lessons`, `questions`, `rounds`; select on `students` (never `cid_hash` — a column grant excludes it), `progress`, `answers`. Nobody but definer functions writes `students`, `sessions`, `progress`, `answers`.

- [ ] **Step 1: Create the Supabase project** `video-quiz` (free plan, region ap-southeast-1) with the Supabase tools; if the tool needs a cost confirmation or is declined, ask the user to create it in the dashboard and send the project URL + publishable key. Put them in `js/config.js` (publishable key only).
- [ ] **Step 2: Write `001_schema.sql`** as above; enable `pgcrypto` in schema `extensions`; seed `owner` with the user's e-mail **from the user at this step** (do not guess).
- [ ] **Step 3: Write `db/checks/001_rls.sql`** — one `do $$ … $$` block collecting `PASS`/`FAIL` lines and ending `raise exception 'ROLLED BACK — %', r`: every public table has RLS on; `anon` and `authenticated` have no table privilege on `students.cid_hash`; a non-owner `authenticated` session reads 0 rows from every table; `private.is_owner` is not executable by anon.
- [ ] **Step 4: Apply** the migration (apply_migration, or hand the file to the user for the SQL Editor if declined) and run the check. Expected: `0 FAIL`.
- [ ] **Step 5: Commit** `git add -A && git commit -m "schema, RLS, config"`

### Task 5: Student RPCs

**Files:**
- Create: `db/migrations/002_student_rpcs.sql`, `db/checks/002_student_rpcs.sql`

**Interfaces:** all `security definer`, `set search_path = ''`, `grant execute … to anon, authenticated`, matching the API contract of Task 2:
- `public.round_login(p_code text, p_sid text, p_cid text) returns jsonb` → `{session, title, student, expires}`; on any failure raises with message `invalid` (same text for unknown round / unknown student / wrong id / closed); `locked` when locked; `closed` when the round is closed or past close.
- `public.lesson_load(p_session uuid) returns jsonb` → per Task 2 `load` shape; question rows never include `accepted`, correct option or `explanation`; `answered[].reveal` only for finished questions.
- `public.heartbeat(p_session uuid, p_pos numeric, p_state text) returns jsonb` → `{max_watched, status}`; raises `replaced` / `expired`.
- `public.answer_question(p_session uuid, p_question uuid, p_answer text) returns jsonb` → `{correct, attempt, points, finished, reveal, explanation}`; refuses a question whose `at_second > max_watched + 2` and a 3rd attempt.
- Internal helper `private.session_ctx(p_session uuid)` returns student + round or raises.

- [ ] **Step 1: Write `002_student_rpcs.sql`** per the rules in Global Constraints (bcrypt compare with `extensions.crypt`, fails counter + 15 min lock, new login replaces the session row, heartbeat clamp, completion rule, scoring).
- [ ] **Step 2: Write `002_student_rpcs.sql` check** (one DO block, rollback) with test rows: login ok with dashes / spaces stripped by the function too; wrong cid ×5 → `locked`; unknown student same error text as wrong cid; second login → first session `replaced`; heartbeat `playing` after 10 s advances ≤ 14.5 s; heartbeat `ad` and `paused` advance 0; a jump of +300 s is clamped; answer before reaching its second refused; first-correct = full, second-correct = half, 2 wrong = 0 + reveal; 3rd attempt refused; `lesson_load` JSON contains no `accepted` / `explanation` for an unanswered question; complete after max_watched ≥ duration−3 and all done; session after `closes_at + 3h` → `expired`; `anon` can execute only these four functions (and nothing else in `public`).
- [ ] **Step 3: Apply and run.** Expected: `0 FAIL`; also run `get_advisors` (security): only the accepted "definer function callable by anon" warnings for these four.
- [ ] **Step 4: Commit** `git add -A && git commit -m "student RPCs + checks"`

### Task 6: Owner RPCs + real API

**Files:**
- Create: `db/migrations/003_owner_rpcs.sql`, `db/checks/003_owner_rpcs.sql`, `js/api.js`

**Interfaces:** (`private.is_owner()` required, otherwise `42501`)
- `public.student_import(p_rows jsonb) returns jsonb` — rows `{sid, name, class, cid}`; all-or-nothing; returns `{imported}` or `{bad: [{row, reason}]}`; hashes `cid` with bcrypt (`extensions.gen_salt('bf', 8)`); upserts by `sid`; resets `fails`.
- `public.round_open(p_lesson uuid, p_minutes int) returns jsonb` — `{id, code}`; code 6 chars from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`, unique; minutes 5 … 10080.
- `public.round_close(p_round uuid) returns void`
- `public.round_results(p_round uuid) returns jsonb` — `{students: [{sid, name, class, percent_watched, score_percent, status, completed_at}], questions: [{id, text, wrong_percent}]}`
- `public.answer_override(p_round uuid, p_student text, p_question uuid, p_correct boolean) returns void` — recomputes that student's score.
- `js/api.js` exports `createApi(supabase)` implementing the Task 2 contract with `supabase.rpc`, mapping error messages to `.code`.

- [ ] **Step 1: Write the check first** (`003_owner_rpcs.sql`, DO block + rollback): non-owner calls all five → refused; import with one bad row (4-digit sid) → nothing imported + bad list; good import → 0 plaintext (`cid_hash` ≠ cid, starts `$2`); `round_open` code format and uniqueness; results shape; override changes the score.
- [ ] **Step 2: Run it** — Expected: FAIL (functions missing).
- [ ] **Step 3: Implement** the migration; apply; run the check — Expected: `0 FAIL`.
- [ ] **Step 4: Implement `js/api.js`**; switch `index.html` to use it when `?demo` is absent; one end-to-end run in headless Chrome with a made-up student (fake id / name, deleted after).
- [ ] **Step 5: Commit** `git add -A && git commit -m "owner RPCs, real API"`

### Task 7: Owner page

**Files:**
- Create: `teacher.html`, `css/teacher.css`, `js/teacher.js`

**Interfaces:**
- Consumes: Supabase Auth (Google provider; if the user has not enabled Google OAuth yet, use e-mail magic link for the same allowlisted address and tell the user), `student_import`, `round_open`, `round_close`, `round_results`, `answer_override`, direct owner-RLS CRUD on `lessons` / `questions`.

- [ ] **Step 1: Screens** in the same visual language (bottom pill nav on phones, two columns ≥ 900 px): **บทเรียน** (list cards, create from YouTube link: parse id with `parseYoutubeId(url): string | null` in `guard.js` + test for `watch?v=`, `youtu.be/`, `shorts/`, `embed/`; duration read from the IFrame API; editor with preview, "เพิ่มคำถามตรงนี้" at the current time, option / answer fields, points, explanation) · **รอบ** (choose lesson + minutes → code + link, copy button, close early, list of rounds) · **ผล** (per round table inside `.tbl-wrap`, per-question wrong %, override button for short answers, Excel export via lazily loaded SheetJS 0.20.3) · **นักเรียน** (import CSV/xlsx → shows bad rows list; no `cid` ever displayed).
- [ ] **Step 2: Test** `parseYoutubeId` in `tests/guard.test.mjs` first (4 URL forms + garbage → null), then implement.
- [ ] **Step 3: Check** at 375 / 768 / 1280 with `tools/shot.mjs` (`teacher.html?selfcheck=1`, owner session stubbed with `?demo=1` data); Read the screenshots.
- [ ] **Step 4: Commit** `git add -A && git commit -m "owner page"`

### Task 8: Deploy, full check, handoff

**Files:**
- Create: `CLAUDE.md`, `README.md`

- [ ] **Step 1: Responsive + flow pass** on both pages at 375 / 768 / 1280 (screenshots + self-check titles); a student run through: entry error states, a question at its second, an ad pause (spike video), reload resumes, completion screen.
- [ ] **Step 2: Security pass:** re-run all `db/checks/*.sql` (0 FAIL), `get_advisors` security + performance (only accepted kinds), grep the repo for keys / national ids / roster files (none), `esc`-escape every database value put into HTML (`textContent` or an `esc()` helper).
- [ ] **Step 3: Publish** to GitHub Pages (the user creates the repo and enables Pages: give them the three commands); add the Pages URL to Supabase Auth redirect URLs.
- [ ] **Step 4: Write `CLAUDE.md`**: decisions, RPC list, how to run tests / checks / screenshots, what was not tested (real phones, real students, real ads on every video, load beyond 20), the "R2 next" path.
- [ ] **Step 5: Commit and report** what ran and what did not.
