import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCid, validSid, normalizeAnswer, clampSeek, isAdState, fmtTime } from '../js/lib/guard.js';

test('normalizeCid accepts dashes, spaces and Thai digits', () => {
  assert.equal(normalizeCid('1-2345-67890-12-3'), '1234567890123');
  assert.equal(normalizeCid(' 1234567890123 '), '1234567890123');
  assert.equal(normalizeCid('1 2345 67890 12 3'), '1234567890123');
  assert.equal(normalizeCid('๑๒๓๔๕๖๗๘๙๐๑๒๓'), '1234567890123');
});

test('normalizeCid rejects wrong length and letters', () => {
  assert.equal(normalizeCid('123'), null);
  assert.equal(normalizeCid('12345678901234'), null);
  assert.equal(normalizeCid('12345678901a3'), null);
  assert.equal(normalizeCid(''), null);
  assert.equal(normalizeCid(undefined), null);
});

test('validSid is exactly 5 digits', () => {
  assert.equal(validSid('00123'), true);
  assert.equal(validSid('123'), false);
  assert.equal(validSid('123456'), false);
  assert.equal(validSid('abcde'), false);
  assert.equal(validSid(''), false);
});

test('normalizeAnswer trims, lower-cases, collapses spaces, Thai digits, zero-width', () => {
  assert.equal(normalizeAnswer('  ABC  '), 'abc');
  assert.equal(normalizeAnswer('a   b'), 'a b');
  assert.equal(normalizeAnswer('๑๒'), '12');
  assert.equal(normalizeAnswer('a\u200Bb'), 'ab');
});

test('clampSeek returns target only when jumping ahead of maxWatched', () => {
  assert.equal(clampSeek(30, 20), 20);
  assert.equal(clampSeek(21, 20), null);
  assert.equal(clampSeek(5, 20), null);
  assert.equal(clampSeek(21.6, 20), 20);
  assert.equal(clampSeek(25, 20, 10), null);
});

test('isAdState detects id or duration mismatch', () => {
  const base = { expectedId: 'abc', expectedDuration: 100, playerId: 'abc', playerDuration: 100 };
  assert.equal(isAdState(base), false);
  assert.equal(isAdState({ ...base, playerDuration: 101.5 }), false);
  assert.equal(isAdState({ ...base, playerId: 'xyz' }), true);
  assert.equal(isAdState({ ...base, playerDuration: 15 }), true);
  assert.equal(isAdState({ ...base, playerDuration: 103 }), true);
});

test('boundaries: clampSeek tolerance edge, isAdState exactly 2 s, null inputs', () => {
  assert.equal(clampSeek(21.5, 20), null);
  assert.equal(clampSeek(21.51, 20), 20);
  const base = { expectedId: 'abc', expectedDuration: 100, playerId: 'abc' };
  assert.equal(isAdState({ ...base, playerDuration: 102 }), false);
  assert.equal(isAdState({ ...base, playerDuration: 98 }), false);
  assert.equal(normalizeAnswer(null), '');
  assert.equal(normalizeCid(null), null);
});

test('fmtTime formats m:ss', () => {
  assert.equal(fmtTime(75), '1:15');
  assert.equal(fmtTime(5), '0:05');
  assert.equal(fmtTime(3725), '62:05');
  assert.equal(fmtTime(0), '0:00');
  assert.equal(fmtTime(-3), '0:00');
});

test('parseYoutubeId reads the four link forms', async () => {
  const { parseYoutubeId } = await import('../js/lib/guard.js');
  assert.equal(parseYoutubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeId('https://youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=42s'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeId('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeId('https://youtu.be/dQw4w9WgXcQ?si=AbCdEf&t=10'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeId('https://www.youtube.com/shorts/a1B2c3D4e5_'), 'a1B2c3D4e5_');
  assert.equal(parseYoutubeId('https://www.youtube.com/embed/a1B2-3D4e5F?rel=0'), 'a1B2-3D4e5F');
  assert.equal(parseYoutubeId('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  // pasted without the scheme, with spaces around it
  assert.equal(parseYoutubeId('  youtu.be/dQw4w9WgXcQ  '), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeId('www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
});

test('parseYoutubeId refuses garbage, other hosts and malformed ids', async () => {
  const { parseYoutubeId } = await import('../js/lib/guard.js');
  for (const bad of [
    '', '   ', null, undefined, 42, 'hello world', 'dQw4w9WgXcQ',
    'https://example.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ',
    'https://evilyoutube.com/watch?v=dQw4w9WgXcQ',
    'https://vimeo.com/123456789',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQX',
    'https://www.youtube.com/watch?v=dQw4w9WgX$Q',
    'https://youtu.be/',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/channel/UCabcdefghijk',
    'javascript:alert(1)//youtu.be/dQw4w9WgXcQ',
    'ftp://youtu.be/dQw4w9WgXcQ',
  ]) {
    assert.equal(parseYoutubeId(bad), null, String(bad));
  }
});
