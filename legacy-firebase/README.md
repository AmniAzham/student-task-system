# Legacy Firebase implementation (reference only)

This folder holds the original Firebase version of the app, moved here unchanged during the
migration to Supabase + Vercel. It is **not** part of the build or deployment.

| File / folder | Was |
|---|---|
| `functions/` | Cloud Functions (createTask, toggleTask, editTask, deleteTask) |
| `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json` | Firebase project, hosting and security rules |
| `tests/`, `scripts/` | Emulator-based security tests and e2e scripts |
| `src/firebase.js`, `src/hooks/useSecurityConfig.js`, `src/*.firebase.js` | Firebase frontend code that was replaced |
| `README.firebase.md`, `docs/`, `package.firebase.json`, `vite.config.firebase.js` | Original docs and config |

The Firebase npm packages were removed from the root `package.json`, so these files no longer run as-is.
Once the Supabase version has been demonstrated, this folder can be deleted.
