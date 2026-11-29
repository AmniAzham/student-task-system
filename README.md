# Student Task Web App

**SSE3308 – Web Application Development** · React + Vite · Firebase Authentication · Cloud Firestore ·
Supabase Edge Functions · Firebase Hosting

A secure, serverless task manager. Students register, log in, and manage **only their own** tasks.
The browser may only *read* its own tasks; every write goes through server-side functions.

> **Why Supabase Edge Functions?** Firebase Cloud Functions require the paid Blaze plan. The
> server-side task operations therefore run as Supabase Edge Functions (free tier). They verify the
> caller's **Firebase ID token** and write to **Cloud Firestore**, exactly like the original Cloud
> Functions did. Everything else (Auth, Firestore, Security Rules) is Firebase on the free Spark plan.

| Rubric component | Where it is implemented |
|---|---|
| Firebase Authentication (register, login, logout) – 2 | `src/pages/Login.jsx`, `src/App.jsx`, `src/pages/VerifyEmail.jsx`, `src/components/Layout.jsx` (+ email verification, password reset) |
| Firestore (task data, real-time display) – 2 | `src/hooks/useTasks.js` (`onSnapshot`), `firestore.rules`, `firestore.indexes.json` |
| Server functions (create, toggle, delete) – 3 | `supabase/functions/{create,toggle,edit,delete}-task`, `supabase/functions/_shared/` |
| Security (auth + ownership checks) – 2 | `_shared/firebase-auth.ts`, `_shared/handler.ts`, `_shared/validation.ts`, `_shared/firestore.ts`, `firestore.rules` |
| UI (layout, responsiveness, usability) – 1 | `src/components/`, `src/styles.css` |
| Tests / evidence | `tests/`, `docs/SECURITY-TEST-REPORT.md` |

---

## 1. How Authentication, Firestore and the functions work together

```
          ┌────────────────── Browser (React, Firebase Hosting) ──────────────────┐
          │ Login / Register / Verify email      Dashboard / Tasks / Profile       │
          └─────┬──────────────────────────┬─────────────────────────────┬─────────┘
                │ 1. sign in               │ 2. READ own tasks            │ 3. WRITE (create/toggle/edit/delete)
                ▼                          ▼  onSnapshot (real time)     ▼  HTTPS POST + Firebase ID token
       Firebase Authentication       Cloud Firestore  ◄─────────── Supabase Edge Functions (Deno)
       "Who is the user?"            Security Rules:                1. verify ID token (Google keys)
       issues signed ID token        - read ONLY own tasks          2. account still active? (Auth lookup)
       (uid, email_verified)         - NO client writes at all      3. email verified? 4. validate input
                                                                     5. Firestore transaction:
                                                                        rate limit, owner check, write
```

* **Firebase Authentication** says *who* you are and gives the browser a signed **ID token** (contains the `uid`).
* **Cloud Firestore** stores tasks as `tasks/{taskId}` = `{ uid, title, completed, createdAt, updatedAt }`.
  **Security Rules** let a signed-in, verified user read *only* documents whose `uid` is their own, and
  reject **every** direct write.
* **Edge Functions** are the only way to change data. They use a least-privilege service account
  (stored only in Supabase secrets), which bypasses Security Rules, so each function re-checks
  identity, input and ownership itself.

### Why not `firebase-admin` in the functions?
The Node-only `firebase-admin` / `google-auth-library` packages do not run reliably in the Supabase Edge
Runtime (Deno). The functions instead implement the same checks with standard, documented building blocks:
* **ID-token verification** with `jose` against Google's published keys, following Firebase's guide
  ["Verify ID tokens using a third-party JWT library"](https://firebase.google.com/docs/auth/admin/verify-id-tokens):
  RS256 only, `kid` must match, `iss`/`aud` = project, `exp`/`iat`/`auth_time`, non-empty `sub`.
* **Revocation / disabled / deleted users**: every request looks up the live account in Firebase Auth
  (like `verifyIdToken(token, checkRevoked=true)`).
* **Firestore** via its official REST API with an OAuth token from the service account
  (JWT-bearer flow), using read-write **transactions**.

### Security controls

| Threat | Control |
|---|---|
| No / fake / forged / tampered / `alg=none` token | Signature + claims verification → `401` |
| Deleted, disabled or revoked (password changed) user | Live Auth account lookup → `401` |
| Unverified email | Functions `403`; Firestore rules deny reads |
| Read another user's tasks | Rules: `resource.data.uid == request.auth.uid`; whole-collection queries rejected |
| Modify/delete another user's task (IDOR, changing the task id) | Every operation checks `task.uid == verified uid` inside the transaction → `404 Task not found.` (same as non-existent) |
| Bypass the functions and write Firestore directly | Rules: `allow create, update, delete: if false` on tasks; everything else denied |
| Client-supplied `uid` / `completed` / `createdAt` (mass assignment) | Exact-key body schema; extra keys → `400`. Owner always from token |
| Bad input | Title 1–100 chars, NFC-normalised, control/bidi chars blocked; task id = 32 hex (no path tricks); JSON only; 4 KB body limit |
| Flooding / scripted abuse | 10 writes/min per user + max 50 tasks per user (configurable secrets), enforced atomically in the transaction |
| Duplicate submits | Task id = SHA-256(uid, requestId) → retries never duplicate |
| Other websites calling the API | CORS allow-list (`ALLOWED_ORIGINS`) → `403` |
| Information leakage | Only our own messages are returned; internals are logged server-side only |
| Leaked credentials | Service account only in Supabase secrets, least-privilege roles; build fails if a secret is in a `VITE_*` variable; `npm run check:secrets` |
| XSS | React escapes all text; CSP + security headers in `firebase.json` (Hosting) |

## 2. Project structure

```
src/                       React frontend (UI unchanged)
  firebase.js              Firebase Auth + Firestore init (public web config only)
  App.jsx                  Auth state -> Login / Verify email / app pages
  hooks/useTasks.js        onSnapshot real-time list of the user's tasks
  lib/api.js               calls the Edge Functions with the Firebase ID token
supabase/functions/
  create-task/ toggle-task/ edit-task/ delete-task/   one function each (index.ts + deno.json)
  _shared/handler.ts       HTTP pipeline (CORS, auth, validation, errors)
  _shared/firebase-auth.ts ID-token verification + live account checks
  _shared/google-auth.ts   service-account OAuth (jose + WebCrypto)
  _shared/firestore.ts     Firestore REST transactions
  _shared/logic.ts         rate limit / cap / ownership decisions
  _shared/validation.ts    input validation
firestore.rules            Security Rules (read own only, no client writes)
firestore.indexes.json     index: uid ASC, createdAt DESC
tests/edge-functions.test.mjs      unit tests (no network)
tests/firestore-emulator.test.mjs  Firestore REST + rules tests on the emulator
tests/live/                        live attack tests against the deployed system
scripts/                   set-function-secrets, check-secrets, live-disabled-check
legacy-firebase/           ARCHIVED: original Firebase Cloud Functions version (not deployed)
legacy-supabase/           ARCHIVED: earlier all-Supabase version (not deployed)
```

> **About the `legacy-*` folders:** they are archived earlier implementations kept only for reference
> (the original Firebase Cloud Functions version, and an intermediate all-Supabase version). They are
> **not** built, deployed or used by the live application. The deployed app consists only of `src/`
> (Firebase Hosting), `supabase/functions/` (Edge Functions), `firestore.rules` and `firebase.json`.

---

## 3. Setup

Requirements: Node.js 22.18+ (24 recommended), Java 21 + Firebase CLI (`npm i -g firebase-tools`) for
emulator tests, a Firebase project (Spark/free), a Supabase project (free). Only two platforms are used: Firebase and Supabase.

### 3.1 Frontend configuration
```bash
npm install
cp .env.example .env.local     # PowerShell: Copy-Item .env.example .env.local
```
Fill in `.env.local`: the Firebase web config (Firebase Console → Project settings → Your apps) and
`VITE_FUNCTIONS_URL=https://<supabase-ref>.supabase.co/functions/v1`. All of these are public values.

### 3.2 Firebase Console
1. **Authentication → Sign-in method**: enable **Email/Password**.
2. **Authentication → Settings**: keep **Email enumeration protection** on; (recommended) **Password policy**:
   min 8, require upper, lower, numeric; **Authorized domains**: `<project-id>.web.app` and `<project-id>.firebaseapp.com` are included automatically.
3. **Firestore Database**: created in production mode. Deploy rules + index:
   `firebase login` then `npm run firestore:deploy-rules`.

### 3.3 Least-privilege service account (for the Edge Functions)
Google Cloud Console (same project) → **IAM & Admin → Service Accounts → Create service account**:
* name `task-edge-functions`; roles **Cloud Datastore User** and **Firebase Authentication Viewer** only;
* **Keys → Add key → JSON**; save the file **outside** this project folder.

Do **not** use the default `firebase-adminsdk-…` account (it has full admin rights); the upload script refuses it.

### 3.4 Supabase Edge Functions
Run these directly (in PowerShell, `npm run x -- --flag` can drop the flags):
```powershell
npx -y supabase@latest login
npx -y supabase@latest link --project-ref <supabase-ref>
node scripts/set-function-secrets.mjs --key "C:\path\outside\project\task-edge-functions.json" --origins "http://localhost:5173,https://<project-id>.web.app,https://<project-id>.firebaseapp.com" --yes
npx -y supabase@latest secrets set RATE_LIMIT_PER_MINUTE=10 MAX_TASKS_PER_USER=50 --yes
npx -y supabase@latest functions deploy --use-api --yes
```
The secrets script uploads `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT` (and `ALLOWED_ORIGINS`) without
printing them; its temporary file is deleted even if the upload fails. Abuse limits: `RATE_LIMIT_PER_MINUTE`
(production: 10, default 30) and `MAX_TASKS_PER_USER` (production: 50, default 100).

## 4. Run and test locally
```bash
npm run dev                 # http://localhost:5173
npm test                    # unit tests (61)
npm run test:emulator       # Firestore REST + Security Rules on the emulator (16)
npm run check:functions     # Deno type-check of the Edge Functions
npm run build && npm run check:secrets   # build + scan for leaked credentials / open rules
```
Live attack tests (after deployment, with two verified test accounts):
```bash
cp tests/live/test-accounts.example.json tests/live/test-accounts.local.json   # git-ignored; fill in
npm run test:live
node scripts/live-disabled-check.mjs prepare   # then disable the printed account in the console
node scripts/live-disabled-check.mjs check
```

## 5. Deploy the frontend to Firebase Hosting
Hosting is configured in `firebase.json`: public directory `dist`, `npm run build` runs automatically
before deploy (predeploy), all routes rewrite to `/index.html` (React Router), `/assets/**` is cached
long-term, `index.html` is never cached, and security headers (CSP, HSTS, X-Frame-Options, …) are set.
The build uses the public values in `.env.local` (`VITE_FIREBASE_*`, `VITE_FUNCTIONS_URL`).

1. Allow the Hosting origins to call the Edge Functions (CORS), once:
   ```bash
   npx supabase secrets set ALLOWED_ORIGINS="http://localhost:5173,https://<project-id>.web.app,https://<project-id>.firebaseapp.com" --yes
   ```
2. Deploy (hosting only; Firestore rules and the functions are not touched):
   ```bash
   firebase login            # once
   npm run hosting:deploy    # = firebase deploy --only hosting --project student-task-system
   ```
3. Open `https://<project-id>.web.app`. Both Hosting domains are already Firebase Auth authorized domains.

Note: `.firebaserc` keeps the emulator project `demo-student-task` as default (safe for tests);
the deploy scripts always pass `--project student-task-system` (your real project alias).

## 6. Demonstration script
1. Register (name, email, password) → "Verify your email" → click the link → "I've verified my email".
2. Dashboard: add, toggle, edit, delete tasks (confirmation dialog, toasts, statistics update).
3. Open a second tab: changes appear instantly (Firestore `onSnapshot`).
4. **Two accounts**: log in as user B in another browser: none of A's tasks are visible.
5. Show `npm run test:live` output: B's attempts to read/edit/toggle/delete A's tasks, forged tokens,
   direct Firestore writes and mass-assignment attempts are all rejected.
6. Explain the diagram in section 1.

## 7. Troubleshooting
| Symptom | Fix |
|---|---|
| "Service unavailable" when adding a task | Functions not deployed, secrets missing (function logs show `config_error`) or origin not in `ALLOWED_ORIGINS` |
| "Unable to load tasks" | Index not deployed (`npm run firestore:deploy-rules`) or email not verified |
| Every write returns "Something went wrong" | Service account lacks a role; check Edge Function logs (`unhandled_error`) |
| Site loads but adding a task says "Service unavailable" | Hosting origin missing from `ALLOWED_ORIGINS` (section 5, step 1) |
