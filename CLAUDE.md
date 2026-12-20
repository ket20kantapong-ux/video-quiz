# Video Quiz (กรอข้ามไม่ได้) — handoff notes

Thai web app (like Edpuzzle): the owner (one teacher, ครูเจ้าของ) adds YouTube lessons (บทเรียน) with timed
questions, opens a timed round (รอบ) with a 6-character code; students log in with round code + student id
(รหัสนักเรียน, 5 digits) + national id (เลขบัตรประชาชน, 13 digits), watch without skipping ahead and answer.
The database decides progress and score. Spec: `docs/2026-12-19-video-quiz-design.html`; plan:
`docs/superpowers/plans/2026-12-19-video-quiz.md`. Owner-facing deploy steps (Thai): `README.md`.

- Static HTML/CSS/JS, ES modules, **no build, no npm dependencies**. Hosting: GitHub Pages (relative URLs
  only, works from a sub-path such as `/video-quiz/`).
- Database: **the owner's own Supabase project**, created by the owner (README step A): paste
  `db/setup_all.sql` in the SQL Editor, insert the owner e-mail, copy Project URL + publishable key into
  `js/config.js` — the only place the project is named (empty in git until the owner fills it; the pages then
  say "ยังไม่ได้ตั้งค่าฐานข้อมูล"). The first development project (`lcupbfnsjqdpsjwpzbmb`) is being deleted by
  the user: never use it again. Never touch any other Supabase project from this repo.
- Git: work happened on branch `video-quiz-plan`; `main` holds only the first docs commit. README tells the
  user to push `video-quiz-plan:main`.
- UI text Thai; code / comments English. Mobile first: 375 / 768 / 1280 px, nothing wider than the screen,
  controls ≥ 44 px, tables scroll inside their own box (`.tbl-wrap` / `[data-scroll-x]`).

## Files

| Path | What |
| --- | --- |
| `index.html`, `js/student.js`, `css/student.css` | student page: entry → lesson (player, notes, question sheet) → done |
| `teacher.html`, `js/teacher.js`, `js/teacher/*.js`, `css/teacher.css` | owner page: sign-in, บทเรียน (lessons + question editor), รอบ (rounds), นักเรียน (roster import / unlock), ผล (results, override, Excel) |
| `css/theme.css` | tokens + shared components (lavender `#B9AFCB`, cards, black pills, Kanit 300 / Sarabun) |
| `js/api.js` | student API over supabase-js RPCs: error mapping, 8 s timeout (`e.timeout`), login retried only after a fast network failure |
| `js/api.demo.js`, `js/teacher.demo.js` | fake APIs for `?demo=1` |
| `js/teacher.api.js` | owner API (Auth + owner-RLS tables + owner RPCs); errors `forbidden / auth / used / late / bad / check / net`; roster import dry-runs the whole file then sends chunks of `IMPORT_CHUNK` = 100 |
| `js/lib/guard.js` | pure helpers: `normalizeCid`, `validSid`, `normalizeAnswer`, `clampSeek`, `isAdState`, `fmtTime`, `parseYoutubeId` |
| `js/lib/owner.js` | pure owner helpers: question shape, roster parsing (`parseCsv`, `rosterFromTable`, `classOf`), results sheets, messages, `roundLink` |
| `js/lib/selfcheck.js` | `?selfcheck=1`: page title becomes `W:<scrollWidth>/<innerWidth> O:<n>` (elements past the right edge) |
| `js/source/youtube.js` | VideoSource over the YouTube IFrame API (`youtube-nocookie.com`, controls 0, kb off, 1x) + `createTracker` (ad guard, discontinuity guard) |
| `js/source/fake.js` | VideoSource on a timer (demo + tests); `adAt`/`adMs` simulate an ad pause |
| `js/source/preview.js` | owner-side preview player (reads the real duration) + fake preview |
| `vendor/supabase-js-2.120.1.umd.min.js` | vendored, byte-exact (`.gitattributes`); SheetJS 0.20.3 loads lazily from cdn.sheetjs.com with SRI (Excel export only) |
| `db/migrations/*.sql` | schema + RPCs in apply order: 001, 001b, 002, 002b, 002c, 003, 004, 004b |
| `db/setup_all.sql` | all migrations in that order, one paste for a new project; rebuilt by `node tools/setup-all.mjs` (add a new migration to its `ORDER`; `tests/setup.test.mjs` fails when stale) |
| `db/checks/*.sql` | one-block checks ending in a deliberate rollback (see below) |
| `tests/*.test.mjs` | `node:test` unit tests |
| `tools/` | `serve.mjs` (static server 127.0.0.1:5190), `cdp.mjs` (headless Chrome helper), `shot.mjs`, `e2e.mjs`, `teacher-flow.mjs`, `setup-all.mjs` |
| `spike/` | ad-behaviour spike (`ads.html`, `run.mjs`); result `docs/spike-ads-result.md` |

## Database

Tables (all RLS on; owner policies only; anon has no table rights):
- `owner(email)` — the allowlist, one row (lower-case). Set / change it with SQL
  (`insert into public.owner(email) values ('<อีเมลเจ้าของ>');`); it is never in git.
- `students(student_id 5 digits pk, name, class_label, cid_hash bcrypt cost 8, fails, locked_until)`
- `lessons(id, title, youtube_id, duration)`, `questions(id, lesson_id, at_second, type mc|tf|short, text, options, accepted, points)`
  — answer key for every type is in `accepted` (mc = option index number, tf = boolean, short = string array).
- `rounds(id, lesson_id, code [A-Z0-9]{6} upper-case unique, opens_at, closes_at, closed)`
- `sessions(token, student_id unique, round_id, until)` — one live session per student.
- `progress(student_id, round_id, max_watched, watch_seconds, status, completed_at, last_heartbeat)`
- `answers(student_id, round_id, question_id, attempt 1|2, answer, correct, points, override)`
- `private.login_fails(key, n, since)` (`code:<CODE>` and `sid:<id>` counters), `private.replaced_tokens`.
- Foreign keys from used data are RESTRICT (001b): a lesson / round / question that students used cannot be
  deleted; the owner page shows a friendly message (`used`).
- Question time guard: `at_second <= lessons.duration` enforced by triggers (`23514 question_after_end`; 004b, was + 2).
  The editor is stricter: the stored duration is the floor of the clip length and a question sits at most at
  duration − 1 (`storedDuration`, `lastQuestionSecond` in `js/lib/owner.js`). A question the clock never reaches
  (YouTube's real end 0.x s before the stored one) opens when the video ends (`flow.atEnd()`).

### RPCs

Student (anon + authenticated; SECURITY DEFINER, `search_path ''`):
- `round_login(p_code text, p_sid text, p_cid text) → jsonb` — `{session, title, student, expires}` or a
  **returned** `{error: invalid|locked|closed}` (returned, not raised, so the fail counter is not rolled back).
  Grace login (004): after the round closed (or passed `closes_at`) and before `closes_at + 3 h`, the credentials
  are still checked; a student who already has a `progress` row in this round gets a new session (until
  `closes_at + 3 h`), anyone else gets `closed`; a wrong cid is `invalid` and counted like an open round.
  Not open yet / after the grace = `closed` without any check or counting.
- `lesson_load(p_session uuid) → jsonb` — lesson, questions without keys, own progress / answers.
- `heartbeat(p_session uuid, p_pos numeric, p_state text) → jsonb` — `{max_watched, status}`.
- `answer_question(p_session uuid, p_question uuid, p_answer text) → jsonb` — wire format: mc = option index
  as text, tf = `'true'|'false'`, short = free text.
- Raised errors (P0001 message): `bad`, `expired`, `replaced` (mapped in `js/api.js`, set `KNOWN`).

Owner (authenticated only; definer; first line checks `private.is_owner()`):
- `student_import(p_rows jsonb, p_dry boolean default false) → jsonb` — all-or-nothing; `{bad:[{row, reason}]}`
  or `{valid:n}` (dry) / `{imported:n}`; dry ≤ 2000 rows, real ≤ 300 rows per call (≈ 4.6 s for 300 measured
  20 Dec 2026, timeout 8 s — the client sends 100).
- `student_unlock(p_sid text) → void` — clears fails / lock / phantom counter, ends the session.
- `round_open(p_lesson uuid, p_minutes int 5..10080) → jsonb` — `{id, code, closes_at}`.
- `round_close(p_round uuid) → void`, `round_results(p_round uuid, p_class text default null) → jsonb`,
  `answer_override(p_round uuid, p_student text, p_question uuid, p_correct boolean) → void` (short only).
- Errors: not the owner = `42501 forbidden`; any other refusal = `P0001 bad`.

## Security model

- **Owner check:** `private.is_owner()` = the JWT user's e-mail is in `owner` AND `auth.users.email_confirmed_at`
  is set (a magic link confirms it). README order: sign-ups off first (in the new project), "Confirm email" on, the
  owner is added via Authentication → Users → Invite user and confirms by the e-mail link, then signs in on
  teacher.html; Users shows only the owner; only then share links (nobody can pre-register the owner's address).
- **National id:** normalised (spaces, ASCII `-`, zero-width characters, Thai digits), stored only as bcrypt
  cost 8 (`extensions.crypt`), never returned, logged or exported; unknown ids still run a dummy bcrypt.
- **Login protections:** same `invalid` for every wrong combination; 5 wrong per student → locked 15 min
  (also for made-up ids via `sid:` counters); failures count only with a valid round code inside its open
  time or the 3 h grace; 100 failures on one code → that code answers `invalid` for 15 min; `locked` and
  `closed` refusals are never counted on the code (004: a locked student tapping again cannot burn the class's
  code; the entry button also stays off 8 s after `locked`); malformed codes refused uncounted; every attempt for
  one sid is serialised with an advisory lock. Known limit: a classmate with the code can lock someone for
  15 min (owner: นักเรียน → ปลดล็อก).
- **Sessions:** one per student (a new login replaces the old; the old page says "เข้าใช้งานจากอุปกรณ์อื่น");
  valid until `closes_at + 3 h`; token in `sessionStorage` only. A student who left after the round ended can
  sign in again within that grace (see `round_login`); the page asks before "ออก" (leave). A new round of the same lesson carries over
  progress + answers from the latest earlier round.
- **Anti-skip, two layers:** (1) browser: no controls, `clampSeek` seeks back past `maxWatched + 1.5`, pause on
  hidden tab, questions block playback; (2) server: `heartbeat` every 10 s advances `max_watched` by at most
  `min(elapsed,120) × 1.25` s, plus 2 s only when ≥ 8 s passed since the last heartbeat, and only for
  `playing` / `ended`; the page follows the database: when a heartbeat sent as `playing` / `ended` finds the saved
  `max_watched` more than 15 s behind the page (heartbeats lost while playing) the page pulls back to it and
  pauses — a `paused` beat or a lesson reload never does (the server does not move for `paused`, so after a
  pause it trails the page by up to ~10 s; re-review N-1), after 3 failed heartbeats in a
  row it pauses with a message, and the progress card shows the saved number; answers need `max_watched + 2 >= at_second`.
- **Ads:** `createTracker` counts a sample only when it is the lesson id, the saved duration and a forward
  clock; anything else (incl. ads) is `ad` = no time, no question. A discontinuity guard drops jumps > ~3 s.
  **Never verified with a real ad** (see below).
- **Page:** no `innerHTML` with data (only the static SVG icon tables in `student.js` / `teacher/ui.js`);
  data goes through `textContent` / the `h()` helper.
- Global default revokes EXECUTE from PUBLIC (001b): every new function needs an explicit grant.
- Advisors (20 Dec 2026, first development project): security = anon definer = exactly the 4 student RPCs, authenticated definer =
  the 6 owner + 4 student RPCs, INFO "RLS no policy" on owner / sessions / private tables (by design);
  performance = INFO only (unused index `login_fails_since`, Auth connections absolute).

## How to run

- Unit tests: `node --test` (plain; Node 24 does not expand `tests/`). 122 pass on 20 Dec 2026.
- Static server: `node tools/serve.mjs` → http://127.0.0.1:5190 (serves the repo root, keep it on 127.0.0.1).
- DB checks: paste each `db/checks/00x_*.sql` into the SQL Editor of the owner's project (or Supabase
  `execute_sql` on that project, strip leading comments if the tool complains). Each is one `do` block that
  **always ends with an error** `ROLLED BACK — …` holding the PASS / FAIL report: nothing persists. Last run
  20 Dec 2026 on the first development project (after 004 / 004b): 001 = 85, 002 = 148, 003 = 104,
  004 = 19 PASS, 0 FAIL; not yet run on the owner's new project. Fixture ids used: 001 sid 99991 / code FXTEST; 002 9998x / 9999x
  / ZZTST*; 003 10001–10300, 66001–66005, 77777, 88001–88008 / ZZOWN0, ZZRES1 (003 checks first that they are
  free); 004 77701–77704, 77799 / ZZFRV1, ZZFRV2 (checked free). 003 and 001 contain deletes, so execute_sql
  may ask for a confirmation (it expires after 10 min; run again). Rename them if a real student ever has one of those ids.
- Screenshots + width check (Chrome via `CHROME_PATH` or the usual Windows paths):
  - `node tools/shot.mjs "http://127.0.0.1:5190/index.html?demo=1&selfcheck=1&speed=10&ad=14" shots/student --flow`
    (entry, entry errors, lesson, ad pause, question, wrong, right, reload resumes, done × 3 widths)
  - `node tools/shot.mjs "http://127.0.0.1:5190/teacher.html?demo=1&selfcheck=1" shots/teacher --teacher`
    (`&login=1` = sign-in screen). Full-page captures show `position:fixed` parts mid-page: a capture artefact.
- Owner flow (demo, 375 + 1280): `node tools/teacher-flow.mjs` — create lesson, refuse a late question, open a
  round, bad roster file (nothing imported, rows listed, no national id on screen), results + Excel export.
- End-to-end against the real DB (the project in `js/config.js`): insert made-up fixtures (one student e.g. `90001` with
  `extensions.crypt('1234567890123', extensions.gen_salt('bf', 8))`, a lesson `jNQXAC9IVRw` duration 19 with
  3 questions at 3 / 6 / 9 s — mc with 3 options and key **2** (the run clicks options 0 and 1 as the two wrong
  answers), tf key `true`, short key `["ช้าง"]` — and an open round e.g. `ZQ7K2M`), then
  `E2E_CID=1234567890123 node tools/e2e.mjs ZQ7K2M 90001 shots/e2e`, then delete in this order: answers →
  progress → sessions → private.replaced_tokens → rounds → questions → lessons → students →
  private.login_fails (`sid:90001`, `code:ZQ7K2M`). All tables back to 0, `owner` 1. 20 Dec 2026: 35 PASS.
  `?e2e=1` exposes the page api on `window` only on 127.0.0.1 / localhost.
- Demo modes: student `index.html?demo=1` (round `DEMO01`, sid `12345`, cid `1234567890123`; `&speed=10`,
  `&ad=<sec>` simulates a 4 s ad); owner `teacher.html?demo=1` (`&login=1` starts signed out).

## Decisions (from the build ledger)

- Answer keys only in `questions.accepted`; `lesson_load` never sends them; a key is revealed only after the
  question is finished.
- 2 attempts: first right = full points, second right = half, else 0 + reveal. `ended` heartbeat counts like
  `playing` for the last tick. Complete = `max_watched >= duration - 3` and every question finished.
- Answers lost on the wire: the page re-checks the server (twice, 1.5 s apart) before allowing a resend.
- `round_close` pulls `closes_at` back to now; the 3 h grace runs from the real close.
- Override gives full question points even on attempt 2 and cannot "un-complete" a student (recorded, accepted).
- Roster import: whole file dry-run, then chunks of 100 (chunks are not atomic across each other; re-import
  is an idempotent upsert, so re-running the file is the fix). Separate ชั้น + ห้อง columns are joined to
  `ชั้น/ห้อง`; CSV delimiter is taken from the line with most separators among the first 10.
- Owner sign-in: e-mail magic link (Google button appears only if the provider is enabled in Supabase).
- Final review (20 Dec 2026): question time = at most the stored end in the database, end − 1 in the editor,
  stored duration floored; at the video's end the page reloads the lesson and opens what is left (a question
  added during the round, or one the clock never reached); a deleted open question closes the sheet with a
  note; the editor warns while a round of the lesson is open ("มีรอบที่เปิดอยู่ของบทเรียนนี้"). Grace login
  and the code-counter rule: see `round_login` and Login protections. The national id field takes 40
  characters; a roster cell like `1.2E+12` (Excel scientific notation) gets a hint to format the column as text.

## Not tested

- Real phones (iOS Safari / Android Chrome), real students, a real classroom network.
- **A real YouTube ad** on any video (headless Chrome never got one; `spike/ads.html` steps for the owner in
  `docs/spike-ads-result.md`). Known gap: an ad reporting the lesson's own id + duration with a moving clock
  would be counted; questions + the server clamp limit the damage.
- Real owner login end to end (magic link, owner check, writes, round_open, import, override from the page).
- The final-review client paths in a real browser against the real database: grace login after a real round
  close, the pull-back after a long network drop, the reload at the end after the owner edits questions
  (covered by unit tests + DB checks only; the e2e run covers the normal path).
- Real YouTube `getDuration` in the owner preview, a real YouTube `onError` in the browser.
- Load beyond ~20 concurrent students.

## Deferred minors

- Question sheet / owner `confirmBox`: no focus trap.
- Unicode dashes (U+2010–2015, U+2212) in a national id are not stripped (browser or DB): such input gives `invalid`.
- `round_results` `score_percent` has no `least(100, …)` cap; question-time trigger not race-safe (owner only).
- `closed` reveals that a closed round code exists; unknown codes skip bcrypt (timing difference, low value).
- Rare 40P01 deadlock between the login purge and a concurrent login on the same expired phantom row.
- `supabase_admin` default ACLs are still permissive (only matters for objects created as supabase_admin).
- No committed DOM tests for owner screens beyond `tools/teacher-flow.mjs` (CDP).

## R2 next (ad-free video)

Everything video goes through the VideoSource contract
`createSource(el, { videoId, duration, onState, onTime, onError }) → { play, pause, seek, pos, destroy }`
(`js/source/youtube.js`, `js/source/fake.js`). An HTML5 / Cloudflare R2 source: a `<video>` element with a
signed URL, `onTime` from `timeupdate` (no ad guard needed: state is never `ad`), same seek-back clamp. Then:
`lessons` gets a source kind + object key (owner editor + preview read duration from `loadedmetadata`),
`lesson_load` returns the kind / a short-lived URL, and the heartbeat formula stays (the `ad` state simply
never occurs). Keep the server clamp: it is the real anti-skip.
