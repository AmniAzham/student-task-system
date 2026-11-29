// Unit tests for the Edge Functions (supabase/functions/_shared).
// No network: tokens are signed with locally generated RSA keys and the
// database is an in-memory repo that uses the SAME decision logic (logic.ts)
// as the real Firestore repo. Run: npm test
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, exportJWK, SignJWT, createLocalJWKSet } from "jose";
import { makeHandler, operations } from "../supabase/functions/_shared/handler.ts";
import { taskIdFor, validateTitle } from "../supabase/functions/_shared/validation.ts";
import { planCreate, planMutate } from "../supabase/functions/_shared/logic.ts";
import {
  createIdTokenVerifier, createAuthenticator, createAccountLookup,
} from "../supabase/functions/_shared/firebase-auth.ts";
import { parseServiceAccount, createTokenSource } from "../supabase/functions/_shared/google-auth.ts";

const ORIGIN = "http://localhost:5173";
const PROJECT = "student-task-test";
const rid = () => crypto.randomUUID();

// ------------------------------------------------------------------ fakes

const USERS = {
  "alice-token": { ok: true, user: { uid: "aliceUid0000000000000000001", emailVerified: true } },
  "bob-token": { ok: true, user: { uid: "bobUid000000000000000000002", emailVerified: true } },
  "unverified-token": { ok: true, user: { uid: "unverifiedUid00000000000003", emailVerified: false } },
  "disabled-token": { ok: false, reason: "user-disabled" },
};
const ALICE = USERS["alice-token"].user.uid;

/** In-memory TaskRepo that uses the real planCreate / planMutate logic. */
function memoryRepo() {
  const tasks = new Map();
  const stats = new Map();
  let now = 1_000_000;
  return {
    tasks, stats,
    tick(ms) { now += ms; },
    async createTask(uid, taskId, title, limits) {
      const existing = tasks.get(taskId) ?? null;
      const plan = planCreate(stats.get(uid) ?? null, existing !== null, limits, now);
      if (plan.outcome === "duplicate") return { kind: "duplicate", task: { id: taskId, ...existing } };
      if (plan.outcome === "rate-limited") return { kind: "rate-limited" };
      stats.set(uid, plan.stats);
      if (plan.outcome === "cap-reached") return { kind: "cap-reached" };
      tasks.set(taskId, { uid, title, completed: false });
      return { kind: "created", task: { id: taskId, title, completed: false } };
    },
    async mutateTask(uid, taskId, m, limits) {
      const plan = planMutate(stats.get(uid) ?? null, tasks.get(taskId) ?? null, uid, m, limits, now);
      if (plan.outcome === "rate-limited") return { kind: "rate-limited" };
      stats.set(uid, plan.stats);
      if (plan.outcome === "not-found" || plan.outcome === "not-owner") return { kind: plan.outcome };
      if (plan.outcome === "delete") { tasks.delete(taskId); return { kind: "deleted" }; }
      tasks.set(taskId, { ...tasks.get(taskId), ...plan.fields });
      return { kind: "updated", task: { id: taskId, title: plan.result.title, completed: plan.result.completed } };
    },
  };
}

function fakeDeps({ ratePerMinute = 30, maxTasks = 100 } = {}) {
  const repo = memoryRepo();
  const logs = [];
  return {
    repo, logs,
    deps: {
      authenticate: async (tok) => USERS[tok] ?? { ok: false, reason: "token:invalid" },
      repo,
      allowedOrigins: [ORIGIN],
      limits: { ratePerMinute, maxTasks },
      log: (level, event, data) => logs.push({ level, event, data }),
    },
  };
}

function req(body, { token = "alice-token", origin = ORIGIN, method = "POST", type = "application/json", raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  if (type) headers["Content-Type"] = type;
  return new Request("http://fn.local/", { method, headers, body: method === "POST" ? (raw ?? JSON.stringify(body)) : undefined });
}

async function call(op, deps, body, opts) {
  const res = await makeHandler(operations[op], deps)(req(body, opts));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

// ------------------------------------------------------------------ handler

describe("handler: authentication", () => {
  let ctx;
  beforeEach(() => { ctx = fakeDeps(); });

  test("missing token -> 401", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { token: null });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, "unauthenticated");
  });
  test("malformed Authorization header -> 401", async () => {
    for (const h of ["Basic abc", "Bearer", "Bearer a b", "Bearer <script>"]) {
      const res = await makeHandler(operations.createTask, ctx.deps)(new Request("http://x/", {
        method: "POST", headers: { Authorization: h, "Content-Type": "application/json", Origin: ORIGIN }, body: "{}",
      }));
      assert.equal(res.status, 401, h);
    }
  });
  test("invalid token -> 401", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { token: "garbage" });
    assert.equal(r.status, 401);
  });
  test("disabled/deleted user (authenticator says no) -> 401, nothing written", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { token: "disabled-token" });
    assert.equal(r.status, 401);
    assert.equal(ctx.repo.tasks.size, 0);
  });
  test("unverified email -> 403, nothing written", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { token: "unverified-token" });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, "permission-denied");
    assert.equal(ctx.repo.tasks.size, 0);
  });
});

describe("handler: HTTP / CORS", () => {
  let ctx;
  beforeEach(() => { ctx = fakeDeps(); });

  test("preflight from allowed origin -> 204 + CORS headers", async () => {
    const res = await makeHandler(operations.createTask, ctx.deps)(req(null, { method: "OPTIONS", token: null, type: null }));
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  });
  test("unknown origin -> 403, no CORS header, nothing written", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { origin: "https://evil.example" });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(ctx.repo.tasks.size, 0);
  });
  test("GET -> 405; non-JSON -> 415; bad JSON -> 400; oversized -> 413", async () => {
    assert.equal((await call("createTask", ctx.deps, null, { method: "GET", type: null })).status, 405);
    assert.equal((await call("createTask", ctx.deps, null, { type: "text/plain", raw: "x" })).status, 415);
    assert.equal((await call("createTask", ctx.deps, null, { raw: "{bad" })).status, 400);
    assert.equal((await call("createTask", ctx.deps, null, { raw: JSON.stringify({ title: "a".repeat(5000), requestId: rid() }) })).status, 413);
  });
});

describe("handler: input validation / mass assignment", () => {
  let ctx;
  beforeEach(() => { ctx = fakeDeps(); });
  const bad = [
    ["empty title", { title: "   ", requestId: rid() }],
    ["title too long (101)", { title: "a".repeat(101), requestId: rid() }],
    ["title not a string", { title: 42, requestId: rid() }],
    ["control characters", { title: "hi\u0000there", requestId: rid() }],
    ["bidi override", { title: "abc‮def", requestId: rid() }],
    ["bad requestId", { title: "ok", requestId: "nope" }],
    ["missing requestId", { title: "ok" }],
    ["client-supplied uid", { title: "ok", requestId: rid(), uid: "bobUid000000000000000000002" }],
    ["client-supplied userId", { title: "ok", requestId: rid(), userId: "x" }],
    ["client-supplied completed", { title: "ok", requestId: rid(), completed: true }],
    ["client-supplied createdAt", { title: "ok", requestId: rid(), createdAt: 1 }],
    ["__proto__ key", JSON.parse('{"title":"ok","requestId":"' + rid() + '","__proto__":{"admin":true}}')],
    ["array body", ["ok"]],
    ["null body", null],
  ];
  for (const [name, body] of bad) {
    test(`${name} -> 400, nothing written`, async () => {
      const r = await call("createTask", ctx.deps, body);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(ctx.repo.tasks.size, 0);
    });
  }
  test("bad task ids -> 400 (incl. path traversal)", async () => {
    for (const taskId of ["../config/security", "tasks/abc", "ABCDEF0123456789ABCDEF0123456789", "", 5, null, "a".repeat(33)]) {
      assert.equal((await call("deleteTask", ctx.deps, { taskId })).status, 400, String(taskId));
    }
  });
  test("titles are trimmed + NFC-normalised; 100 emoji allowed", () => {
    assert.equal(validateTitle("  Café  "), "Café");
    assert.equal(validateTitle("😀".repeat(100)), "😀".repeat(100));
  });
});

describe("handler: CRUD + ownership (IDOR)", () => {
  let ctx;
  beforeEach(() => { ctx = fakeDeps(); });

  test("create -> owned by verified uid, completed=false, 32-hex id", async () => {
    const r = await call("createTask", ctx.deps, { title: " Write report ", requestId: rid() });
    assert.equal(r.status, 200);
    assert.match(r.body.taskId, /^[a-f0-9]{32}$/);
    assert.deepEqual(ctx.repo.tasks.get(r.body.taskId), { uid: ALICE, title: "Write report", completed: false });
  });
  test("create is idempotent per requestId", async () => {
    const requestId = rid();
    const a = await call("createTask", ctx.deps, { title: "Once", requestId });
    const b = await call("createTask", ctx.deps, { title: "Once", requestId });
    assert.equal(a.body.taskId, b.body.taskId);
    assert.equal(b.body.duplicate, true);
    assert.equal(ctx.repo.tasks.size, 1);
  });
  test("same requestId, different users -> different ids", async () => {
    const r = rid();
    assert.notEqual(await taskIdFor("a", r), await taskIdFor("b", r));
  });
  test("toggle, edit, delete own task", async () => {
    const { body } = await call("createTask", ctx.deps, { title: "T", requestId: rid() });
    assert.equal((await call("toggleTask", ctx.deps, { taskId: body.taskId })).body.completed, true);
    assert.equal((await call("toggleTask", ctx.deps, { taskId: body.taskId })).body.completed, false);
    assert.equal((await call("editTask", ctx.deps, { taskId: body.taskId, title: " New " })).body.title, "New");
    assert.equal((await call("deleteTask", ctx.deps, { taskId: body.taskId })).status, 200);
    assert.equal(ctx.repo.tasks.size, 0);
    assert.equal((await call("deleteTask", ctx.deps, { taskId: body.taskId })).status, 404);
  });
  test("Bob cannot toggle/edit/delete Alice's task: 404 + unchanged + logged", async () => {
    const { body } = await call("createTask", ctx.deps, { title: "Alice's", requestId: rid() });
    for (const [op, b] of [["toggleTask", {}], ["editTask", { title: "pwned" }], ["deleteTask", {}]]) {
      const r = await call(op, ctx.deps, { taskId: body.taskId, ...b }, { token: "bob-token" });
      assert.equal(r.status, 404, op);
      assert.equal(r.body.error.message, "Task not found.");
    }
    assert.deepEqual(ctx.repo.tasks.get(body.taskId), { uid: ALICE, title: "Alice's", completed: false });
    assert.equal(ctx.logs.filter((l) => l.event === "security.ownership_denied").length, 3);
  });
  test("not-owned and non-existent give identical responses", async () => {
    const { body } = await call("createTask", ctx.deps, { title: "A", requestId: rid() });
    const owned = await call("deleteTask", ctx.deps, { taskId: body.taskId }, { token: "bob-token" });
    const missing = await call("deleteTask", ctx.deps, { taskId: "0".repeat(32) }, { token: "bob-token" });
    assert.deepEqual([owned.status, owned.body], [missing.status, missing.body]);
  });
});

describe("handler: abuse limits + safe errors", () => {
  test("rate limit -> 429; failed ownership attempts count too", async () => {
    const ctx = fakeDeps({ ratePerMinute: 3 });
    for (let i = 0; i < 3; i++) await call("deleteTask", ctx.deps, { taskId: "0".repeat(32) });
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() });
    assert.equal(r.status, 429);
    assert.equal(ctx.repo.tasks.size, 0);
    ctx.repo.tick(60_000);
    assert.equal((await call("createTask", ctx.deps, { title: "x", requestId: rid() })).status, 200, "window resets");
  });
  test("task cap -> 429 with friendly message", async () => {
    const ctx = fakeDeps({ maxTasks: 2 });
    await call("createTask", ctx.deps, { title: "a", requestId: rid() });
    await call("createTask", ctx.deps, { title: "b", requestId: rid() });
    const r = await call("createTask", ctx.deps, { title: "c", requestId: rid() });
    assert.equal(r.status, 429);
    assert.match(r.body.error.message, /at most 2 tasks/);
    assert.equal(ctx.repo.tasks.size, 2);
  });
  test("internal error -> 500 generic, secret detail only in server log", async () => {
    const ctx = fakeDeps();
    ctx.deps.repo.createTask = async () => { throw new Error("private_key=-----BEGIN PRIVATE KEY----- leak"); };
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() });
    assert.equal(r.status, 500);
    assert.equal(r.body.error.message, "Something went wrong. Please try again.");
    assert.doesNotMatch(JSON.stringify(r.body), /PRIVATE|leak|stack/i);
  });
  test("authenticator outage -> 500 (fail closed)", async () => {
    const ctx = fakeDeps();
    ctx.deps.authenticate = async () => { throw new Error("lookup down"); };
    assert.equal((await call("createTask", ctx.deps, { title: "x", requestId: rid() })).status, 500);
    assert.equal(ctx.repo.tasks.size, 0);
  });
});

// ------------------------------------------------------------------ ID token verification

describe("Firebase ID token verification", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const attacker = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const keySet = createLocalJWKSet({ keys: [jwk] });
  const NOW = 1_800_000_000_000;
  const nowSec = NOW / 1000;
  const verify = createIdTokenVerifier({ projectId: PROJECT, keySet, now: () => NOW });

  function sign(claims = {}, { key = privateKey, kid = "k1", alg = "RS256" } = {}) {
    const base = {
      iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: "aliceUid0000000000000000001",
      iat: nowSec - 60, exp: nowSec + 3000, auth_time: nowSec - 120, email_verified: true,
    };
    const payload = { ...base, ...claims };
    for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
    return new SignJWT(payload).setProtectedHeader({ alg, kid }).sign(key);
  }

  test("valid token -> uid", async () => {
    assert.equal((await verify(await sign())).uid, "aliceUid0000000000000000001");
  });
  const rejected = [
    ["expired", { exp: nowSec - 60 }],
    ["wrong audience (other project)", { aud: "other-project" }],
    ["wrong issuer", { iss: "https://securetoken.google.com/other-project" }],
    ["issuer of a different Google service", { iss: "https://accounts.google.com" }],
    ["missing auth_time", { auth_time: undefined }],
    ["auth_time in the future", { auth_time: nowSec + 600 }],
    ["iat in the future", { iat: nowSec + 600 }],
    ["empty sub", { sub: "" }],
    ["sub with path characters", { sub: "../config/security" }],
    ["sub too long", { sub: "a".repeat(129) }],
  ];
  for (const [name, claims] of rejected) {
    test(`rejects: ${name}`, async () => {
      await assert.rejects(verify(await sign(claims)));
    });
  }
  test("rejects: signed by attacker key with a valid kid (forgery)", async () => {
    await assert.rejects(verify(await sign({}, { key: attacker.privateKey })));
  });
  test("rejects: unknown kid", async () => {
    await assert.rejects(verify(await sign({}, { kid: "nope" })));
  });
  test("rejects: alg=none", async () => {
    const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const t = `${b({ alg: "none", kid: "k1" })}.${b({ sub: "a", aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}` })}.`;
    await assert.rejects(verify(t));
  });
  test("rejects: HS256 algorithm-confusion", async () => {
    const secret = new TextEncoder().encode(JSON.stringify(jwk));
    const t = await new SignJWT({ sub: "a", aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: nowSec, exp: nowSec + 60, auth_time: nowSec })
      .setProtectedHeader({ alg: "HS256", kid: "k1" }).sign(secret);
    await assert.rejects(verify(t));
  });
  test("rejects: tampered payload (uid swapped)", async () => {
    const [h, , s] = (await sign()).split(".");
    const p = Buffer.from(JSON.stringify({ sub: "bobUid000000000000000000002", aud: PROJECT })).toString("base64url");
    await assert.rejects(verify(`${h}.${p}.${s}`));
  });
  test("rejects: oversized / garbage", async () => {
    await assert.rejects(verify("a".repeat(5000)));
    await assert.rejects(verify("not-a-jwt"));
  });
});

describe("account checks (deleted / disabled / revoked)", () => {
  const verified = async () => ({ uid: "u1", authTime: 1000, iat: 1000 });
  const auth = (rec) => createAuthenticator(verified, async () => rec);

  test("deleted user -> rejected", async () => {
    assert.deepEqual(await auth({ exists: false })("t"), { ok: false, reason: "user-deleted" });
  });
  test("disabled user -> rejected", async () => {
    assert.deepEqual(await auth({ exists: true, disabled: true, emailVerified: true, validSince: null })("t"),
      { ok: false, reason: "user-disabled" });
  });
  test("tokens revoked after sign-in (validSince > auth_time) -> rejected", async () => {
    assert.deepEqual(await auth({ exists: true, disabled: false, emailVerified: true, validSince: 2000 })("t"),
      { ok: false, reason: "token-revoked" });
  });
  test("active account -> ok, emailVerified from live record", async () => {
    assert.deepEqual(await auth({ exists: true, disabled: false, emailVerified: false, validSince: 500 })("t"),
      { ok: true, user: { uid: "u1", emailVerified: false } });
  });
  test("bad token never reaches the lookup", async () => {
    let looked = false;
    const a = createAuthenticator(async () => { const { TokenError } = await import("../supabase/functions/_shared/firebase-auth.ts"); throw new TokenError("x"); },
      async () => { looked = true; });
    assert.equal((await a("t")).ok, false);
    assert.equal(looked, false);
  });
  test("accounts:lookup request + response parsing", async () => {
    let seen;
    const lookup = createAccountLookup({
      projectId: PROJECT, getAccessToken: async () => "AT",
      fetchImpl: async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ users: [{ localId: "u1", disabled: true, emailVerified: true, validSince: "1700000000" }] })); },
    });
    assert.deepEqual(await lookup("u1"), { exists: true, disabled: true, emailVerified: true, validSince: 1700000000 });
    assert.equal(seen.url, `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`);
    assert.equal(seen.init.headers.Authorization, "Bearer AT");
    assert.deepEqual(JSON.parse(seen.init.body), { localId: ["u1"] });
  });
  test("lookup: no users -> exists=false; HTTP error -> throws", async () => {
    const ok = createAccountLookup({ projectId: PROJECT, getAccessToken: async () => "AT", fetchImpl: async () => new Response("{}") });
    assert.equal((await ok("u1")).exists, false);
    const bad = createAccountLookup({ projectId: PROJECT, getAccessToken: async () => "AT", fetchImpl: async () => new Response("{}", { status: 403 }) });
    await assert.rejects(bad("u1"));
  });
});

describe("service account handling", async () => {
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  const { exportPKCS8 } = await import("jose");
  const sa = { type: "service_account", project_id: PROJECT, client_email: "fn@x.iam.gserviceaccount.com", private_key: await exportPKCS8(privateKey), private_key_id: "kid1" };

  test("parses plain and base64 JSON; rejects junk", () => {
    assert.equal(parseServiceAccount(JSON.stringify(sa)).client_email, sa.client_email);
    assert.equal(parseServiceAccount(Buffer.from(JSON.stringify(sa)).toString("base64")).project_id, PROJECT);
    assert.throws(() => parseServiceAccount(undefined));
    assert.throws(() => parseServiceAccount("{}"));
    assert.throws(() => parseServiceAccount(JSON.stringify({ ...sa, type: "authorized_user" })));
  });
  test("token source signs an assertion, caches the token, never sends the key", async () => {
    let calls = 0; let body;
    const src = createTokenSource(parseServiceAccount(JSON.stringify(sa)), ["scope-a"], async (url, init) => {
      calls++; body = String(init.body);
      return new Response(JSON.stringify({ access_token: "AT1", expires_in: 3600 }));
    });
    assert.equal(await src.getToken(), "AT1");
    assert.equal(await src.getToken(), "AT1");
    assert.equal(calls, 1, "cached");
    assert.doesNotMatch(body, /PRIVATE/);
    assert.match(body, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer/);
  });
  test("token failure -> error without secrets", async () => {
    const src = createTokenSource(parseServiceAccount(JSON.stringify(sa)), ["s"], async () =>
      new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
    await assert.rejects(src.getToken(), (e) => !/PRIVATE|BEGIN/.test(e.message) && /invalid_grant/.test(e.message));
  });
});
