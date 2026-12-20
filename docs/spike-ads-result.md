**สรุปสำหรับเจ้าของงาน:** ทดลองเปิดวิดีโอ YouTube จริง 14 คลิปด้วยเครื่องทดสอบอัตโนมัติ แต่ **ไม่มีโฆษณาขึ้นเลยสักครั้ง** จึงยังพิสูจน์ไม่ได้ว่าระบบจับโฆษณาได้จริง (ผล: ยังไม่ยืนยัน)
ระบบจึงใช้กฎแบบระวังที่สุด: นับเวลาดูเฉพาะตอนที่ "เป็นคลิปบทเรียนจริง ความยาวตรงกับที่บันทึกไว้ และเวลาเดินหน้า" อย่างอื่นทั้งหมด (รวมโฆษณา) ไม่นับและไม่เด้งคำถาม
สิ่งที่ต้องทำต่อ: เปิดหน้า `spike/ads.html` ด้วย Chrome ปกติ (หรือมือถือจริงหลังขึ้นเว็บ) กับคลิปที่รู้ว่ามีโฆษณา 1 ครั้ง เพื่อดูว่าระหว่างโฆษณาระบบรายงานว่าอะไร (ใช้เวลา 5 นาที)

---

# Spike: can our code tell when a YouTube embed plays an ad?

Result: **UNVERIFIED — no ad observed.** 0 ad samples in 14 videos, 7 headless Chrome runs
(1,082 player samples at 500 ms + 35 `onTime` calls from the real source). In every sample
`getVideoData().video_id` was the requested id; the tracker never said `ad`. The pass bar (≥ 1 observed ad sample) is not met, so this is
neither a PASS nor a FAIL. The conservative guard below is in `js/source/youtube.js` and is what
the student page uses; it does not depend on how YouTube reports an ad, only on what a lesson
sample must look like before it counts.

## What was run

- `spike/ads.html?ids=a,b,c&durs=…&secs=…[&host=www][&mode=source]` loads the IFrame API with the
  Global Constraints options (`youtube-nocookie.com`, `controls=0`, `disablekb=1`, `rel=0`,
  `playsinline=1`, `iv_load_policy=3`) and logs every `onStateChange` and, every 500 ms,
  `getPlayerState()`, `getCurrentTime()`, `getDuration()`, `getVideoData().video_id`,
  `getPlaybackRate()`, `getVideoLoadedFraction()` and what our tracker (`createTracker`) says.
  `mode=source` drives the real `createSource` instead and logs its `onState` / `onTime` calls.
- `spike/run.mjs` runs it in headless Chrome 159 (`--autoplay-policy=no-user-gesture-required`,
  temporary profile, deleted afterwards), attaches to the player frames over CDP to count
  ad-related network requests (host + path only), takes a screenshot every 5 s, and 20 s into
  each video seeks +30 s, then back 3 s later.
- Videos: public, embeddable, well-known (no owner videos yet): `dQw4w9WgXcQ`, `jNQXAC9IVRw`,
  `kJQP7kiw5Fk`, `JGwWNGJdvx8`, Blender films (`aqz-KE-bpKQ`, `eRsGyueVLvQ`, `R6MlUcmOul8`),
  `YE7VzlLtp-4`, `WhWc3b3KhnY`, `TcMBFSGVi1c` (film trailer), `1La4QzGeaaQ`, and monetised
  channels: `iG9CE55wbtY` (TED), `h6fcK_fRYaI` (Kurzgesagt), `0e3GPea1Tyg` (MrBeast, 25 min).
- Compacted raw logs: `docs/spike-logs/r*.txt` (one line per sample; header = query, network
  counts, titles). In those headers the "ad-like" list also counts our own page `ads.html` (the
  pattern matched its name; fixed in `run.mjs` afterwards) — ignore that entry.

## What the API reported

| Run | Host | Videos | Result |
| --- | --- | --- | --- |
| r1, r4 | nocookie, www | `dQw4w9WgXcQ` | error **150** right after `onReady` ("ไม่สามารถเล่นวิดีโอนี้"), state stays `unstarted`, `getDuration()` = 0 the whole time. Tracker: `paused` 100 % (metadata-not-loaded rule), never `playing`, nothing emitted. |
| r5 | nocookie | `jNQXAC9IVRw`, `kJQP7kiw5Fk`, `JGwWNGJdvx8` | first plays (19 s, `getDuration()` 19); the two music videos give error 150. |
| r6 | nocookie | 7 videos, 10 s each | all play; `video_id` always the requested id; duration stable from the first `playing` sample. No ad requests at all on nocookie (only `/ptracking`). |
| r7 | www | TED, Kurzgesagt, MrBeast, trailer, 45 s each | all play; www loads ad scripts (`googleads.g.doubleclick.net/pagead/id`, `static.doubleclick.net/instream/ad_status.js`, `…/pagead/1p-user-list/…`, `…/measurement/follow_on/…`) but **no ad played**: id never changed, duration never changed (a `0` before the first sample with metadata), screenshots show the video itself from the first second. |
| r8 | www | MrBeast, TED, 100 s each | no ad again (same ad-script requests as r7). Both videos stopped at **59.9 s**: `buffering` → `onError` **5** → `unstarted`; tracker `paused`, nothing counted after it. So no headless run got past one minute of playback (mid-rolls could not be reached). |
| r9 | nocookie, `mode=source` | `YE7VzlLtp-4`, saved duration 596.5, resume at 30 s | real `createSource`: the seek before the player was ready waited and was applied on `play()`; first `onTime` 30, then 35 monotonic steps of ≈ 0.5 s to 46.5; `onState` playing → paused. |

Why no ad: very likely headless Chrome is not served ad breaks (and `youtube-nocookie.com`
requested no ad resources at all). Some popular music videos refuse to play in this setup
(error 150). We did not try to get round either (e.g. by disguising the browser): that would
test YouTube's bot checks, not our product.

## Questions from the plan

- **What did the API report during an ad?** Not observed. Unknown for this player: whether
  `getVideoData().video_id` changes to the ad's id, whether `getDuration()` gives the ad's length,
  whether `getCurrentTime()` runs on the ad's clock or stays frozen at the lesson position.
- **Did `isAdState` catch it?** Not testable without an ad. Unit tests feed it the shapes we
  thought of (other id, ad duration with the lesson id, ad clock, post-roll after the end, a clock
  that jumps); all are held back. A real ad may still look like none of these.
- **Did seek-back work?** Yes, 6 of 6 probes (4 in r7, 2 in r8): `seekTo(t + 30)` then
  `seekTo(t)` with `controls=0` both landed at the target and were `playing` again within
  0.03–0.55 s. One sample ~100 ms
  after `seekTo(20.5)` still read the old clock 53.2 → the tracker now ignores samples far from
  our own seek target for up to 2 s (tests `stale clock …`).
- **Any position advancing during an ad?** No ad was seen, so no evidence either way.
- Also seen: in headless Chrome playback stops at ~60 s with `onError` 5 (r8). On a real
  student's phone this should not happen, but `createSource` reports it as `paused` + `onError`,
  so a stop never counts as watching. Since Task 6 the student page shows a message for `onError`
  ("วิดีโอเล่นไม่ได้ (รหัส …) … ถ้ายังไม่ได้ให้แจ้งครู") with a "ลองเล่นอีกครั้ง" button that rebuilds the player.
- Also seen: before `onReady`/metadata, `getDuration()` is `0` while `video_id` is already set →
  treated as `paused`, never `ad` and never `playing` (avoids a false "ad" on every start).

## The guard that ships (conservative, because the spike is unverified)

`createTracker` in `js/source/youtube.js`, one sample per 500 ms; `onTime` is called only with a
counted lesson second, `pos()` returns the last counted second, the heartbeat sends `onState`:

1. Metadata not loaded (`duration` not a finite number > 0, or no id) → `paused`, nothing counted.
   (`isAdState` treats NaN as "not an ad", so this check comes first.)
2. `isAdState` (other id, or duration off by more than 2 s) → first sample `paused`, second in a
   row `ad`. Nothing counted on either.
3. After an ad, `ad` stays until the lesson clock really moves forward (covers "playing but not
   moved for 3 ticks right after the ad").
4. Counted only when: YT state `playing`, id matches, duration matches, and the time moved
   forward since the previous lesson sample. `ended` only from a lesson sample within 3 s of the
   saved end (an early stop is `paused`).
5. After our own `seek`, samples more than 1 s before / 2 s after the target are ignored for up
   to 4 samples.
6. Speed is forced back to 1× on every sample and on `onPlaybackRateChange`.
7. (Task 6) Outside our own seek, a clock step of more than 3 s either way (e.g. an ad clock that
   restarts at 0, or a jump to another point) is untrusted: nothing is counted until the clock has
   moved forward normally (≤ 3 s) twice in a row.

Review Focus 2 (ad at the second a question is due): `flow.onTime` only ever receives counted
lesson seconds, and `flow` itself ignores times while the state is `ad`. Test
`ad at the second a question is due…` (lesson at 29.5, question at 30, 20 ad samples whose clock
passes 30–39.5): no question, `maxWatched` and `pos()` stay 29.5; the question pops exactly once
when the lesson itself reaches 30. The server's cap (`min(elapsed,120)×1.25+2`, only for
`playing`) is a second line of defence.

**Gap that remains:** if YouTube reports an ad with the lesson's own id, the lesson's duration
and a clock that moves forward smoothly from the lesson position, the page has no reliable way to
tell it apart from the lesson, and those seconds may count. Rule 7 catches an ad clock that
restarts or jumps, but not one that continues smoothly. Only a real ad sample can show whether that
happens. A false "complete" would need the counted time to reach `duration − 3`, which an ad
cannot do on its own unless it also reports a lesson-like clock near the end.

## How the owner can verify (5 minutes, real phone)

1. On a PC: `node tools/serve.mjs`, then in normal (not headless) Chrome open
   `http://127.0.0.1:5190/spike/ads.html?ids=<id of a video you know shows ads>&durs=<its length in seconds>`.
   On a phone: the same path on the GitHub Pages site once it is deployed (the local server only
   listens on 127.0.0.1). Give `durs`: without it the page learns the length from the first
   playing sample, which would be the ad's if the ad comes first.
2. Let it play until an ad appears; wait until the ad ends.
3. The line under the video shows `state · time/duration · id · tracker=`. During the ad it must
   say `tracker=ad` (or `paused`), never `tracker=playing`. Copy the log text below the video.

If any line during the ad says `tracker=playing` with a moving time, the guard fails the pass bar
and the product owner decides whether to move to R2 / HTML5 hosting first.

## ขั้นตอนสำหรับเจ้าของระบบ (ภาษาไทย ไม่ต้องรู้เรื่อง Node)

หน้าทดสอบโฆษณา (`spike/ads.html`) **เปิดด้วยการดับเบิลคลิกไฟล์ไม่ได้** เพราะ Chrome ไม่ยอมโหลดโค้ดแบบ
module จากไฟล์ในเครื่อง และ YouTube ไม่ยอมเล่นในหน้าที่เปิดจากไฟล์ ต้องเปิดผ่านเซิร์ฟเวอร์เล็ก ๆ ในเครื่องตามนี้

1. ติดตั้ง Node.js ครั้งเดียว: เข้า https://nodejs.org กดดาวน์โหลดรุ่น LTS แล้วติดตั้งแบบกด Next ไปจนจบ
2. เปิดโฟลเดอร์โปรเจกต์ `video-quiz` ใน File Explorer คลิกที่แถบที่อยู่ด้านบน พิมพ์ `cmd` แล้วกด Enter
   (จะได้หน้าต่างสีดำที่อยู่ในโฟลเดอร์นี้แล้ว)
3. ในหน้าต่างสีดำ พิมพ์คำสั่งนี้แล้วกด Enter และ **ปล่อยหน้าต่างนี้เปิดไว้** ตลอดการทดสอบ

   ```
   node tools/serve.mjs
   ```

4. เลือกวิดีโอ YouTube ที่รู้ว่ามีโฆษณา จดรหัสวิดีโอ (ตัวอักษร 11 ตัวหลัง `v=` ในลิงก์) และความยาววิดีโอเป็นวินาที
   (เช่น 10 นาที 5 วินาที = 605)
5. เปิด Chrome ตามปกติ (ไม่ใช่โหมดไม่ระบุตัวตน) แล้วพิมพ์ในช่องที่อยู่ โดยแทนค่าในวงเล็บ

   ```
   http://127.0.0.1:5190/spike/ads.html?ids=(รหัสวิดีโอ)&durs=(ความยาวเป็นวินาที)
   ```

6. กดเล่น ปล่อยไว้จนโฆษณาขึ้นและจบ
7. ดูบรรทัดใต้วิดีโอ ระหว่างโฆษณาต้องเห็น `tracker=ad` หรือ `tracker=paused` เท่านั้น
   ถ้าเห็น `tracker=playing` ระหว่างโฆษณาและตัวเลขเวลาเดินอยู่ แปลว่าระบบกันโฆษณาไม่ผ่าน
8. คัดลอกข้อความบันทึกใต้วิดีโอทั้งหมดส่งให้ผู้พัฒนา
9. เลิกทดสอบ: ปิดแท็บ แล้วกลับไปที่หน้าต่างสีดำ กด `Ctrl + C` แล้วปิดหน้าต่าง

ทดสอบบนมือถือ: เซิร์ฟเวอร์ในเครื่องเปิดจากมือถือไม่ได้ ต้องรอให้เว็บขึ้น GitHub Pages ก่อน
แล้วเปิดหน้า `spike/ads.html?ids=…&durs=…` บนเว็บนั้นแทน
