// js/config.js is the one place the owner's Supabase project is set (README). Nothing else in the site may
// carry a project URL, and the key in it must be a publishable one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as cfg from '../js/config.js';

test('config: empty or a supabase.co URL + a publishable key, never a secret', () => {
  assert.equal(typeof cfg.SUPABASE_URL, 'string');
  assert.equal(typeof cfg.SUPABASE_KEY, 'string');
  if (cfg.SUPABASE_URL) assert.match(cfg.SUPABASE_URL, /^https:\/\/[a-z0-9-]+\.supabase\.co$/);
  if (cfg.SUPABASE_KEY) assert.match(cfg.SUPABASE_KEY, /^sb_publishable_/);
  const src = cfg.SUPABASE_KEY + cfg.SUPABASE_URL;
  assert.doesNotMatch(src, /service_role|sb_secret_/);
});

test('config: both pages stop with a plain message while js/config.js is empty', async () => {
  for (const f of ['index.html', 'teacher.html']) {
    const html = await readFile(new URL('../' + f, import.meta.url), 'utf8');
    assert.match(html, /ยังไม่ได้ตั้งค่าฐานข้อมูล/, f);
    assert.match(html, /config: true/, f);
    assert.doesNotMatch(html, /[a-z0-9]{20}\.supabase\.co/, f + ' has no project URL of its own');
  }
});
