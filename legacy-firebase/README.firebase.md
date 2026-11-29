# Student Task Web App

**SSE3308 – Web Application Development** · React + Firebase Authentication + Cloud Firestore + Cloud Functions

A secure, serverless task manager. Students register, log in, and manage **only their own** tasks.
Every write goes through server-side Cloud Functions; the browser can only *read* its own data.

| Rubric component | Where it is implemented |
|---|---|
| Firebase Authentication (register, login, logout) – 2 | `src/pages/Login.jsx`, `src/App.jsx`, `src/components/Layout.jsx` (+ email verification, password reset) |
| Firestore (task data, real-time display) – 2 | `src/hooks/useTasks.js` (`onSnapshot`), `firestore.rules`, `firestore.indexes.json` |
| Cloud Functions (create, toggle, delete) – 3 | `functions/src/index.js`, `functions/src/tasks.js` (+ `editTask`) |
| Security (auth + ownership checks) – 2 | `functions/src/guards.js`, `functions/src/validation.js`, `functions/src/tasks.js`, `firestore.rules` |
| Working demo + explanation – 1 | `docs/DEMO-GUIDE.md` |

---

## 1. How the pieces work together

```
            ┌─────────────────────── Browser (React) ───────────────────────┐
            │ Login / Register / Verify email   Dashboard / Tasks / Profile │
            └──────┬───────────────────────┬────────────────────────┬───────┘
                   │ 1. sign in            │ 2. READ own tasks      │ 3. WRITE (create/toggle/edit/delete)
                   ▼                       ▼  (real-time listener)  ▼  callable function + ID token + App Check token
         Firebase Authentication     Cloud Firestore  ◄──────── Cloud Functions (Admin SDK)
         "Who is the user?"          "Where is data?"           "Where are the rules enforced?"
         issues signed ID token      Security Rules:            checks: App Check → signed in →
         (uid, email_verified)       read only own tasks,       email verified → input valid →
                                     NO client writes           rate limit → owner? → write
```

* **Authentication** answers *who* you are and gives the browser a signed token containing your `uid`.
* **Firestore** stores the tasks. Its **Security Rules** let a browser read *only* documents whose `uid` equals the
  signed-in user's `uid`, and reject **every** direct write.
* **Cloud Functions** are the only way to change data. They run on Google's servers with the Admin SDK, which
  *bypasses* Security Rules, so each function re-checks identity, input and ownership itself.

## 2. Project structure

```
student-task-system/
├── src/                      React frontend
│   ├── firebase.js           Firebase init (emulator vs production, App Check)
│   ├── App.jsx               Auth state → Login / Verify email / app pages
│   ├── pages/                Login, VerifyEmail, Dashboard, TasksPage, Profile
│   ├── components/           Layout (sidebar + mobile nav), TaskList/Item, AddTaskForm, StatCards, dialogs, toasts
│   ├── hooks/                useTasks (real-time list), useSecurityConfig
│   └── lib/                  api.js (callable functions), errors.js (safe error messages)
├── functions/                Cloud Functions (Node 22)
│   ├── src/index.js          createTask, toggleTask, editTask, deleteTask
│   ├── src/guards.js         App Check / auth / email-verification checks + security logging
│   ├── src/validation.js     strict server-side input validation
│   ├── src/tasks.js          transactions: rate limit, task cap, ownership, writes
│   ├── src/config.js         settings (secure defaults)
│   ├── .env.demo-student-task  local development settings
│   ├── .env.demo-test        automated-test settings
│   └── .env.example          production template
├── firestore.rules           Security Rules
├── firestore.indexes.json    index for "my tasks, newest first"
├── firebase.json             emulators, hosting + security headers (CSP etc.)
├── tests/                    162 automated backend/security tests (emulators)
├── scripts/                  e2e browser test, production security check, helpers
└── docs/                     setup guide, security docs, test report, demo guide
```

## 3. Three separate environments

| | Local development | Automated tests | Production |
|---|---|---|---|
| Firebase project | `demo-student-task` (emulator-only, cannot touch real resources) | `demo-test` (emulator-only) | your real project |
| Frontend settings | `.env.emulator` | `.env.emulator` | `.env.production.local` (you create it) |
| Functions settings | `functions/.env.demo-student-task` | `functions/.env.demo-test` | `functions/.env.<your-project-id>` |
| App Check | off (cannot run locally) | **required** | **required** |
| Billing needed | no | no | yes (Blaze, for Cloud Functions) |

The production build **refuses to run** if it is still pointed at a `demo-` project or is missing the App Check key.

## 4. Run it locally (no Firebase account, no billing)

**Requirements:** Node.js 22 LTS, Java 21+ (for the Firestore emulator), Firebase CLI (`npm install -g firebase-tools`).

```bash
npm install
npm --prefix functions install

# Terminal 1: start the emulators (Auth, Firestore, Functions, Hosting)
npm run emulators

# Terminal 2: start the React dev server
npm run dev          # open http://localhost:5173
```

* Registering sends a verification "email". In the emulator, **the link is printed in Terminal 1**: open it,
  then click *I've verified my email*.
* To switch the email-verification requirement off for a quick local demo: `npm run emu:verification -- off`
  (and `-- on` to restore).

## 5. Tests

```bash
npm test             # 162 security + functional tests against the emulators (~3-4 minutes)
npm run test:e2e     # 22 real-browser tests (needs Google Chrome; set CHROME_PATH if not found)
npm run audit        # dependency vulnerability check
```

After deploying, run the production checks (forged tokens, App Check, headers, CORS) against your own project:
`npm run check:prod` (see `docs/MANUAL-SETUP-GUIDE.md`, Part E).

Results and explanations: **`docs/SECURITY-TEST-REPORT.md`**.

## 6. Deploy

Follow **`docs/MANUAL-SETUP-GUIDE.md`** step by step. In short, after the console setup:

```bash
firebase login
firebase use --add            # pick your project, alias: prod
npm run deploy                # builds, then deploys rules, indexes, functions and hosting
```

## 7. Documentation

| File | What it is |
|---|---|
| `docs/MANUAL-SETUP-GUIDE.md` | Beginner step-by-step console setup, costs & billing risks, deployment |
| `docs/SECURITY.md` | Every security control, why it exists, where it is in the code (OWASP Top 10 mapping) |
| `docs/SECURITY-TEST-REPORT.md` | What was attacked, how, actual results, bugs found and fixed, limitations |
| `docs/DEMO-GUIDE.md` | Script for the assessment demo (two accounts + live attack attempts) |

## 8. Security contact points in the code

There are **no secrets** in this repository. The Firebase web config is public by design and identifies the
project only. Never add a service-account key (`*-adminsdk-*.json`) to this project; `.gitignore` blocks it.
