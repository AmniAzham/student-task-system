# Security Test Report

Architecture: Firebase Authentication + Cloud Firestore + Supabase Edge Functions; frontend on Firebase Hosting.
Status legend: **PASS** = executed and passed · **NOT RUN** = not executed yet (reason given).
Nothing in this report is assumed; every PASS is from an actual test run.

_Last updated: 2026-11-29_

## A. Offline / local results

| Suite | Command | Result |
|---|---|---|
| Edge Function unit tests | `npm test` | **PASS** 61/61 |
| Firestore REST + Security Rules on emulator | `npm run test:emulator` | **PASS** 16/16 |
| Deno type-check of all 4 functions | `npm run check:functions` | **PASS** (exit 0) |
| Production build | `npm run build` | **PASS** |
| Credential / open-rules scan (repo + bundle) | `npm run check:secrets` | **PASS** (detection verified with a planted fake key and planted `if true` rule) |
| Build guard blocks secrets in `VITE_*` | `VITE_FIREBASE_SERVICE_ACCOUNT=… vite build` | **PASS** (build blocked) |
| Dependency audit | `npm audit` | **PASS** 0 vulnerabilities |
| Firebase Auth reachable from the UI (wrong password) | browser smoke test | **PASS** ("Incorrect email or password.") |

### What the offline suites cover
* **Token verification** (locally generated RSA keys): valid token accepted; rejected: expired, other
  project `aud`, wrong `iss`, Google-but-different issuer, missing/future `auth_time`, future `iat`,
  empty/path-like/oversized `sub`, forged signature with a valid `kid`, unknown `kid`, `alg=none`,
  HS256 algorithm confusion, tampered payload, garbage/oversized tokens.
* **Account state**: deleted, disabled and revoked (validSince > auth_time) users rejected; outage of the
  lookup fails closed (500, nothing written).
* **Pipeline**: missing/malformed Authorization → 401; unverified → 403; unknown origin → 403; GET 405;
  non-JSON 415; bad JSON 400; >4 KB 413.
* **Mass assignment**: `uid`, `userId`, `completed`, `createdAt`, `__proto__` → 400; nothing written.
* **IDOR**: other user's toggle/edit/delete → 404, document unchanged, `security.ownership_denied` logged;
  "not yours" and "does not exist" responses identical.
* **Abuse**: rate limit (incl. failed ownership attempts), task cap, window reset; internal errors return a
  generic message without secrets.
* **Firestore REST layer (emulator)**: correct documents (uid from server, server timestamps, no extra
  fields); duplicates write nothing; 25 parallel creates with limit 10 never exceed 10 and counters stay
  consistent; 15 parallel creates with cap 5 never exceed 5; 10 parallel toggles lose no updates.
* **Security Rules (emulator, real `firestore.rules`)**: own reads allowed; other user's get/query/list
  denied; unverified and anonymous reads denied; ALL client creates/updates/deletes denied (including own
  tasks and changing `uid`); `userStats` and `config` protected; unknown collections denied.

## B. Live results (deployed system, two real accounts)

Run on 2026-11-29 with `npm run test:live` (39/39 passed) against the deployed functions (version 7,
Supabase project `aelvfmunuquqsoryyjvi`), the deployed Firestore rules and two verified test accounts.
Deployment check before the run: all four functions ACTIVE; unauthenticated and garbage-token requests
return 401 on every function. After the run, both accounts had 0 leftover test tasks.

| # | Test | Result |
|---|---|---|
| 1.1–1.5 | No token, garbage tokens, Firebase API key, Supabase key, tampered (uid swapped), `alg=none` → 401 | **PASS** |
| 1.6 | Unverified user → function 403; Firestore read of own tasks denied (403) | **PASS** |
| 1.7 | Token issued before a password change (revoked) → 401 | **PASS** |
| 1.8 | Deleted user's still-unexpired token → 401 | **PASS** |
| – | Disabled user's unexpired token → 401 (`scripts/live-disabled-check.mjs`) | **NOT RUN** – needs a manual "disable account" step in the Firebase console (unit-tested) |
| 2.1 | A reads own task; `uid` set by server | **PASS** |
| 2.2–2.4 | B (and anonymous) GET / query / list A's tasks directly in Firestore → 403 | **PASS** |
| 2.5–2.6 | B toggles / edits / deletes A's task → 404 (identical to non-existent), task unchanged | **PASS** |
| 2.7 | B sends `uid` / `userId` / `user_id` / `owner` / `completed` → 400 | **PASS** |
| 2.8 | B re-uses A's requestId → B's own new task, A untouched | **PASS** |
| 2.9 | A's own toggle / edit visible in Firestore | **PASS** |
| 3.1–3.6 | Direct Firestore create / update (completed, title, uid) / delete, `userStats`, `config`, other collections, anonymous write → 403 | **PASS** |
| 4.x | Empty, 101-char, non-string, control-char titles; client `completed`/`createdAt`; missing fields; path-traversal ids; array body → 400; non-JSON 415; bad JSON 400; 10 KB 413; XSS stored as text | **PASS** |
| 5.1 | Foreign origin → 403 without CORS header | **PASS** |
| 5.2 | Same requestId twice → one task | **PASS** |
| 5.3 | GET → 405 | **PASS** |
| 6.1 | 40 rapid requests → 429 after the limit, never more than 30/min | **PASS** |
| – | Task cap of 100 (live) | **NOT PLANNED** – covered by unit + emulator tests; a live test would need 100+ writes |
| – | Expired (>1 h) real token | **NOT PLANNED** live – covered by unit tests with signed tokens |

## B2. Firebase Hosting deployment (live site)

Deployed 2026-11-29 with `firebase deploy --only hosting` to https://student-tasks-system-964d3.web.app
(Firestore rules and Edge Functions not redeployed; function code fingerprints unchanged).
`ALLOWED_ORIGINS` = localhost:5173 + both Hosting domains.

| Check | Result |
|---|---|
| CORS preflight: `web.app`, `firebaseapp.com`, localhost allowed on all 4 functions; foreign origin → 403 | **PASS** |
| Routes `/`, `/tasks`, `/profile`, unknown → app (SPA rewrite), both domains | **PASS** |
| JS assets `immutable` cached; `index.html` `no-cache` | **PASS** |
| Security headers live: CSP, HSTS, X-Content-Type-Options, X-Frame-Options, Referrer-Policy, Permissions-Policy, COOP | **PASS** |
| No project files served (`.env`, `.firebaserc`, rules, credential paths → app page only) | **PASS** |
| Browser on live site: login, create / toggle / edit / delete via UI, real-time updates in a 2nd session, profile, logout, mobile layout | **PASS** (17/17) |
| Browser on live site: User B does not see User A's task (dashboard and Tasks page) | **PASS** |
| No CSP violations or page errors on the live site | **PASS** |
| Full live security suite with Origin = live site (`LIVE_ORIGIN=… npm run test:live`) | **PASS** 39/39 |
| Test data cleaned up (0 tasks left for both test accounts) | **PASS** |

## B3. Final audit fixes (2026-11-29)

Changes: stricter abuse limits (`RATE_LIMIT_PER_MINUTE=10`, `MAX_TASKS_PER_USER=50`, Supabase secrets;
function code unchanged) and a CSS fix so long names/emails wrap on mobile. Hosting redeployed.

| Check | Result |
|---|---|
| 27 additional non-mutating attack probes (collection-group / `!=` / `IN` / COUNT queries, other user's `userStats`, raw commit, user lookup/listing with API key, duplicate keys, deep nesting, prototype keys, `null` and look-alike origins, path traversal, old Supabase endpoints, reflected XSS) | **PASS** 27/27 blocked |
| Live site is byte-identical to a build of GitHub `main` | **PASS** |
| No horizontal overflow on Dashboard / Tasks / Profile at 360, 390, 1024 and 1440 px (live) | **PASS** |
| All four functions on production with new limits (create → toggle → edit → delete, verified in Firestore) | **PASS** |
| Full live security suite with Origin = live site, rate limit 10/min | **PASS** 39/39 |
| Test data cleaned up (0 tasks for both test accounts) | **PASS** |

## C. Known limitations
* No App Check yet: a signed-in user can script requests with their own token. They can still only
  affect their own tasks, within the rate limit and task cap.
* Under extreme parallel bursts on one account some requests return `409 aborted` (nothing written).
* Free-tier quotas (Firestore Spark: 50k reads / 20k writes per day): a signed-in user who scripts
  reads of their OWN tasks, or many accounts writing at the rate limit, could exhaust the daily quota
  (availability only, no data exposure). Reduced by the 10/min rate limit and 50-task cap; it cannot be
  fully prevented on a free plan. Not tested live (it would take the app offline).
* A disabled/deleted user can still read their OWN tasks until their ID token expires (max 1 h);
  all writes are rejected immediately.
* The service-account key is long-lived; it is least-privilege and stored only in Supabase secrets.
  Rotate it (create a new key, re-run `functions:secrets`, delete the old key) if exposure is suspected.
