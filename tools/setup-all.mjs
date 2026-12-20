// Rebuilds db/setup_all.sql (one paste for a NEW Supabase project) from db/migrations in apply order.
//   node tools/setup-all.mjs          -> writes db/setup_all.sql
//   node tools/setup-all.mjs --check  -> exit 1 when db/setup_all.sql is out of date
// A new migration: add its file name to ORDER, run this, commit both.
import { readFile, writeFile } from 'node:fs/promises';

export const ORDER = [
  '001_schema', '001b_hardening', '002_student_rpcs', '002b_login_limits_carryover', '002c_login_serialise',
  '003_owner_rpcs', '004_final_review', '004b_question_at_end',
];
const HEAD = '-- video-quiz: full database setup (generated from db/migrations in order). Paste into Supabase SQL Editor of a NEW project, run once.\n';
const root = new URL('../', import.meta.url);

export async function build() {
  let out = HEAD;
  for (const name of ORDER) {
    const sql = (await readFile(new URL(`db/migrations/${name}.sql`, root), 'utf8')).replace(/\r\n/g, '\n');
    out += `\n-- ================= ${name} =================\n` + sql;
  }
  return out;
}

if (import.meta.url === new URL(process.argv[1], 'file:').href || process.argv[1]?.endsWith('setup-all.mjs')) {
  const out = await build();
  const target = new URL('db/setup_all.sql', root);
  if (process.argv.includes('--check')) {
    const now = (await readFile(target, 'utf8')).replace(/\r\n/g, '\n');
    if (now !== out) { console.error('db/setup_all.sql is out of date: run node tools/setup-all.mjs'); process.exit(1); }
    console.log('db/setup_all.sql is up to date');
  } else {
    await writeFile(target, out);
    console.log('wrote db/setup_all.sql');
  }
}
