// db/setup_all.sql is what the owner pastes into a new Supabase project: it must equal every migration in
// apply order (tools/setup-all.mjs). A new migration file not listed there fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { ORDER, build } from '../tools/setup-all.mjs';

test('setup_all.sql = all migrations in order, up to date', async () => {
  const files = (await readdir(new URL('../db/migrations/', import.meta.url))).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -4));
  assert.deepEqual([...files].sort(), [...ORDER].sort(), 'every migration is listed in tools/setup-all.mjs ORDER');
  const now = (await readFile(new URL('../db/setup_all.sql', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  assert.equal(now, await build(), 'run: node tools/setup-all.mjs');
});
