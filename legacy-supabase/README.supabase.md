# Student Task Web App

**SSE3308 – Web Application Development** · React + Vite · Supabase (Auth, PostgreSQL, Realtime, Edge Functions) · Vercel

A secure, serverless task manager. Students register, log in, and manage **only their own** tasks.
Every write goes through server-side Edge Functions; the browser can only *read* its own data.

> Migrated from Firebase (Auth / Firestore / Cloud Functions / Hosting) to Supabase + Vercel because
> Firebase's Blaze plan requires a payment method. The UI and features are unchanged. The original
> Firebase implementation is kept for reference in [`legacy-firebase/`](legacy-firebase/).

| Assignment requirement | Where it is implemented |
|---|---|
| Authentication: register, login, logout (+ email verification, password reset) | `src/pages/Login.jsx`, `src/App.jsx`, `src/pages/VerifyEmail.jsx`, `src/pages/ResetPassword.jsx`, `src/components/Layout.jsx` |
| Each user can only access their own tasks | RLS policy in `supabase/migrations/20261129000000_secure_tasks.sql`; ownership filters in `supabase/functions/_shared/supabase-deps.ts` |
| Real-time task display | `src/hooks/useTasks.js` (Supabase Realtime `postgres_changes`) |
| Server-side task operations | `supabase/functions/{create,toggle,edit,delete}-task` |
| Authentication + ownership validation | `supabase/functions/_shared/handler.ts`, `validation.ts` |
| Tests | `tests/edge-functions.test.mjs` (33 tests: auth, IDOR, validation, rate limit, CORS) |

---

## 1. How the pieces work together

```
          ┌──────────────────── Browser (React, hosted on Vercel) ───────────────────┐
          │ Login / Register / Verify / Reset password    Dashboard / Tasks / Profile │
          └─────┬─────────────────────────┬─────────────────────────────┬────────────┘
                │ 1. sign in              │ 2. READ own tasks           │ 3. WRITE (create/toggle/edit/delete)
                ▼                         ▼  + Realtime subscription    ▼  POST + user's access token
        Supabase Auth              PostgreSQL (public.tasks)  ◄──── Edge Functions (Deno)
        "Who is the user?"         RLS: SELECT only own rows;       verify token → email confirmed →
        issues access token        NO insert/update/delete          validate input → rate limit →
        (user id, email)           for browser roles                 write WHERE user_id = verified id
```

* **Supabase Auth** says *who* you are and gives the browser a signed access token.
* **PostgreSQL + Row Level Security** stores tasks. The browser (role `authenticated`) may only
  `SELECT` rows where `user_id = auth.uid()`. Direct inserts/updates/deletes are refused by table grants.
* **Edge Functions** are the only way to change data. They use the service-role key (available only
  on Supabase's servers), so each function verifies the caller's token, validates every input, and
  filters every query by the **verified** user id. Client-supplied user ids are rejected.
* **Realtime** pushes changes to the open browser tabs, so the list updates instantly.

### Security checklist

| Control | Implementation |
|---|---|
| Authentication | Every function calls `auth.getUser(token)`; missing/invalid token → `401` |
| Email verification | Supabase "Confirm email" + functions reject unconfirmed users (`403`) |
| Ownership / IDOR | Every query has `.eq("user_id", verifiedUserId)`; other users' tasks → `404 Task not found.` (same as non-existent) |
| Input validation | Exact body keys only (no `user_id`, `completed` smuggling), title 1–100 chars, NFC-normalised, control & bidi characters blocked, UUID formats, JSON only, 4 KB body limit |
| Duplicate submits | Task id = hash(user id, request id), so retries never duplicate a task |
| Abuse limits | 30 writes/min per user (`consume_task_rate_limit`), max 100 tasks per user (DB trigger) |
| Defence in depth | DB `CHECK` on title length, RLS stays enabled, browser has no write grants |
| Secrets | Service-role key only exists inside Edge Functions. `vite.config.js` **refuses to build** if a secret/service-role key is in any `VITE_*` variable |
| Error handling | Users only see messages written by us; internal errors are logged server-side and return a generic message |
| Hosting | `vercel.json` sets CSP, HSTS, X-Frame-Options, nosniff, Referrer/Permissions policies |

## 2. Project structure

```
student-task-system/
├── src/                          React frontend (UI unchanged from the Firebase version)
│   ├── supabase.js               Supabase client (publishable key only)
│   ├── App.jsx                   Auth state → Login / Verify email / Reset password / app pages
│   ├── pages/                    Login, VerifyEmail, ResetPassword, Dashboard, TasksPage, Profile
│   ├── components/               Layout (sidebar + mobile nav), TaskList/Item, AddTaskForm, StatCards, dialogs, toasts
│   ├── hooks/useTasks.js         Real-time task list (query + Realtime)
│   └── lib/                      api.js (calls Edge Functions), errors.js (safe messages), password.js
├── supabase/
│   ├── config.toml               Supabase CLI config (function settings)
│   ├── migrations/…secure_tasks.sql   RLS, grants, constraints, task cap, rate limiting (run once)
│   └── functions/
│       ├── create-task/ toggle-task/ edit-task/ delete-task/   one Edge Function each
│       └── _shared/              handler.ts (security pipeline), validation.ts, supabase-deps.ts
├── tests/edge-functions.test.mjs Unit tests for the Edge Function logic
├── vercel.json                   Vercel build, SPA routing, security headers
├── .env.example                  Required frontend variables (copy to .env.local)
└── legacy-firebase/              Original Firebase implementation (reference only, not built)
```

Task fields (Supabase schema): `id`, `user_id`, `title`, `completed`, `created_at`, `updated_at`.

---

## 3. Setup (one time)

Requirements: Node.js **22.18+** (24 recommended), a Supabase project, a Vercel account (free).

### 3.1 Install and configure the frontend

```bash
npm install
cp .env.example .env.local      # Windows PowerShell: Copy-Item .env.example .env.local
```

Fill `.env.local` with values from **Supabase Dashboard → Project Settings → API Keys / Data API**:

| Variable | Value |
|---|---|
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | the **publishable** key (`sb_publishable_…`) |

> The file must be named exactly `.env.local` (no space). Never put the secret/service-role key here.

### 3.2 Secure the database (SQL Editor)

Supabase Dashboard → **SQL Editor** → New query → paste the whole file
[`supabase/migrations/20261129000000_secure_tasks.sql`](supabase/migrations/20261129000000_secure_tasks.sql) → **Run**.

It is safe to run more than once. It replaces the tasks policies with a single *select-own-rows* policy,
removes browser write access, and adds constraints, the task cap and the rate-limit function.

### 3.3 Configure Supabase Auth

Dashboard → **Authentication**:

1. **Sign In / Providers → Email**: enabled, **Confirm email = ON**.
2. **URL Configuration**:
   * *Site URL*: your Vercel URL, e.g. `https://student-task-system.vercel.app`
     (use `http://localhost:5173` until you deploy).
   * *Redirect URLs*: add `http://localhost:5173/**` and `https://<your-vercel-domain>/**`.
3. (Recommended) **Policies / Password**: minimum length 8, require lower-case, upper-case and digits.

### 3.4 Deploy the Edge Functions

```bash
npm run supabase:login                         # opens browser to authorise the CLI
npm run supabase:link -- --project-ref <project-ref>
npm run functions:deploy                       # deploys all 4 functions (no Docker needed)
```

Then set the allowed browser origins (CORS) for the functions:

```bash
npx supabase secrets set ALLOWED_ORIGINS="http://localhost:5173,https://<your-vercel-domain>"
```

Optional secrets: `RATE_LIMIT_PER_MINUTE` (default 30), `MAX_TASKS_PER_USER` (default 100).
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically by Supabase; never set them in the frontend.

## 4. Run locally

```bash
npm run dev            # http://localhost:5173
npm test               # Edge Function unit tests (no network needed)
npm run check:functions  # type-check the Edge Functions with Deno
npm run build          # production build into dist/
```

## 5. Deploy the frontend to Vercel

1. Push this folder to a GitHub repository (`.env.local` is git-ignored).
2. Vercel → **Add New → Project** → import the repository.
   Framework preset **Vite** is detected (build `npm run build`, output `dist`, from `vercel.json`).
3. **Environment Variables** (Production + Preview): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
4. **Deploy**. Then:
   * add the Vercel URL to Supabase **Auth → URL Configuration** (Site URL + Redirect URLs), and
   * add it to the functions' `ALLOWED_ORIGINS` secret (step 3.4).

CLI alternative: `npx vercel` (preview) / `npx vercel --prod`.

## 6. Demo script

1. Register with a real email → "Account created. Check your email…" → click the link → log in.
2. Dashboard: add tasks; stat cards update. Toggle, edit (pencil), delete (confirmation dialog). Toasts confirm each action.
3. Open the app in a second tab/device: changes appear instantly (Realtime).
4. Tasks page: All / Pending / Completed filters. Profile page: account details, password reset email, logout.
5. Security: log in as a second user; they see none of the first user's tasks. In Supabase Dashboard →
   Edge Functions → Logs you can see rejected requests (`security.*` events). `npm test` shows the IDOR,
   validation and rate-limit tests passing.

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| "Missing VITE_SUPABASE_URL…" | `.env.local` missing or misnamed (must be `.env.local`, no space) |
| "Service unavailable…" when adding a task | Functions not deployed (3.4) or browser origin not in `ALLOWED_ORIGINS` |
| "Something went wrong" on every write | SQL in 3.2 not run (`consume_task_rate_limit` missing). Check Edge Function logs |
| Email links open `localhost:3000` | Set Site URL / Redirect URLs (3.3) |
| Unable to load tasks | Check the RLS select policy exists and the user is logged in |
