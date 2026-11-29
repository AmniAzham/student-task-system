# Manual Setup & Deployment Guide (beginner-friendly)

This guide lists **everything you must do yourself** in the Firebase / Google Cloud consoles and on your
computer. All the code is already written; nothing here asks you to edit code, only settings files.

The steps are ordered so that **everything free is done first**. You only reach the billing step (Part C)
after the whole app is configured and half-deployed, and Part B explains the costs and risks **before** you
are asked to upgrade.

> **Legend**
> 🧑 = **you** do this (console click or command)  ·  🤖 = already done in the code  ·  ⚠️ = security-critical

---

## Who does what (summary)

| Item | Who | Security-critical? | Cost |
|---|---|---|---|
| Server-side checks (auth, ownership, validation, rate limit, cap) | 🤖 code | ⚠️ yes | — |
| Security Rules, indexes, security headers, CSP, CORS list | 🤖 code (you deploy) | ⚠️ yes | free |
| Create Firebase project, register web app | 🧑 | no | free |
| Enable Email/Password sign-in + password policy + enumeration protection | 🧑 | ⚠️ yes | free |
| Create Firestore database (region) | 🧑 | no | free tier |
| Create `config/security` document (email verification switch) | 🧑 | ⚠️ yes | free |
| Create reCAPTCHA Enterprise key + register App Check | 🧑 | ⚠️ yes | free up to 10k/month |
| Restrict the browser API key to your domains | 🧑 | recommended | free |
| Fill in `.env.production.local` and `functions/.env.<project-id>` | 🧑 | ⚠️ yes | — |
| Deploy rules + hosting | 🧑 command | ⚠️ yes | free tier |
| **Upgrade to Blaze** (needed only for Cloud Functions) | 🧑 | no (billing does **not** add security) | pay-as-you-go |
| Budget alert + Cloud Functions spend cap | 🧑 | cost safety | free |
| Deploy functions | 🧑 command | ⚠️ yes | free tier |
| Enforce App Check on Firestore | 🧑 | ⚠️ yes | free |
| Run production security check | 🧑 command | verification | free |

---

## Part 0 — Prepare your computer (Windows) 🧑

1. **Node.js 22 LTS**: download from <https://nodejs.org> → "LTS" → install with default options.
   Check in **PowerShell**: `node -v` → should print `v22.x.x`.
2. **Java 21 or newer** (only for the local emulators): install "Temurin 21 LTS" from <https://adoptium.net>.
   Tick "Set JAVA_HOME" during install. Check: `java -version`.
3. **Firebase CLI**: `npm install -g firebase-tools`, then `firebase --version` (should be 14 or newer).
4. **Project dependencies** (inside the project folder):
   ```powershell
   npm install
   npm --prefix functions install
   ```
5. (Optional but recommended) run the local version first: see README section 4, and run `npm test`.

---

## Part A — Free configuration (Spark plan, no card needed)

### A1. Create the Firebase project 🧑
1. Open <https://console.firebase.google.com> → **Create a project**.
2. Name it, e.g. `student-task-azham`. Firebase shows the **Project ID** under the name (it must be globally
   unique, so it may add numbers). **Write the Project ID down**; you will use it many times.
3. Google Analytics: **off** (not needed). Click **Create project**.

### A2. Register the web app 🧑
1. In **Project Overview**, click the **Web** icon `</>`.
2. Nickname: `student-task-web`. **Do not** tick "Also set up Firebase Hosting" (we configure it ourselves).
3. Click **Register app**. You will see a `firebaseConfig = { apiKey: ..., authDomain: ..., ... }` block.
4. In the project folder, copy `.env.production.example` to a new file named **`.env.production.local`** and
   copy each value across:

   | firebaseConfig field | goes into |
   |---|---|
   | `apiKey` | `VITE_FIREBASE_API_KEY` |
   | `authDomain` | `VITE_FIREBASE_AUTH_DOMAIN` |
   | `projectId` | `VITE_FIREBASE_PROJECT_ID` |
   | `storageBucket` | `VITE_FIREBASE_STORAGE_BUCKET` |
   | `messagingSenderId` | `VITE_FIREBASE_MESSAGING_SENDER_ID` |
   | `appId` | `VITE_FIREBASE_APP_ID` |

> **Is the apiKey a secret?** No. The Firebase web config is shipped to every visitor's browser by design. It
> only *identifies* your project. Security comes from Authentication, Security Rules, App Check and the
> server checks in Cloud Functions. (Your lecturer may point at it; see `docs/DEMO-GUIDE.md` for the answer.)
> `.env.production.local` is still git-ignored so project-specific settings are not committed.

### A3. Authentication ⚠️ 🧑
1. **Build → Authentication → Get started**.
2. **Sign-in method** tab → **Email/Password** → enable the first switch (*Email/Password*). Leave
   *Email link (passwordless)* **off** → **Save**.
3. **Settings** tab → **User actions**: make sure **Email enumeration protection** is **enabled**
   (it is on by default for new projects). This stops attackers learning which emails have accounts.
4. **Settings** tab → **Password policy**: turn enforcement **on** with mode **Require**, and tick
   *uppercase*, *lowercase*, *numeric*, minimum length **8**. → **Save**.
   (The app shows the same rules on the register form; this console setting is what actually enforces them.)
5. **Settings** tab → **Authorized domains**: you should see `localhost`, `<project-id>.firebaseapp.com`
   and `<project-id>.web.app`. Leave as is for now (see Part D3).

### A4. Firestore database 🧑
1. **Build → Firestore Database → Create database**.
2. Edition: **Standard**. Database ID: leave `(default)`.
3. Location: **`asia-southeast1` (Singapore)**. ⚠️ The location **cannot be changed later**.
4. Rules: choose **Start in production mode** (everything denied). Our real rules are deployed in A9.

### A5. The email-verification switch ⚠️ 🧑
The app reads one document to decide whether users must verify their email.
1. **Firestore Database → Data → + Start collection**.
2. Collection ID: `config` → **Next**.
3. Document ID: `security` (type it; do not use Auto-ID).
4. Add field: name `requireEmailVerification`, type **boolean**, value **true** → **Save**.

If this document is missing or the value is not exactly `false`, verification is **required** (safe default).
How it affects the demo, and how to switch it off: **Part F**.

### A6. App Check with reCAPTCHA Enterprise ⚠️ 🧑
App Check proves that requests come from **your** web app, not from a script. The functions reject any call
without a valid App Check token (🤖 `REQUIRE_APP_CHECK=true`).

1. Create the reCAPTCHA key: open <https://console.cloud.google.com/security/recaptcha> (make sure your
   Firebase project is selected at the top). If asked, **Enable** the reCAPTCHA Enterprise API.
2. **+ Create key** → Display name `student-task-web` → Application type **Web** →
   Domains: add `<project-id>.web.app` and `<project-id>.firebaseapp.com` → leave "Use checkbox challenge"
   **off** → **Create key**. Copy the **key ID** (a long string).
3. In `.env.production.local`, set `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY=<that key ID>`.
4. Firebase console → **Build → App Check → Apps** → your web app → **reCAPTCHA Enterprise** → paste the
   same key ID → **Save**.
5. **Do not click "Enforce" yet.** That is done in Part D after you confirm the app works.

Cost: reCAPTCHA is free for the first 10,000 assessments per month (shared across your Google Cloud
organization). A class demo uses a tiny fraction of that.

### A7. Restrict the browser API key (recommended) 🧑
1. <https://console.cloud.google.com/apis/credentials> → under **API Keys** click
   **Browser key (auto created by Firebase)**.
2. **Application restrictions** → **Websites** → **Add**:
   `https://<project-id>.web.app/*` and `https://<project-id>.firebaseapp.com/*` → **Save**.
3. Local development is not affected (it uses the emulators and a fake key).

This stops other websites from using your key. It is *defence in depth*; the real protection is still
auth + rules + App Check + server checks.

### A8. Production settings for the functions ⚠️ 🧑
1. Copy `functions/.env.example` to **`functions/.env.<project-id>`** (example:
   `functions/.env.student-task-azham`).
2. Edit the `ALLOWED_ORIGINS` line with your project ID. It **must keep the JSON list format**:
   ```
   ALLOWED_ORIGINS=["https://student-task-azham.web.app","https://student-task-azham.firebaseapp.com"]
   ```
   (If this line is malformed, the functions fail safe and block every website, including yours.)
3. Leave `REQUIRE_APP_CHECK=true`.

### A9. Connect the CLI and deploy the FREE parts 🧑
```powershell
firebase login                      # opens the browser; sign in with the same Google account
firebase use --add                  # choose your project; when asked for an alias type:  prod
npm run build                       # production build (it stops with a clear message if a setting is missing)
firebase deploy --only firestore,hosting --project prod
```
Open `https://<project-id>.web.app`. You can register, verify your email (a real email arrives; check spam)
and log in. **Adding tasks will fail** with an error at this point; that is expected, because the Cloud
Functions are not deployed yet. Everything so far has cost nothing.

---

## Part B — Costs and billing risks (read BEFORE upgrading) 🧑

### Why billing is needed at all
Cloud Functions can only be deployed on the **Blaze (pay-as-you-go)** plan, which requires linking a
billing account (credit/debit card). Firestore, Authentication, Hosting and App Check work on the free plan.

**Upgrading to Blaze does not make the app more secure.** It only unlocks Cloud Functions. All security
comes from the code and the settings in Parts A and D.

### What is free on Blaze (Firebase pricing page, checked 24 Nov 2026)
| Service | No-cost amount on Blaze | What this app uses for a class demo |
|---|---|---|
| Cloud Functions invocations | 2 million / month, then about USD 0.40 per million | a few hundred |
| Cloud Functions compute | 400,000 GB-seconds and 200,000 CPU-seconds / month | tiny |
| Firestore reads / writes / deletes | 50,000 reads and 20,000 writes and 20,000 deletes **per day** | a few hundred |
| Firestore storage | 1 GiB | a few KB |
| Hosting | 10 GB storage; daily transfer allowance | ~1 MB site |
| Artifact Registry (stores function container images) | first 500 MB | each deploy adds an image (size varies); old ones removed by the cleanup policy |
| reCAPTCHA (App Check) | 10,000 assessments / month | dozens |
| Authentication (email/password) | no charge | — |

Prices are in USD and can change: always check <https://firebase.google.com/pricing> before upgrading.
Eligible new Google Cloud accounts may also receive free trial credit.

**Realistic expectation for this assignment: USD 0.00 – 0.10 per month**, *if* you clean up old container
images (C4) and delete or downgrade the project after assessment (Part G).

### The real risks
1. **Abuse can create usage.** If someone floods the app, usage (and potentially cost) grows.
   🤖 Built-in limits: App Check (scripts can't call functions), 30 writes/minute per user,
   100 tasks per user, at most **5 function instances**, 15-second timeout. These cap the damage, but
   Firestore *reads* by many fake accounts are not capped by code (they are very cheap, and App Check
   enforcement on Firestore in D2 blocks scripted reads).
2. **Container images accumulate.** Every functions deploy stores a container image. Beyond 500 MB you pay
   small storage charges (about USD 0.03–0.10 per GB per month). Fix: accept the cleanup policy (C4).
3. **⚠️ Budget alerts are NOT spending limits.** A budget only sends emails. Google's documentation states
   that budget alerts do not pause services. Your card can still be charged above the budget.
4. **Spend caps are not hard caps either.** Firebase offers *service-level spend caps* (in Preview) for
   Cloud Functions. At 100 % they pause Cloud Functions for the rest of the month, **but** enforcement can
   lag by several minutes and that overage is billed. They do **not** cover Firestore or Hosting.
5. **Forgotten projects.** The biggest real-world risk is leaving a project running for months. Part G.

### Decision checklist before you continue
- [ ] Part A is complete and the site loads at `https://<project-id>.web.app`.
- [ ] You understand budget alerts only send emails.
- [ ] You will set the spend cap and the cleanup policy right after upgrading.
- [ ] You have put a date in your calendar to do Part G after the assessment.

---

## Part C — Upgrade and deploy Cloud Functions

### C1. Upgrade to Blaze 🧑
Firebase console → bottom-left **Spark** → **Upgrade** → **Blaze** → create or select a Cloud Billing
account → enter card details → confirm.

### C2. Budget alert (warning emails only) 🧑
During the upgrade (or later: **⚙️ → Usage and billing → Details & settings**) set a budget, e.g. **USD 5**,
with alerts at 50 %, 90 %, 100 %. Remember: **this does not stop spending.**

### C3. Cloud Functions spend cap 🧑
**⚙️ → Usage and billing → Details & settings → Service-level spend caps** → Cloud Functions → enter e.g.
**USD 3** → **Configure**. If reached, the functions stop until next month (the app then shows
"Something went wrong" when adding tasks). Not a hard cap: small overage is possible.

### C4. Deploy the functions 🧑
```powershell
firebase deploy --only functions --project prod
```
* The first deploy asks to **enable several Google Cloud APIs** (Cloud Functions, Cloud Build, Artifact
  Registry, Cloud Run, Eventarc...). Answer **Yes**. It can take 3–10 minutes.
* If asked **"How many days do you want to keep container images before they're deleted?"**, accept the
  default **1** day. (Or later: `firebase functions:artifacts:setpolicy --project prod`.)
* Check **Build → Functions**: `createTask`, `toggleTask`, `editTask`, `deleteTask` in **asia-southeast1**.

### C5. Test the full app 🧑
On `https://<project-id>.web.app`: register **Student A**, verify, add/edit/toggle/delete tasks.
Register **Student B** in a private/incognito window and confirm B sees none of A's tasks.

From now on, deploy everything with `npm run deploy`.

---

## Part D — Turn on enforcement ⚠️

### D1. Check App Check is working 🧑
**App Check → APIs** → open **Cloud Firestore**: after using the app for a minute, the metrics should show
mostly **Verified requests**. (Cloud Functions enforcement is done in our code; there is nothing to toggle
for the functions.)

### D2. Enforce App Check on Firestore 🧑
**App Check → APIs → Cloud Firestore → Enforce → Confirm**. Enforcement can take up to 15 minutes to apply.
After this, scripts using a stolen login token cannot read Firestore directly either.

### D3. (Optional) remove localhost from Authorized domains 🧑
**Authentication → Settings → Authorized domains** → delete `localhost`. Local development uses the
emulators, so it is unaffected.

---

## Part E — Run the production security check 🧑
This proves the things the emulator cannot: forged-token rejection, App Check, headers, CORS on Google's
real servers. It changes nothing in your data. Use the two **verified** demo accounts from C5. In PowerShell:

```powershell
$env:PROJECT_ID="student-task-azham"
$env:API_KEY="<your apiKey>"
$env:A_EMAIL="studenta@..."; $env:A_PASSWORD="..."
$env:B_EMAIL="studentb@..."; $env:B_PASSWORD="..."
npm run check:prod
```
Every line should say **PASS**. Paste the output into your report. If a line fails, the message says which
setting to check (most often: Part A3 enumeration protection, A8 `ALLOWED_ORIGINS`, or D2).

---

## Part F — Email verification: on/off and the demo

| Setting (`config/security.requireEmailVerification`) | Effect |
|---|---|
| `true` (recommended) | New users see "Verify your email". Rules **and** functions refuse unverified users. |
| `false` | Users can use the app right after registering. Ownership checks still apply. |

**Demo impact:** with verification on, each new demo account needs a real inbox and one extra click.
**Recommended:** create and verify Student A and Student B **before** the assessment, so the demo runs
smoothly with verification still on (and you can show the verify screen with a third account if asked).

**To switch off temporarily** (e.g. you have no second email address): Firestore → Data → `config` →
`security` → edit `requireEmailVerification` → `false`. Changes reach the functions within about 60 seconds;
users may need to refresh the page. Switch it back to `true` afterwards.
*(Local emulator: `npm run emu:verification -- off` / `-- on`.)*

---

## Part G — After the assessment (avoid surprise charges) 🧑
Choose one:
* **Delete the project** (stops everything): ⚙️ **Project settings → General → Delete project**.
* **Keep it but stop billing**: delete the functions (`firebase functions:delete createTask toggleTask editTask deleteTask --project prod`),
  then downgrade to Spark or unlink billing in Google Cloud Billing.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `npm run build` says "Production build blocked" | A value in `.env.production.local` is missing or still `demo-...` |
| Adding a task: "This request did not come from the verified app." | App Check not set up (A6) or the reCAPTCHA key's domains don't include your site |
| Adding a task: "Something went wrong" right after deploy | Functions not deployed / wrong region, or the spend cap was hit; check Functions logs |
| Browser console shows a CORS error calling a function | `ALLOWED_ORIGINS` in `functions/.env.<project-id>` is wrong or not in `["..."]` format; redeploy functions |
| Dashboard says "Unable to load tasks" | Firestore index still building (wait a few minutes after deploy) or App Check enforcement just enabled |
| "Please verify your email address first." | Verify, then click *I've verified my email*; or see Part F |
| `auth/operation-not-allowed` | Email/Password not enabled (A3) |
| Deploy error about billing | Project still on Spark (C1) |
| Emulator: `java` not found | Install Java 21 (Part 0) |

## Where to see security logs
Google Cloud console → **Logging → Logs Explorer**, query:
```
jsonPayload.message=~"^security\."
```
Events: `security.unauthenticated`, `security.appcheck_missing`, `security.email_unverified`,
`security.validation_failed`, `security.ownership_denied`, `security.rate_limited`, `security.task_cap_reached`.
