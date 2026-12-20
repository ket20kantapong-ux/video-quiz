// Pure helpers (no DOM, no window/document) so Node tests can import them.

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';

function thaiToArabic(s) {
  return s.replace(/[๐-๙]/g, (c) => String(THAI_DIGITS.indexOf(c)));
}

/** National id: 13 digits after removing spaces/dashes and converting Thai digits; else null. */
export function normalizeCid(input) {
  if (typeof input !== 'string') return null;
  const s = thaiToArabic(input).replace(/[\s\-\u200B-\u200D\uFEFF]/g, '');
  return /^[0-9]{13}$/.test(s) ? s : null;
}

/** Student id: exactly 5 digits. */
export function validSid(input) {
  return typeof input === 'string' && /^[0-9]{5}$/.test(input);
}

/** Short answer: trim, lower-case, collapse spaces, Thai digits -> Arabic, zero-width removed. */
export function normalizeAnswer(input) {
  if (typeof input !== 'string') return '';
  return thaiToArabic(input)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** null = position is fine; number = seek back to this position. */
export function clampSeek(pos, maxWatched, tolerance = 1.5) {
  return pos > maxWatched + tolerance ? maxWatched : null;
}

/** True when the player is not showing the lesson video (e.g. an ad is playing). */
export function isAdState({ expectedId, expectedDuration, playerId, playerDuration }) {
  if (playerId !== expectedId) return true;
  return Math.abs(playerDuration - expectedDuration) > 2;
}

/** m:ss (minutes may exceed 59). */
export function fmtTime(sec) {
  const t = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const YT_HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtube-nocookie.com', 'www.youtube-nocookie.com',
]);

/**
 * YouTube video id (11 chars) from a watch?v= / youtu.be/ / shorts/ / embed/ link, else null.
 * Only youtube.com, youtube-nocookie.com and youtu.be (http/https); a bare id is not a link.
 */
export function parseYoutubeId(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s || /\s/.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  let id = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    id = parts.length === 1 ? parts[0] : null;
  } else if (YT_HOSTS.has(host)) {
    if (parts.length === 1 && parts[0] === 'watch') id = u.searchParams.get('v');
    else if (parts.length === 2 && ['shorts', 'embed', 'live'].includes(parts[0])) id = parts[1];
  }
  return typeof id === 'string' && YT_ID.test(id) ? id : null;
}
