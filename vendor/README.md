# vendor/

Third-party files kept in the repo so the student page never loads code from a CDN at run time.

## supabase-js-2.120.1.umd.min.js

- Package: `@supabase/supabase-js`, version **2.120.1** (MIT, licence in `supabase-js-2.120.1.LICENSE`)
- Source: https://registry.npmjs.org/@supabase/supabase-js/-/supabase-js-2.120.1.tgz
- File: `package/dist/umd/supabase.js` from that tarball, copied unchanged (renamed only).
  It is a self-contained IIFE that sets `window.supabase` (`supabase.createClient`).
- Tarball integrity, checked on 2026-12-20: the sha512 of the tarball fetched with
  `npm pack @supabase/supabase-js@2.120.1` (into a temp folder, not this repo) equals
  `npm view @supabase/supabase-js@2.120.1 dist.integrity`:
  `sha512-l1a9R/CWyEzjoxhEiYOr80RnX2znPHOZBJetxDjOV/CqJx+O0KPLXY9plsahFL7rs0OgNYQB4gOfijDAL7x9QQ==`
- sha256 of the copied file: `cd6b2c20154d569a06b18f3e73493db0e2d59b2ae44dd8317a046a8613ca5246`
- Loaded by `index.html` only when `?demo=1` is absent. The client is created with
  `auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }`:
  students are anonymous, the session token travels as an RPC argument, nothing goes to localStorage.

To update: repeat the `npm pack` in a temp folder, compare the integrity with `npm view`,
copy `dist/umd/supabase.js` here under the new version name, update `index.html` and this file.
