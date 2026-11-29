// LIVE security tests: real Firebase Auth, real Firestore (with the deployed
// rules) and the deployed Supabase Edge Functions. Everything is done with raw
// HTTP requests, exactly as an attacker with curl/Postman would.
//
//   npm run test:live
//
// Needs: .env.local (VITE_FIREBASE_API_KEY, VITE_FIREBASE_PROJECT_ID, VITE_FUNCTIONS_URL)
//        tests/live/test-accounts.local.json with two VERIFIED accounts (see example file).
// Side effects: creates a few tasks for userA/userB and deletes them again;
// creates two throwaway UNVERIFIED accounts (random @example.com addresses,
// no emails sent) and deletes them. Set LIVE_SKIP_THROWAWAY=1 to skip those.
// The last test deliberately rate-limits userB for ~1 minute.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

// ---------------------------------------------------------------- config
const env = Object.fromEntries(readFileSync(".env.local", "utf8").split(/\r?\n/)
  .filter((l) => /^VITE_[A-Z_]+=/.test(l))
  .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }));
const API_KEY = env.VITE_FIREBASE_API_KEY;
const PROJECT = env.VITE_FIREBASE_PROJECT_ID;
const FN = env.VITE_FUNCTIONS_URL?.replace(/\/+$/, "");
const ORIGIN = process.env.LIVE_ORIGIN || "http://localhost:5173";
const ACCOUNTS_FILE = "tests/live/test-accounts.local.json";
if (!API_KEY || !PROJECT || !FN) throw new Error("Missing VITE_FIREBASE_API_KEY / VITE_FIREBASE_PROJECT_ID / VITE_FUNCTIONS_URL in .env.local");
if (!existsSync(ACCOUNTS_FILE)) throw new Error(`Create ${ACCOUNTS_FILE} (see tests/live/test-accounts.example.json)`);
const ACCOUNTS = JSON.parse(readFileSync(ACCOUNTS_FILE, "utf8"));

const IDT = "https://identitytoolkit.googleapis.com/v1";
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const hex = () => crypto.randomUUID().replaceAll("-", "");

// ---------------------------------------------------------------- helpers
async function idt(path, body) {
  const r = await fetch(`${IDT}/${path}?key=${API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json", Referer: `${ORIGIN}/` }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`identitytoolkit ${path}: ${j?.error?.message}`);
  return j;
}
const signIn = async ({ email, password }) => {
  const j = await idt("accounts:signInWithPassword", { email, password, returnSecureToken: true });
  return { uid: j.localId, token: j.idToken };
};

// Production rate limit (RATE_LIMIT_PER_MINUTE). Tests that are not about
// rate limiting wait for the 60-second window to reset instead of failing.
const RATE_LIMIT = Number(process.env.LIVE_RATE_LIMIT || 10);

async function fn(name, body, { token, origin = ORIGIN, raw, type = "application/json", headers = {}, noRetry = false } = {}) {
  const h = { ...headers };
  if (token !== undefined) h.Authorization = `Bearer ${token}`;
  if (origin) h.Origin = origin;
  if (type) h["Content-Type"] = type;
  let r = await fetch(`${FN}/${name}`, { method: "POST", headers: h, body: raw ?? JSON.stringify(body) });
  if (r.status === 429 && !noRetry) {
    await new Promise((res) => setTimeout(res, 61_000));
    r = await fetch(`${FN}/${name}`, { method: "POST", headers: h, body: raw ?? JSON.stringify(body) });
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { status: r.status, body: json, text, headers: r.headers };
}

async function fs(method, path, token, body) {
  const r = await fetch(`${FS}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const runQuery = (token, where) => fs("POST", ":runQuery", token, {
  structuredQuery: { from: [{ collectionId: "tasks" }], ...(where ? { where } : {}) },
});
const uidEq = (uid) => ({ fieldFilter: { field: { fieldPath: "uid" }, op: "EQUAL", value: { stringValue: uid } } });

/** No stack traces, file paths or internal details in error responses. */
function assertSafeError(res) {
  assert.ok(res.body?.error?.message, `expected JSON error, got: ${res.text.slice(0, 200)}`);
  assert.doesNotMatch(res.text, /\bat [\w.<>]+ \(|\.ts:\d+|\.js:\d+|stack|PRIVATE|private_key|firestore\.googleapis|identitytoolkit|Deno|node_modules/i);
}

// ---------------------------------------------------------------- state
let A, B;
const created = { A: [], B: [] };

before(async () => {
  A = await signIn(ACCOUNTS.userA);
  B = await signIn(ACCOUNTS.userB);
  assert.notEqual(A.uid, B.uid, "userA and userB must be different accounts");
  for (const [n, u] of [["userA", A], ["userB", B]]) {
    const info = await idt("accounts:lookup", { idToken: u.token });
    assert.equal(info.users[0].emailVerified, true, `${n} must have a VERIFIED email (click the link in the verification email first)`);
  }
});

after(async () => {
  for (const id of created.A) await fn("delete-task", { taskId: id }, { token: A.token }).catch(() => {});
  for (const id of created.B) await fn("delete-task", { taskId: id }, { token: B.token }).catch(() => {});
});

// ================================================================ AUTHENTICATION
describe("1. Authentication", () => {
  test("1.1 no Authorization header -> 401", async () => {
    const r = await fn("create-task", { title: "x", requestId: crypto.randomUUID() });
    assert.equal(r.status, 401);
    assertSafeError(r);
  });
  test("1.2 garbage / malformed tokens -> 401", async () => {
    for (const t of ["garbage", "a.b.c", "", "null", API_KEY]) {
      const r = await fn("create-task", { title: "x", requestId: crypto.randomUUID() }, { token: t });
      assert.equal(r.status, 401, `token=${t.slice(0, 8)}`);
    }
  });
  test("1.3 Supabase publishable key as bearer -> 401", async () => {
    const key = env.VITE_SUPABASE_ANON_KEY;
    if (!key) return;
    assert.equal((await fn("create-task", { title: "x", requestId: crypto.randomUUID() }, { token: key })).status, 401);
  });
  test("1.4 tampered token (A's token with uid changed to B) -> 401", async () => {
    const [h, p, s] = A.token.split(".");
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    payload.sub = B.uid; payload.user_id = B.uid;
    const forged = `${h}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${s}`;
    assert.equal((await fn("delete-task", { taskId: hex() }, { token: forged })).status, 401);
  });
  test("1.5 token with alg=none -> 401", async () => {
    const p = A.token.split(".")[1];
    const none = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${p}.`;
    assert.equal((await fn("delete-task", { taskId: hex() }, { token: none })).status, 401);
  });

  describe("throwaway accounts (unverified / revoked / deleted)", { skip: process.env.LIVE_SKIP_THROWAWAY === "1" }, () => {
    let T;
    const email = `sttest-${hex().slice(0, 10)}@example.com`;
    const password = `Tmp-${hex().slice(0, 10)}Aa1`;
    before(async () => {
      const j = await idt("accounts:signUp", { email, password, returnSecureToken: true });
      T = { uid: j.localId, token: j.idToken };
    });
    after(async () => {
      // Make sure the throwaway account is gone even if a test failed.
      try { const s = await signIn({ email, password: T.password ?? password }); await idt("accounts:delete", { idToken: s.token }); } catch { /* already deleted */ }
    });

    test("1.6 unverified user -> function 403, and Firestore rules deny reading even own tasks", async () => {
      const r = await fn("create-task", { title: "x", requestId: crypto.randomUUID() }, { token: T.token });
      assert.equal(r.status, 403);
      assert.match(r.body.error.message, /verify your email/i);
      assert.equal((await runQuery(T.token, uidEq(T.uid))).status, 403);
    });
    test("1.7 token issued before a password change (revoked) -> 401", async () => {
      await new Promise((r) => setTimeout(r, 1500)); // validSince has 1-second resolution
      const newPassword = `New-${hex().slice(0, 10)}Bb2`;
      const upd = await idt("accounts:update", { idToken: T.token, password: newPassword, returnSecureToken: true });
      const old = T.token;
      T = { uid: T.uid, token: upd.idToken, password: newPassword };
      const r = await fn("delete-task", { taskId: hex() }, { token: old });
      assert.equal(r.status, 401, `old token after password change: ${r.status}`);
      assert.equal((await fn("delete-task", { taskId: hex() }, { token: T.token })).status, 403, "new token: still unverified -> 403");
    });
    test("1.8 deleted user's still-unexpired token -> 401", async () => {
      const token = T.token;
      await idt("accounts:delete", { idToken: token });
      const r = await fn("create-task", { title: "x", requestId: crypto.randomUUID() }, { token });
      assert.equal(r.status, 401);
    });
  });
});

// ================================================================ AUTHORIZATION
describe("2. Authorization (cross-user access)", () => {
  let taskA;
  before(async () => {
    const r = await fn("create-task", { title: "A's private task", requestId: crypto.randomUUID() }, { token: A.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    taskA = r.body.taskId;
    created.A.push(taskA);
  });
  const readA = async () => (await fs("GET", `/tasks/${taskA}`, A.token)).body?.fields;

  test("2.1 A can read her own task; owner field is A's uid (set by server)", async () => {
    const f = await readA();
    assert.equal(f.uid.stringValue, A.uid);
    assert.equal(f.title.stringValue, "A's private task");
    assert.equal(f.completed.booleanValue, false);
  });
  test("2.2 B cannot GET A's task directly from Firestore -> 403", async () => {
    assert.equal((await fs("GET", `/tasks/${taskA}`, B.token)).status, 403);
  });
  test("2.3 B cannot query A's tasks or list all tasks -> 403; B's own query works", async () => {
    assert.equal((await runQuery(B.token, uidEq(A.uid))).status, 403);
    assert.equal((await runQuery(B.token)).status, 403);
    assert.equal((await runQuery(B.token, uidEq(B.uid))).status, 200);
  });
  test("2.4 unauthenticated Firestore read -> 403", async () => {
    const r = await fetch(`${FS}/tasks/${taskA}?key=${API_KEY}`);
    assert.equal(r.status, 403);
  });
  test("2.5 B cannot toggle / edit / delete A's task (404) and it stays unchanged", async () => {
    for (const [name, extra] of [["toggle-task", {}], ["edit-task", { title: "hacked by B" }], ["delete-task", {}]]) {
      const r = await fn(name, { taskId: taskA, ...extra }, { token: B.token });
      assert.equal(r.status, 404, `${name}: ${r.status}`);
      assert.equal(r.body.error.message, "Task not found.");
    }
    const f = await readA();
    assert.deepEqual([f.uid.stringValue, f.title.stringValue, f.completed.booleanValue], [A.uid, "A's private task", false]);
  });
  test("2.6 'not yours' and 'does not exist' are indistinguishable", async () => {
    const owned = await fn("toggle-task", { taskId: taskA }, { token: B.token });
    const missing = await fn("toggle-task", { taskId: hex() }, { token: B.token });
    assert.deepEqual([owned.status, owned.body], [missing.status, missing.body]);
  });
  test("2.7 B cannot claim ownership: extra uid/userId/ownership fields -> 400", async () => {
    for (const extra of [{ uid: A.uid }, { userId: A.uid }, { user_id: A.uid }, { owner: A.uid }]) {
      const r = await fn("create-task", { title: "x", requestId: crypto.randomUUID(), ...extra }, { token: B.token });
      assert.equal(r.status, 400, JSON.stringify(extra));
    }
    for (const extra of [{ uid: B.uid }, { completed: true }]) {
      assert.equal((await fn("edit-task", { taskId: taskA, title: "x", ...extra }, { token: B.token })).status, 400);
    }
  });
  test("2.8 B re-using A's requestId creates B's OWN task (different id), A untouched", async () => {
    const requestId = crypto.randomUUID();
    const a = await fn("create-task", { title: "A idem", requestId }, { token: A.token });
    const b = await fn("create-task", { title: "B idem", requestId }, { token: B.token });
    created.A.push(a.body.taskId); created.B.push(b.body.taskId);
    assert.notEqual(a.body.taskId, b.body.taskId);
    const fa = (await fs("GET", `/tasks/${a.body.taskId}`, A.token)).body.fields;
    assert.equal(fa.title.stringValue, "A idem");
  });
  test("2.9 A's own toggle / edit work and are visible in Firestore", async () => {
    assert.equal((await fn("toggle-task", { taskId: taskA }, { token: A.token })).body.completed, true);
    assert.equal((await fn("edit-task", { taskId: taskA, title: "A edited" }, { token: A.token })).status, 200);
    const f = await readA();
    assert.deepEqual([f.title.stringValue, f.completed.booleanValue, f.uid.stringValue], ["A edited", true, A.uid]);
  });
});

// ================================================================ BYPASS: direct Firestore writes
describe("3. Clients cannot bypass the Edge Functions (Firestore rules)", () => {
  let own;
  before(async () => {
    const r = await fn("create-task", { title: "rules target", requestId: crypto.randomUUID() }, { token: A.token });
    own = r.body.taskId; created.A.push(own);
  });
  const doc = (fields) => ({ fields });
  test("3.1 A cannot create a task directly", async () => {
    assert.equal((await fs("PATCH", `/tasks/${hex()}`, A.token, doc({ uid: { stringValue: A.uid }, title: { stringValue: "direct" } }))).status, 403);
    assert.equal((await fs("POST", `/tasks`, A.token, doc({ uid: { stringValue: A.uid }, title: { stringValue: "direct" } }))).status, 403);
  });
  test("3.2 A cannot update her own task directly (completed / title / uid)", async () => {
    for (const [mask, f] of [["completed", { completed: { booleanValue: false } }], ["title", { title: { stringValue: "direct" } }], ["uid", { uid: { stringValue: B.uid } }]]) {
      assert.equal((await fs("PATCH", `/tasks/${own}?updateMask.fieldPaths=${mask}`, A.token, doc(f))).status, 403, mask);
    }
  });
  test("3.3 A cannot delete her own task directly", async () => {
    assert.equal((await fs("DELETE", `/tasks/${own}`, A.token)).status, 403);
  });
  test("3.4 A cannot read or reset her rate-limit counters", async () => {
    assert.equal((await fs("GET", `/userStats/${A.uid}`, A.token)).status, 403);
    assert.equal((await fs("PATCH", `/userStats/${A.uid}`, A.token, doc({ windowCount: { integerValue: "0" } }))).status, 403);
  });
  test("3.5 A cannot change security config or write other collections", async () => {
    assert.equal((await fs("PATCH", `/config/security`, A.token, doc({ requireEmailVerification: { booleanValue: false } }))).status, 403);
    assert.equal((await fs("PATCH", `/anything/x`, A.token, doc({ a: { stringValue: "b" } }))).status, 403);
  });
  test("3.6 unauthenticated direct write -> 403", async () => {
    const r = await fetch(`${FS}/tasks/${hex()}?key=${API_KEY}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(doc({ title: { stringValue: "x" } })) });
    assert.equal(r.status, 403);
  });
});

// ================================================================ INPUT VALIDATION
describe("4. Input validation", () => {
  const cases = [
    ["empty title", "create-task", { title: "   ", requestId: crypto.randomUUID() }],
    ["101-character title", "create-task", { title: "a".repeat(101), requestId: crypto.randomUUID() }],
    ["title not a string", "create-task", { title: { $ne: "" }, requestId: crypto.randomUUID() }],
    ["control characters", "create-task", { title: "a\u0000b", requestId: crypto.randomUUID() }],
    ["client-chosen completed", "create-task", { title: "x", requestId: crypto.randomUUID(), completed: true }],
    ["client-chosen createdAt", "create-task", { title: "x", requestId: crypto.randomUUID(), createdAt: "2000-01-01" }],
    ["missing requestId", "create-task", { title: "x" }],
    ["path traversal task id", "delete-task", { taskId: "../config/security" }],
    ["task id with slash", "toggle-task", { taskId: "tasks/abc" }],
    ["array body", "create-task", ["x"]],
  ];
  for (const [name, fnName, body] of cases) {
    test(`4.x ${name} -> 400`, async () => {
      const r = await fn(fnName, body, { token: A.token });
      assert.equal(r.status, 400, `${r.status} ${r.text.slice(0, 100)}`);
      assertSafeError(r);
    });
  }
  test("4.y non-JSON 415, malformed JSON 400, 10 KB body 413", async () => {
    assert.equal((await fn("create-task", null, { token: A.token, type: "text/plain", raw: "title=x" })).status, 415);
    assert.equal((await fn("create-task", null, { token: A.token, raw: "{oops" })).status, 400);
    assert.equal((await fn("create-task", null, { token: A.token, raw: JSON.stringify({ title: "a".repeat(10_000), requestId: crypto.randomUUID() }) })).status, 413);
  });
  test("4.z XSS payload stored as plain text (React escapes on display)", async () => {
    const r = await fn("create-task", { title: "<img src=x onerror=alert(1)>", requestId: crypto.randomUUID() }, { token: A.token });
    assert.equal(r.status, 200);
    created.A.push(r.body.taskId);
  });
});

// ================================================================ MISC
describe("5. CORS, idempotency, error hygiene", () => {
  test("5.1 request from a foreign website origin -> 403 without CORS header", async () => {
    const r = await fn("create-task", { title: "x", requestId: crypto.randomUUID() }, { token: A.token, origin: "https://evil.example" });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
  });
  test("5.2 same requestId twice -> one task", async () => {
    const requestId = crypto.randomUUID();
    const a = await fn("create-task", { title: "once", requestId }, { token: A.token });
    const b = await fn("create-task", { title: "once", requestId }, { token: A.token });
    created.A.push(a.body.taskId);
    assert.equal(a.body.taskId, b.body.taskId);
    assert.equal(b.body.duplicate, true);
  });
  test("5.3 GET method -> 405", async () => {
    const r = await fetch(`${FN}/create-task`, { headers: { Authorization: `Bearer ${A.token}` } });
    assert.equal(r.status, 405);
  });
});

// ================================================================ RATE LIMIT (last: leaves B limited ~1 min)
describe("6. Abuse prevention", () => {
  test("6.1 rapid requests are rate limited (429) - B, 40 sequential attempts", async () => {
    for (const id of created.B.splice(0)) await fn("delete-task", { taskId: id }, { token: B.token });
    const statuses = [];
    for (let i = 0; i < 40; i++) statuses.push((await fn("delete-task", { taskId: hex() }, { token: B.token, noRetry: true })).status);
    const limited = statuses.filter((s) => s === 429).length;
    const passed = statuses.filter((s) => s === 404).length;
    assert.ok(limited > 0, `no 429 seen: ${statuses.join(",")}`);
    assert.ok(passed <= RATE_LIMIT, `more than ${RATE_LIMIT} requests passed in a minute: ${passed}`);
    assert.ok(statuses.every((s) => s === 404 || s === 429), statuses.join(","));
  });
});
