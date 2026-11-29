# Security Testing Report

**Application:** Student Task Web App (SSE3308) · **Date:** 24 November 2026
**Scope:** my own application only, run against the Firebase Local Emulator Suite (Auth, Firestore,
Functions, Hosting). No third-party systems were attacked.
**Environment:** Node 22.23, Firebase CLI 15.37, Firestore emulator 1.22.0 (SHA-256 verified against
Google's published checksum), Java 21, Google Chrome 153 (headless, via Playwright).

> All numbers below are from actual test runs. Final verification was done on a **clean copy** of the
> project (fresh `npm ci` from the lockfiles): 162/162 backend, 22/22 browser, 0 audit findings. A production
> build was also checked: no source maps and no emulator code in the bundle.
> Re-run with `npm test` and `npm run test:e2e`.

## 1. Summary

| Suite | How it attacks | Tests | Result |
|---|---|---|---|
| 1. Firestore Security Rules (independent of functions) | official `@firebase/rules-unit-testing` against the real rules engine | 24 | **24 / 24 pass** |
| 2. Auth, App Check, email verification | raw HTTP calls to the functions | 16 | **16 / 16 pass** |
| 3. Normal operations + IDOR (Account B vs A) | raw HTTP to functions **and** Firestore REST API | 23 | **23 / 23 pass** |
| 4. Input validation, manipulated IDs, privilege escalation | raw HTTP, malformed bodies | 77 | **77 / 77 pass** |
| 5. Concurrency, rate-limit bypass, task cap | parallel raw HTTP bursts | 15 | **15 / 15 pass** |
| 6. CORS | real function code, production origin list | 7 | **7 / 7 pass** |
| **Backend total** (`npm test`, ~60 s of test time) | | **162** | **162 / 162 pass** |
| 7. End-to-end in a real browser (`npm run test:e2e`) | Chrome, two accounts, DevTools-style attacks, CSP | 22 | **22 / 22 pass** |
| `npm audit` (frontend + functions) | known vulnerable dependencies | — | **0 vulnerabilities** |

Security events produced by one full backend run (from the function logs), showing the logging works:
`validation_failed` 69 · `rate_limited` 22 · `ownership_denied` 11 · `task_cap_reached` 10 ·
`unauthenticated` 5 · `email_unverified` 5 · `appcheck_missing` 4.

## 2. What was tested (per attack type)

Format: **vulnerability → how it could be exploited → component → result.**

### 2.1 Broken access control / IDOR
* **Exploit:** Account B obtains (or guesses) the ID of Account A's task and calls `toggleTask`,
  `editTask`, `deleteTask`, or reads/patches/deletes the document directly with the Firestore REST API
  using B's own valid token.
* **Components:** `functions/src/tasks.js` (`withOwnedTask`), `firestore.rules`.
* **Results:**
  * B → toggle/edit/delete A's task via functions: `NOT_FOUND` each time; A's document byte-for-byte unchanged. ✅
  * Response for A's real task ID is **identical** to a random non-existent ID (no existence oracle). ✅
  * B GET / PATCH / DELETE A's document via REST: **403** each. B listing the collection: **403**. B
    querying `where uid == A`: **403**. Anonymous REST read: **403**. ✅
  * B sending `uid: A` in the request body: `INVALID_ARGUMENT`. ✅
  * B racing 5 parallel edits against A's own toggle: all 5 `NOT_FOUND`, title unchanged. ✅
  * Browser E2E: B (in Chrome, using the token from IndexedDB like DevTools would) tried GET + DELETE
    via REST (**403, 403**) and `deleteTask` (**NOT_FOUND**); A still had all 3 tasks afterwards. ✅

### 2.2 Browser writing directly to Firestore
* **Exploit:** skip the functions and write with the client SDK/REST (e.g. create a task with someone
  else's uid, mark tasks complete, reset rate-limit counters, switch off email verification).
* **Component:** `firestore.rules` (`allow create, update, delete: if false`; server-only collections).
* **Results:** rules tests: owner create/update/delete, uid change, forged-uid create, anonymous write,
  `userStats` read/write, `config/security` write/update/delete, `config/roles` create, `users/*` and
  `admins/*` → **all denied**. REST: A's own POST and PATCH → **403**. Real browser (Chrome): create,
  patch, delete, `userStats` patch, `config/security` patch → **403 ×5**, task count unchanged. ✅

### 2.3 Unauthenticated requests / authentication bypass
* **Exploit:** call functions with no token or a garbage token.
* **Results:** all 4 functions without `Authorization`: **401 UNAUTHENTICATED**; `Bearer not-a-jwt`: **401**;
  nothing changed in the database. ✅
* **Forged (fake-signature) tokens:** the emulator does **not** verify token signatures (it decodes them
  without checking, by design), so this can only be proven against Google's real servers:
  `scripts/prod-security-check.mjs` sends a forged ID token and a forged App Check token. **Status: to be
  run by the student after deployment (guide Part E).**

### 2.4 App Check enforcement
* **Exploit:** a script with a real, stolen login token calls the functions directly.
* **Component:** `functions/src/guards.js` (`REQUIRE_APP_CHECK`).
* **Results:** all 4 functions called with a valid login but **no App Check token** → rejected
  (`FAILED_PRECONDITION` "This request did not come from the verified app"), nothing created/changed;
  control call with a token → succeeds. ✅
* **Limitation:** signature verification of App Check tokens happens only in production → covered by the
  production check script (forged App Check token must be rejected).

### 2.5 Email verification (configurable)
* Required: unverified user blocked from all 4 functions (`PERMISSION_DENIED`) and from reading own tasks
  in rules. ✅  Config document deleted ⇒ still required (secure default). ✅  Non-boolean value ⇒ required. ✅
* Disabled: unverified user can create own task but still **cannot** delete someone else's (`NOT_FOUND`). ✅
* Browser: register → "Verify your email"; pressing "I've verified" without verifying is refused; after the
  emailed link, the dashboard opens. ✅

### 2.6 Manipulated task IDs / injection
Tested against `toggleTask`, `deleteTask` (18 each) and `editTask`: `../config/security`, `tasks/<id>`,
`abc/def`, empty, spaces, upper-case hex, 31 and 33 chars, `__name__`, `..`, full-width Unicode, null byte,
number, `null`, `true`, array, `{"$ne": ""}`, a 1 MB string → **all `INVALID_ARGUMENT`**, and the config
document and A's task were verified intact. ✅
`'; DROP TABLE tasks; --` is stored as harmless text (Firestore has no SQL). ✅

### 2.7 Input validation & XSS
* Titles rejected: empty, spaces only, 101 chars, 10 000 chars, number, null, object, array, control
  character, newline, right-to-left override. ✅ Exactly 100 characters incl. emoji, and Malay text: accepted. ✅
* XSS payload `<img src=x onerror="alert('xss')"><script>alert(1)</script>` is stored verbatim and, in Chrome,
  displayed as text: **no alert fired, no `<img>` element created**. ✅
* CSP: an injected inline `<script>` on the Hosting-served page **did not execute**. ✅

### 2.8 Privilege escalation via extra fields
`uid`, `completed: true`, `role: "admin"`, `admin: true`, `createdAt`, `__proto__` on `createTask`;
`completed` on `toggleTask`; `uid` on `editTask` → **all `INVALID_ARGUMENT`**; ownership unchanged. ✅
Client cannot read or write `userStats` (counters) or change `config/security` (rules). ✅

### 2.9 Concurrency and rate-limit bypass (limit = 20/min, cap = 25 in the test environment)
| Attack | Result |
|---|---|
| 21st sequential request in a minute | `RESOURCE_EXHAUSTED`; exactly 20 tasks exist ✅ |
| **Parallel burst at the boundary:** 14 used, then 12 simultaneous creates | **exactly 6 OK, 6 rate-limited**; DB count = 20 = counter ✅ |
| First-ever burst: 12 simultaneous creates from a brand-new account | 12 OK; `taskCount` = `windowCount` = documents = 12 (no lost updates) ✅ |
| Mixing toggle/edit to gain extra quota | exactly 20 succeed in total ✅ |
| Fresh random `requestId`s | exactly 20 succeed ✅ |
| Brute-forcing task IDs (25 guesses) | 20 `NOT_FOUND`, then 5 `RESOURCE_EXHAUSTED`: probes are rate-limited ✅ |
| Window reset, user isolation | limit resets after the window; one user's limit does not affect another ✅ |
| Task cap: 26th task | rejected "at most 25 tasks"; deleting frees a slot ✅ |
| Cap race: 24 tasks, then 10 simultaneous creates | **1 succeeds**, final count 25 = counter ✅ |
| 10 parallel toggles | final state = parity of successful toggles (no lost update) ✅ |
| Parallel double delete | exactly one succeeds; counter decremented once ✅ |
| Parallel edit + delete + toggle | task not resurrected; counter 0 ✅ |
| Same `requestId` sent twice in parallel | one task only ✅ |

### 2.10 Information disclosure & error handling
* Validation errors return fixed messages ("Invalid request.") without internal reason codes. ✅
* Malformed bodies (no `data`, `null`, array, string, missing/bad `requestId`) → 400, no stack trace. ✅
* Login errors are identical for wrong password and unknown email (browser test). ✅
* Normal browser use produced **zero console errors** (asserted in E2E); the only console errors were the 7
  deliberately-blocked attack requests (5× 403, 2× wrong-password 400).

### 2.11 Security headers & CORS
* Hosting emulator serves CSP (with `frame-ancestors 'none'`, no inline scripts), HSTS, X-Frame-Options,
  nosniff, Referrer-Policy, Permissions-Policy, COOP. ✅
* CORS: allowed origins receive `Access-Control-Allow-Origin`; `https://evil.example.com`,
  `https://my-app.web.app.evil.com`, `http://` variant, `null`, and `localhost` (in the production config)
  do **not**. ✅

## 3. Vulnerabilities and defects found during testing, and their fixes

| # | Finding | Severity | Component | Fix | Retest |
|---|---|---|---|---|---|
| F1 | `ALLOWED_ORIGINS` was written as a comma list; Firebase list parameters must be JSON. The functions **failed closed** (blocked every website), so the deployed app would have been unusable from the browser. | Medium (availability) | `functions/.env.*` | JSON list format; comment + guide warning | CORS suite 7/7 ✅ |
| F2 | First write of a user's rate-limit counter used `set(merge)`. Under a parallel first-ever burst, concurrent transactions could in principle overwrite each other's counter (lost updates ⇒ limit bypass). Not reproduced in the emulator, but the pattern is unsafe. | Medium (business logic) | `functions/src/tasks.js` | Counter created with `create()` (only one racer can win) + transaction re-run on `ALREADY_EXISTS` | fresh-account burst: counters exact (12/12/12) ✅ |
| F3 | My own test harness counted HTTP 500 responses (emulator overload) as "OK", which first looked like a rate-limit bypass (28/28). Investigation showed only 1 of 28 actually succeeded. | Test defect | `tests/05-...` | Only HTTP 200 counts as success; emulator connection resets reported separately; DB invariants always checked | ✅ |
| F4 | Invalid JSON body returns an HTML page with a stack trace **in the emulator**. The trace is from firebase-tools' own body parser (emulator tooling), not app code. | Low (emulator only) | emulator | Production behaviour checked by `prod-security-check.mjs` ("Malformed JSON returns an error without a stack trace") | to be run after deploy |
| F5 | UI: mobile logo lost its colour (duplicate SVG id); verify-email card off-centre on desktop | Cosmetic | `Icons.jsx`, CSS | `useId()`; single-card layout | screenshots ✅ |

## 4. What could not be tested locally (and how it is covered)

| Item | Why not locally | Coverage |
|---|---|---|
| Forged ID-token signature rejection | emulator skips signature verification | `npm run check:prod` |
| Forged App Check token rejection | same | `npm run check:prod` |
| Firestore App Check enforcement | console setting on the real project | guide D1–D2 + `check:prod` |
| HTTPS redirect, real Hosting headers | emulator serves HTTP | `check:prod` |
| Email enumeration protection, password policy | console settings | `check:prod` (enumeration); policy: try a weak password on the live site |
| CORS on real infrastructure | emulator forces permissive CORS | in-process test (suite 6) + `check:prod` |
| Very large bursts (60+ parallel) | emulator runs one ~150 MB process per concurrent request; 60 at once exhausted the 8 GB test machine | boundary tests with 12 parallel requests; correctness relies on Firestore transactions, which serialise per document in production too |

## 5. How to reproduce
```bash
npm install && npm --prefix functions install
npm test            # 162 backend tests
npm run test:e2e    # 22 browser tests (Chrome)
npm run audit
# after deployment:
npm run check:prod  # see MANUAL-SETUP-GUIDE Part E
```

## 6. Remaining limitations / residual risks
1. **Per-user, not per-person limits.** Someone can register many accounts, each with its own quota.
   Mitigated by App Check (no scripted calls), Firebase Auth's built-in sign-up/sign-in throttling, email
   verification, and `maxInstances: 5`; not eliminated.
2. **Fixed-window rate limit** allows up to ~2× the limit in a short span across a window boundary
   (e.g. 30 at 0:59 + 30 at 1:00). Acceptable for this app.
3. **Firestore reads are not rate-limited by code.** A user can only read their own ≤100 tasks, and reads are
   cheap; App Check enforcement on Firestore blocks scripted reads.
4. **Failed logins are not in our logs.** Firebase Auth throttles them, but logging them needs the paid
   Identity Platform upgrade.
5. **App Check is not absolute.** A user operating the real site in a real browser passes App Check, but
   can then only act on their **own** data; all other checks still apply.
6. **`style-src 'unsafe-inline'`** is allowed because reCAPTCHA injects inline styles. Scripts remain strict.
7. **Budget alerts/spend caps are not hard limits** (see guide Part B).
8. **Production-only checks** in section 4 are pending until the student deploys and runs `check:prod`.

Passing these tests shows the controls above work as designed; it does not prove the application is free
of every possible vulnerability.
