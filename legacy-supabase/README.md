# Legacy all-Supabase version (snapshot, 2026-11-29)

Snapshot of the working all-Supabase version (Supabase Auth + Postgres + Realtime + Edge Functions),
taken before switching to Firebase Auth + Firestore + Supabase Edge Functions.
Kept for rollback only. It is not built or deployed.

To roll back: copy `src/`, `functions/`, `vite.config.js`, `vercel.json` and `package.json` back
to the project root (functions -> supabase/functions) and run `npm install`, then
`npm run functions:deploy`.
