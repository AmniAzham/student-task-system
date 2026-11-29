// Unit tests for the Edge Function security pipeline (supabase/functions/_shared).
// Runs the real handler code against an in-memory fake database.
// Run: npm test   (Node 22.18+ / 24 strips TypeScript types natively)
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { makeHandler, operations } from "../supabase/functions/_shared/handler.ts";
import { taskIdFor, validateTitle } from "../supabase/functions/_shared/validation.ts";

const ORIGIN = "http://localhost:5173";
const ALICE = { id: "11111111-1111-4111-8111-111111111111", email_confirmed_at: "2026-01-01T00:00:00Z" };
const BOB = { id: "22222222-2222-4222-8222-222222222222", email_confirmed_at: "2026-01-01T00:00:00Z" };
const UNVERIFIED = { id: "33333333-3333-4333-8333-333333333333", email_confirmed_at: null };
const TOKENS = { "alice-token": ALICE, "bob-token": BOB, "unverified-token": UNVERIFIED };

function fakeDeps({ rateLimit = 30, maxTasks = 100 } = {}) {
  const rows = new Map();
  const rate = new Map();
  const logs = [];
  const repo = {
    async countTasks(uid) { return [...rows.values()].filter((t) => t.user_id === uid).length; },
    async getTask(uid, id) { const t = rows.get(id); return t && t.user_id === uid ? { ...t } : null; },
    async insertTask(row) {
      if (rows.has(row.id)) return { kind: "duplicate" };
      const now = new Date().toISOString();
      const t = { ...row, completed: false, created_at: now, updated_at: now };
      rows.set(row.id, t);
      return { kind: "created", task: { ...t } };
    },
    async setCompleted(uid, id, from, to) {
      const t = rows.get(id);
      if (!t || t.user_id !== uid || t.completed !== from) return null;
      t.completed = to; t.updated_at = new Date().toISOString();
      return { ...t };
    },
    async setTitle(uid, id, title) {
      const t = rows.get(id);
      if (!t || t.user_id !== uid) return null;
      t.title = title;
      return { ...t };
    },
    async deleteTask(uid, id) {
      const t = rows.get(id);
      if (!t || t.user_id !== uid) return false;
      rows.delete(id);
      return true;
    },
    async consumeRateLimit(uid) {
      const n = (rate.get(uid) ?? 0) + 1;
      rate.set(uid, n);
      return n <= rateLimit;
    },
  };
  return {
    rows, logs,
    deps: {
      verifyToken: async (tok) => TOKENS[tok] ?? null,
      repo,
      allowedOrigins: [ORIGIN],
      maxTasksPerUser: maxTasks,
      log: (level, event, data) => logs.push({ level, event, data }),
    },
  };
}

function req(body, { token = "alice-token", origin = ORIGIN, method = "POST", type = "application/json", raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  if (type) headers["Content-Type"] = type;
  return new Request("http://fn.local/", {
    method, headers, body: method === "POST" || method === "PUT" ? (raw ?? JSON.stringify(body)) : undefined,
  });
}

async function call(opName, deps, body, opts) {
  const res = await makeHandler(operations[opName], deps)(req(body, opts));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

const rid = () => crypto.randomUUID();

describe("authentication", () => {
  let ctx;
  beforeEach(() => { ctx = fakeDeps(); });

  test("missing token -> 401", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { token: null });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, "unauthenticated");
  });

  test("invalid token (e.g. publishable key) -> 401", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { token: "sb_publishable_abc" });
    assert.equal(r.status, 401);
  });

  test("unverified email -> 403", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { token: "unverified-token" });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, "permission-denied");
    assert.equal(ctx.rows.size, 0);
  });
});

describe("HTTP / CORS", () => {
  let ctx;
  beforeEach(() => { ctx = fakeDeps(); });

  test("preflight from allowed origin -> 204 with CORS headers", async () => {
    const res = await makeHandler(operations.createTask, ctx.deps)(req(null, { method: "OPTIONS", token: null, type: null }));
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.match(res.headers.get("Access-Control-Allow-Headers"), /authorization/);
  });

  test("request from unknown origin -> 403, no CORS header", async () => {
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() }, { origin: "https://evil.example" });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(ctx.rows.size, 0);
  });

  test("GET -> 405", async () => {
    const r = await call("createTask", ctx.deps, null, { method: "GET", type: null });
    assert.equal(r.status, 405);
  });

  test("non-JSON content type -> 415", async () => {
    const r = await call("createTask", ctx.deps, null, { type: "text/plain", raw: "title=x" });
    assert.equal(r.status, 415);
  });

  test("malformed JSON -> 400", async () => {
    const r = await call("createTask", ctx.deps, null, { raw: "{not json" });
    assert.equal(r.status, 400);
  });

  test("oversized body -> 413", async () => {
    const r = await call("createTask", ctx.deps, null, { raw: JSON.stringify({ title: "a".repeat(5000), requestId: rid() }) });
    assert.equal(r.status, 413);
  });
});

describe("input validation", () => {
  let ctx;
  beforeEach(() => { ctx = fakeDeps(); });

  const bad = [
    ["empty title", { title: "   ", requestId: rid() }],
    ["title too long", { title: "a".repeat(101), requestId: rid() }],
    ["title not a string", { title: 42, requestId: rid() }],
    ["control characters", { title: "hi\u0000there", requestId: rid() }],
    ["bidi override", { title: "abc‮def", requestId: rid() }],
    ["bad requestId", { title: "ok", requestId: "not-a-uuid" }],
    ["missing requestId", { title: "ok" }],
    ["client-supplied user_id is rejected", { title: "ok", requestId: rid(), user_id: BOB.id }],
    ["client-supplied completed is rejected", { title: "ok", requestId: rid(), completed: true }],
    ["array body", ["ok"]],
  ];
  for (const [name, body] of bad) {
    test(`${name} -> 400`, async () => {
      const r = await call("createTask", ctx.deps, body);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error.code, "invalid-argument");
      assert.equal(ctx.rows.size, 0);
    });
  }

  test("bad task id formats -> 400", async () => {
    for (const taskId of ["../etc", "abc", "", 5, null, "11111111-1111-4111-8111-11111111111g"]) {
      const r = await call("deleteTask", ctx.deps, { taskId });
      assert.equal(r.status, 400, String(taskId));
    }
  });

  test("title is trimmed and NFC-normalised; 100 emoji allowed", async () => {
    assert.equal(validateTitle("  Café  "), "Café");
    assert.equal(validateTitle("😀".repeat(100)), "😀".repeat(100));
  });

  test("HTML in a title is stored as plain text (React escapes it)", async () => {
    const r = await call("createTask", ctx.deps, { title: "<script>alert(1)</script>", requestId: rid() });
    assert.equal(r.status, 200);
    assert.equal(r.body.task.title, "<script>alert(1)</script>");
  });
});

describe("CRUD + ownership", () => {
  let ctx;
  beforeEach(() => { ctx = fakeDeps(); });

  test("create -> task owned by verified user, completed=false", async () => {
    const r = await call("createTask", ctx.deps, { title: "  Write report ", requestId: rid() });
    assert.equal(r.status, 200);
    assert.equal(r.body.task.user_id, ALICE.id);
    assert.equal(r.body.task.title, "Write report");
    assert.equal(r.body.task.completed, false);
    assert.ok(r.body.task.created_at && r.body.task.updated_at);
  });

  test("create is idempotent for the same requestId", async () => {
    const requestId = rid();
    const a = await call("createTask", ctx.deps, { title: "Once", requestId });
    const b = await call("createTask", ctx.deps, { title: "Once", requestId });
    assert.equal(a.body.task.id, b.body.task.id);
    assert.equal(b.body.duplicate, true);
    assert.equal(ctx.rows.size, 1);
  });

  test("same requestId from different users gives different ids", async () => {
    const requestId = rid();
    assert.notEqual(await taskIdFor(ALICE.id, requestId), await taskIdFor(BOB.id, requestId));
    assert.match(await taskIdFor(ALICE.id, requestId), /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  test("toggle flips completed both ways", async () => {
    const { body } = await call("createTask", ctx.deps, { title: "T", requestId: rid() });
    const t1 = await call("toggleTask", ctx.deps, { taskId: body.task.id });
    assert.equal(t1.status, 200);
    assert.equal(t1.body.completed, true);
    const t2 = await call("toggleTask", ctx.deps, { taskId: body.task.id });
    assert.equal(t2.body.completed, false);
  });

  test("edit updates title (validated)", async () => {
    const { body } = await call("createTask", ctx.deps, { title: "Old", requestId: rid() });
    const e = await call("editTask", ctx.deps, { taskId: body.task.id, title: " New " });
    assert.equal(e.status, 200);
    assert.equal(e.body.title, "New");
    const bad = await call("editTask", ctx.deps, { taskId: body.task.id, title: "" });
    assert.equal(bad.status, 400);
    assert.equal(ctx.rows.get(body.task.id).title, "New");
  });

  test("delete removes the task; second delete -> 404", async () => {
    const { body } = await call("createTask", ctx.deps, { title: "Del", requestId: rid() });
    assert.equal((await call("deleteTask", ctx.deps, { taskId: body.task.id })).status, 200);
    assert.equal(ctx.rows.size, 0);
    assert.equal((await call("deleteTask", ctx.deps, { taskId: body.task.id })).status, 404);
  });

  test("IDOR: Bob cannot toggle, edit or delete Alice's task (404, unchanged)", async () => {
    const { body } = await call("createTask", ctx.deps, { title: "Alice's", requestId: rid() });
    const id = body.task.id;
    const bob = { token: "bob-token" };
    for (const [op, b] of [["toggleTask", { taskId: id }], ["editTask", { taskId: id, title: "pwned" }], ["deleteTask", { taskId: id }]]) {
      const r = await call(op, ctx.deps, b, bob);
      assert.equal(r.status, 404, op);
      assert.equal(r.body.error.message, "Task not found.");
    }
    const t = ctx.rows.get(id);
    assert.deepEqual([t.title, t.completed, t.user_id], ["Alice's", false, ALICE.id]);
  });

  test("not-owned and non-existent tasks give identical responses", async () => {
    const { body } = await call("createTask", ctx.deps, { title: "A", requestId: rid() });
    const owned = await call("deleteTask", ctx.deps, { taskId: body.task.id }, { token: "bob-token" });
    const missing = await call("deleteTask", ctx.deps, { taskId: crypto.randomUUID() }, { token: "bob-token" });
    assert.deepEqual([owned.status, owned.body], [missing.status, missing.body]);
  });
});

describe("abuse limits", () => {
  test("rate limit -> 429 after N writes", async () => {
    const ctx = fakeDeps({ rateLimit: 3 });
    for (let i = 0; i < 3; i++) {
      assert.equal((await call("createTask", ctx.deps, { title: `t${i}`, requestId: rid() })).status, 200);
    }
    const r = await call("createTask", ctx.deps, { title: "t4", requestId: rid() });
    assert.equal(r.status, 429);
    assert.equal(ctx.rows.size, 3);
  });

  test("task cap -> 429 with friendly message", async () => {
    const ctx = fakeDeps({ maxTasks: 2 });
    await call("createTask", ctx.deps, { title: "a", requestId: rid() });
    await call("createTask", ctx.deps, { title: "b", requestId: rid() });
    const r = await call("createTask", ctx.deps, { title: "c", requestId: rid() });
    assert.equal(r.status, 429);
    assert.match(r.body.error.message, /at most 2 tasks/);
  });

  test("unexpected server error -> 500 generic message, details only in logs", async () => {
    const ctx = fakeDeps();
    ctx.deps.repo.countTasks = async () => { throw new Error("db password=hunter2 exploded"); };
    const r = await call("createTask", ctx.deps, { title: "x", requestId: rid() });
    assert.equal(r.status, 500);
    assert.equal(r.body.error.message, "Something went wrong. Please try again.");
    assert.doesNotMatch(JSON.stringify(r.body), /hunter2/);
    assert.ok(ctx.logs.some((l) => l.level === "error"));
  });
});
