# Security Implementation

This document explains **every security control**, **why** it exists and **where** it lives in the code.
Each control listed here is covered by an automated test (see `SECURITY-TEST-REPORT.md`); nothing here
exists "for appearance only".

## 1. Threat model (what we defend against)

The lecturer (or any attacker) may:
* use the app normally with **two accounts** and try to see or change the other account's tasks;
* open **DevTools**, read the Firebase config and their own login token, and call Firestore or the
  Cloud Functions **directly** (curl/Postman/scripts), skipping the React UI completely;
* send **malformed or malicious input** (huge strings, HTML/JS, path tricks, extra fields like `uid`/`role`);
* fire **many requests in parallel** to race past limits;
* try to read **error messages**, stack traces or configuration for useful information;
* embed the site in another page (clickjacking) or try injected scripts (XSS).

Design principle: **the browser is untrusted.** Everything the UI checks is checked again on the server.

## 2. Defence layers

```
Request ─► [1] App Check token present? ─► [2] Signed-in (verified ID token)? ─► [3] Email verified (if required)?
        ─► [4] Exact request shape + type/length/format validation ─► [5] Transaction: rate limit
        ─► [6] Ownership check (uid on the task == caller's uid) ─► [7] Task cap ─► write ─► [8] security log
Reads  ─► Firestore Security Rules: signed in + email ok + resource.uid == auth.uid ; all client writes denied
Browser ─► CSP + security headers (Hosting), React output escaping, CORS allow-list
```

## 3. OWASP Top 10 mapping

### A01 Broken Access Control / IDOR / privilege escalation
| Control | Where |
|---|---|
| Caller identity taken **only** from the verified token `request.auth.uid`; any `uid` in the request body is rejected | `functions/src/guards.js` (`requireCaller`), `validation.js` (`requireShape`) |
| Every toggle/edit/delete reads the task **inside a transaction** and checks `task.uid === caller uid` | `functions/src/tasks.js` (`withOwnedTask`) |
| Someone else's task returns exactly the same `NOT_FOUND` as a non-existent one (no ID oracle) | `tasks.js` |
| Failed ownership attempts are logged (`security.ownership_denied`) **and** count against the caller's rate limit (no brute-forcing IDs) | `tasks.js` |
| Task IDs are server-generated (32 hex chars of a SHA-256 including the uid); any other format is rejected | `tasks.js` (`taskIdFor`), `validation.js` |
| Firestore Rules: read only own tasks; queries without `where uid == me` are rejected; **all client writes denied** | `firestore.rules` |
| Server-only collections (`userStats`, `config` writes, anything unknown) are closed to clients | `firestore.rules` |
| No roles/admin features exist, so there is nothing to escalate to; fields like `role`, `admin`, `completed`, `createdAt` cannot be supplied by the client | `validation.js` |

### A02 Cryptographic failures / sensitive data exposure
* Passwords are handled entirely by Firebase Authentication (salted, hashed with a modified scrypt); the app
  never sees or stores them.
* No secrets exist in the code. The Firebase web config is public by design. No service-account keys;
  `.gitignore` blocks `*-adminsdk-*.json` and production env files.
* Hosting forces HTTPS (HSTS header).
* API responses contain only the user's own task fields. Logs contain uid, function name, task ID and IP,
  **never** tokens, passwords or task titles.

### A03 Injection
* Firestore has no SQL; all database access uses the SDK with parameters (no string-built queries).
* Strict validation: exact key set; `title` must be a string, 1–100 characters after trimming, no control
  characters, no bidirectional-override characters (used for visual spoofing), max raw length checked first.
* `taskId` must match `^[a-f0-9]{32}$`: blocks `../config/security`, `tasks/x`, operator objects like
  `{"$ne": ""}`, arrays, numbers, 1 MB strings.
* No `eval`, no shell commands, no file system access, no file uploads.

### A04 Insecure design / business logic
* Writes are only possible through functions (Rules deny direct writes), so business rules can't be skipped.
* New tasks always start `completed: false`; toggle flips server-side state (client can't set an arbitrary value).
* **Duplicate-submit protection:** `createTask` requires a client `requestId` (UUID); the task ID is derived
  from it, so retries/double-clicks never create duplicates.
* **Rate limit:** 30 writes per user per minute (fixed window).
* **Task cap:** 100 tasks per user (prevents database flooding / cost abuse).
* Both counters live in `userStats/{uid}` and are updated **in the same transaction** as the task write, so
  parallel requests are serialised. If the counter document doesn't exist yet it is written with
  `create()` (not `set()`), so a first-ever burst cannot race past the limit; losing transactions retry.

### A05 Security misconfiguration
| Header / setting | Value / purpose |
|---|---|
| `Content-Security-Policy` | `default-src 'self'`; scripts only from self + Google reCAPTCHA; **no `unsafe-inline` scripts**; `frame-ancestors 'none'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'` |
| `X-Frame-Options: DENY` | anti-clickjacking (older browsers) |
| `Strict-Transport-Security` | HTTPS only for a year |
| `X-Content-Type-Options: nosniff` | no MIME sniffing |
| `Referrer-Policy: strict-origin-when-cross-origin` | limits URL leakage |
| `Permissions-Policy` | camera/mic/geolocation/payment/usb disabled |
| `Cross-Origin-Opener-Policy: same-origin` | isolates the browsing context |
| CORS allow-list | functions accept browser calls only from your Hosting domains; malformed list ⇒ fail closed |
| Production build guard | `vite.config.js` refuses to build with emulator/demo settings or without the App Check key; no source maps |
| `maxInstances: 5`, `timeoutSeconds: 15`, `256MiB` | limits blast radius and cost of abuse |
| Secure defaults | every setting in `functions/src/config.js` defaults to the safe value (App Check required, verification required if config missing) |

### A06 Vulnerable components
`npm audit` reports **0 vulnerabilities** in both packages (24 Nov 2026). A transitive `@grpc/grpc-js`
advisory pulled in by the Firebase SDK was resolved with an `overrides` entry in `package.json`;
`firebase-admin` was upgraded to v14 to remove a `uuid` advisory. Re-run `npm run audit` before submission.

### A07 Identification & authentication failures
* Firebase Authentication (email/password) with a server-enforced **password policy** (console, guide A3).
* **Brute force:** Firebase Auth throttles repeated failed sign-ins (`auth/too-many-requests`); the UI shows
  a neutral message.
* **Account enumeration:** UI uses the same message for "no such user" and "wrong password"; password reset
  always says "if an account exists..."; Email Enumeration Protection enabled in the console.
* **Configurable email verification**, enforced in **both** Security Rules and Functions (not just the UI).
* Sessions: Firebase ID tokens are short-lived (1 hour) and signed by Google; functions verify the signature
  on every call. Logout clears the local session.

### A08 Software & data integrity
* **App Check (reCAPTCHA Enterprise):** functions reject calls without an App Check token
  (`REQUIRE_APP_CHECK=true`); Firestore enforcement is switched on in the console (guide D2). This blocks
  scripts that steal a login token and call the backend directly.

### A09 Logging & monitoring
Structured `security.*` events (Cloud Logging): `unauthenticated`, `appcheck_missing`, `email_unverified`,
`validation_failed` (with an internal reason code), `ownership_denied`, `rate_limited`, `task_cap_reached`;
plus `unhandled_error` and `tx.failed` for unexpected failures. Query in guide "Where to see security logs".

### A10 SSRF
Not applicable: the server never fetches user-supplied URLs.

### XSS (cross-site scripting)
* React escapes all text; there is **no** `dangerouslySetInnerHTML` anywhere.
* Titles like `<img src=x onerror=alert(1)>` are stored as plain text and rendered as text (tested in a
  real browser).
* CSP blocks inline/injected scripts even if an injection point were introduced later (tested).

### CSRF
Not applicable by design: authentication uses an ID token sent in the `Authorization` header by the
Firebase SDK, **not cookies**. A malicious site cannot make the victim's browser attach that token, and the
CORS allow-list rejects other origins. There are no cookie-authenticated endpoints.

### File uploads, directory traversal, misconfigured storage
The app has **no file uploads** and does not use Cloud Storage (deliberately, to remove that attack
surface). Path tricks in task IDs are rejected by the ID format check.

## 4. Why both Rules **and** Function checks?
Firestore Security Rules protect **direct client access**. Cloud Functions use the **Admin SDK, which
bypasses Rules**. So:
* Rules alone would not protect the functions' writes → the functions check auth/ownership themselves.
* Function checks alone would not protect direct reads → Rules restrict reads and forbid client writes.
Each layer is tested independently (Rules suite vs. raw-HTTP function suites).

## 5. Known limitations (honest list)
See `SECURITY-TEST-REPORT.md` section 6.
