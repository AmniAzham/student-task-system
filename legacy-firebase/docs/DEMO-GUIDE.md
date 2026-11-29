# Assessment Demo Guide (about 8–10 minutes)

## Before the session (day before)
- [ ] Deployed site works: `https://<project-id>.web.app`.
- [ ] **Student A** and **Student B** accounts exist and are **verified** (two real email addresses).
- [ ] `npm run check:prod` output saved (all PASS); screenshot it.
- [ ] `npm test` output saved (162 pass) and `npm run test:e2e` (22 pass); screenshots.
- [ ] Two browser windows ready: normal window = Student A, incognito/private window = Student B.
- [ ] Backup plan if the internet fails: run locally (`npm run emulators` + `npm run dev`).

## 1. Features (rubric: Auth 2, Firestore 2, Functions 3)
1. **Register / login / logout:** show the login page, log in as A, log out, log in again.
   Optionally register a third account to show the **Verify your email** screen.
2. **Real-time dashboard:** add 2–3 tasks. Point out the counters (Total / Completed / Pending) and that the
   list updates instantly. *"The list uses a Firestore `onSnapshot` listener."*
3. **Create / toggle / edit / delete:** tick a task, rename it with the pencil, delete with confirmation.
   *"None of these write to Firestore from the browser. Each one calls a Cloud Function."*
4. Firebase console → **Firestore → Data → tasks**: show A's documents with `uid`, `title`, `completed`.
   **Functions** page: the four functions in `asia-southeast1`.

## 2. Isolation with two accounts (rubric: Security 2)
1. In the incognito window, log in as **B**: B's dashboard is empty / shows only B's tasks.
2. Add a task as B; switch back to A: A does not see it.

## 3. Show the attacks failing (strong evidence for the lecturer)
Run the prepared attack script in a terminal and walk through its output:
```powershell
npm run check:prod
```
It tries, against the **live** site: no login, a **forged** login token, a real token **without App Check**,
a forged App Check token, B reading A's tasks, writing to Firestore directly, changing the security
config, a hostile website origin, malformed JSON... and shows each one **blocked**.

Then show **Logs Explorer** (`jsonPayload.message=~"^security\."`) with the `security.*` events.

## 4. Explain how Authentication, Firestore and Cloud Functions work together (rubric: 1)
Use the three questions from the lab guide:

| Question | Answer |
|---|---|
| **Who is the user?** | **Firebase Authentication** verifies email + password and gives the browser a signed ID token containing the `uid`. |
| **Where is the data?** | **Cloud Firestore**, collection `tasks`, each document has the owner's `uid`. Security Rules let a browser read **only** documents with its own `uid`, and block **all** browser writes. |
| **Where is trusted business logic?** | **Cloud Functions**. They run on Google's servers. Each call: App Check → verify token → email verified → validate input → rate limit → **check the task's `uid` equals the caller's `uid`** → write. |

Key sentence: *"Cloud Functions use the Admin SDK, which bypasses Security Rules, so I check
authentication and ownership inside every function as well. The two layers protect different paths, and
I tested each one separately."*

## Likely lecturer questions

**"I can see your API key in the page source. Isn't that a leak?"**
No. The Firebase web config (including `apiKey`) is public by design; it only identifies the project.
It gives no access by itself. Access is controlled by Authentication, Security Rules, App Check and the
function checks. The key is additionally restricted to my domains.

**"What if I call your function with Postman using my own token?"**
It is rejected because there is no App Check token. Even with one, you can only act on your own tasks:
the function reads the task and compares its `uid` to the uid inside your verified token.

**"What if I put another student's uid in the request?"**
Requests with any unexpected field (`uid`, `role`, `completed`...) are rejected. The uid is only ever taken
from the verified token.

**"Can I guess task IDs?"**
They're 32-character hashes; wrong or foreign IDs return the same "not found", and each failed try counts
toward a 30-per-minute limit.

**"What about XSS / SQL injection?"**
React escapes all output (no `dangerouslySetInnerHTML`), a strict CSP blocks injected scripts, and
Firestore has no SQL; inputs are validated on the server. (Show a task titled `<script>alert(1)</script>`
displayed as plain text.)

**"What about CSRF?"**
Not applicable: there are no cookie-authenticated requests. The token is sent in a header by the SDK, and
CORS only allows my own domains.

**"What if I spam requests?"**
30 writes/minute per user, max 100 tasks per user, max 5 function instances; tested with parallel bursts.

**"Did you just trust the tests passing?"**
No. The report lists what could only be checked in production (and the production script results), the
bugs I found and fixed (e.g. the CORS configuration format), and the remaining limitations.
