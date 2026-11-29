// Suite 5: concurrent requests, rate-limit bypass attempts and the per-user
// task cap. Test environment: RATE_LIMIT_PER_MINUTE=20, MAX_TASKS_PER_USER=25.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import {
  as, createUser, createTaskAs, clearAuth, clearFirestore, setEmailVerificationRequired,
  newRequestId, tasksOf, statsOf, resetRateWindow,
} from "./helpers.mjs";

const RATE = 20;
const CAP = 25;

before(async () => {
  await clearAuth();
  await clearFirestore();
  await setEmailVerificationRequired(true);
});

// "OK" means HTTP 200 only. Anything else is reported by its error status, or
// HTTP_<code> if the response was not a callable error (e.g. emulator overload).
// EMU_RESET = the emulator's proxy lost the connection to an overloaded worker
// process (body {"code":"ECONNRESET"}) BEFORE our function ran. It is reported,
// and the security invariants are still checked against the database.
const statusesOf = (results) => results.map((r) => {
  if (r.status === 200) return "OK";
  if (r.status === 500 && r.body?.code === "ECONNRESET") return "EMU_RESET";
  return r.error?.status || `HTTP_${r.status}`;
});
const count = (arr, v) => arr.filter((x) => x === v).length;

describe("Rate limiting", () => {
  test(`sequential: request #${RATE + 1} within a minute is rejected`, async () => {
    const u = await createUser({ label: "seq" });
    for (let i = 0; i < RATE; i++) {
      const r = await as(u)("createTask", { title: `t${i}`, requestId: newRequestId() });
      assert.equal(r.status, 200, `request ${i + 1}`);
    }
    const blocked = await as(u)("createTask", { title: "one too many", requestId: newRequestId() });
    assert.equal(blocked.error?.status, "RESOURCE_EXHAUSTED");
    assert.equal((await tasksOf(u.uid)).length, RATE);
  });

  // NOTE: the Functions EMULATOR starts one ~150 MB process per simultaneous
  // request, so bursts are kept to 12 to avoid overloading the test machine.
  // Production Cloud Functions handle up to 80 concurrent requests per instance.
  test("parallel burst AT the limit boundary cannot exceed it (no race-condition bypass)", async () => {
    const u = await createUser({ label: "burst" });
    const used = RATE - 6;
    for (let i = 0; i < used; i++) await as(u)("createTask", { title: `s${i}`, requestId: newRequestId() });
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => as(u)("createTask", { title: `b${i}`, requestId: newRequestId() })),
    );
    const s = statusesOf(results);
    const ok = count(s, "OK");
    console.log(`    boundary burst: ${used} used, 12 parallel -> ${ok} OK, ${count(s, "RESOURCE_EXHAUSTED")} rate-limited, ${count(s, "ABORTED")} aborted; ${JSON.stringify([...new Set(s)])}`);
    assert.ok(s.every((x) => ["OK", "RESOURCE_EXHAUSTED", "ABORTED", "EMU_RESET"].includes(x)), `unexpected: ${[...new Set(s)]}`);
    assert.ok(ok <= 6, `at most 6 may succeed (got ${ok})`);
    if (count(s, "EMU_RESET") === 0) assert.ok(count(s, "RESOURCE_EXHAUSTED") >= 1, "limit fired during the parallel burst");
    const docs = await tasksOf(u.uid);
    assert.equal(docs.length, used + ok, "database matches successful responses");
    assert.equal((await statsOf(u.uid)).taskCount, docs.length, "task counter is consistent");
    assert.ok((await statsOf(u.uid)).windowCount <= RATE);
  });

  test("first-ever burst from a brand-new account keeps counters exact", async () => {
    const u = await createUser({ label: "fresh" });
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => as(u)("createTask", { title: `f${i}`, requestId: newRequestId() })),
    );
    const s = statusesOf(results);
    const ok = count(s, "OK");
    console.log(`    fresh-account burst: 12 parallel -> ${ok} OK; ${JSON.stringify([...new Set(s)])}`);
    assert.ok(s.every((x) => ["OK", "ABORTED", "EMU_RESET"].includes(x)), `unexpected: ${[...new Set(s)]}`);
    assert.ok(ok >= 1);
    const stats = await statsOf(u.uid);
    const docs = await tasksOf(u.uid);
    assert.equal(docs.length, ok);
    assert.equal(stats.taskCount, ok, "no lost counter updates");
    assert.equal(stats.windowCount, ok, "every success counted against the rate limit");
  });

  test("mixing different functions does not give extra quota", async () => {
    const u = await createUser({ label: "mix" });
    const id = await createTaskAs(u, "target"); // 1
    let ok = 1;
    const ops = ["toggleTask", "editTask", "toggleTask", "editTask"];
    for (let i = 0; i < RATE + 5; i++) {
      const fn = ops[i % ops.length];
      const r = await as(u)(fn, fn === "editTask" ? { taskId: id, title: `e${i}` } : { taskId: id });
      if (r.status === 200) ok++;
      else assert.equal(r.error.status, "RESOURCE_EXHAUSTED");
    }
    assert.equal(ok, RATE);
  });

  test("new random requestIds do not bypass the limit", async () => {
    const u = await createUser({ label: "ids" });
    const results = [];
    for (let i = 0; i < RATE + 3; i++) {
      results.push(await as(u)("createTask", { title: "x", requestId: newRequestId() }));
    }
    assert.equal(count(statusesOf(results), "OK"), RATE);
  });

  test("failed IDOR probes are rate-limited too (cannot brute-force task IDs)", async () => {
    const victim = await createUser({ label: "victim" });
    const attacker = await createUser({ label: "prober" });
    await createTaskAs(victim, "secret");
    const results = [];
    for (let i = 0; i < RATE + 5; i++) {
      const guess = i.toString(16).padStart(32, "0");
      results.push(await as(attacker)("deleteTask", { taskId: guess }));
    }
    const s = statusesOf(results);
    assert.equal(count(s, "NOT_FOUND"), RATE);
    assert.equal(count(s, "RESOURCE_EXHAUSTED"), 5);
  });

  test("limit resets after the window (simulated) and the user can continue", async () => {
    const u = await createUser({ label: "reset" });
    for (let i = 0; i < RATE; i++) await as(u)("createTask", { title: `r${i}`, requestId: newRequestId() });
    assert.equal((await as(u)("createTask", { title: "x", requestId: newRequestId() })).error?.status, "RESOURCE_EXHAUSTED");
    await resetRateWindow(u.uid);
    assert.equal((await as(u)("createTask", { title: "x", requestId: newRequestId() })).status, 200);
  });

  test("one user's limit does not affect another user", async () => {
    const a = await createUser({ label: "lim-a" });
    const b = await createUser({ label: "lim-b" });
    for (let i = 0; i < RATE; i++) await as(a)("createTask", { title: "x", requestId: newRequestId() });
    assert.equal((await as(b)("createTask", { title: "x", requestId: newRequestId() })).status, 200);
  });
});

describe("Per-user task cap", () => {
  test(`a user cannot own more than ${CAP} tasks`, async () => {
    const u = await createUser({ label: "cap" });
    for (let i = 0; i < CAP; i++) {
      if (i > 0 && i % RATE === 0) await resetRateWindow(u.uid);
      const r = await as(u)("createTask", { title: `c${i}`, requestId: newRequestId() });
      assert.equal(r.status, 200, `task ${i + 1}`);
    }
    const r = await as(u)("createTask", { title: "over cap", requestId: newRequestId() });
    assert.equal(r.error?.status, "RESOURCE_EXHAUSTED");
    assert.match(r.error.message, /at most 25 tasks/);
    assert.equal((await tasksOf(u.uid)).length, CAP);
  });

  test("parallel creates at the cap boundary cannot overshoot", async () => {
    const u = await createUser({ label: "capburst" });
    for (let i = 0; i < CAP - 1; i++) {
      if (i > 0 && i % RATE === 0) await resetRateWindow(u.uid);
      await as(u)("createTask", { title: `c${i}`, requestId: newRequestId() });
    }
    await resetRateWindow(u.uid);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => as(u)("createTask", { title: "race", requestId: newRequestId() })),
    );
    const docs = await tasksOf(u.uid);
    assert.ok(docs.length <= CAP, `owns ${docs.length} tasks`);
    assert.equal((await statsOf(u.uid)).taskCount, docs.length);
    const cs = statusesOf(results);
    console.log(`    cap race: ${count(cs, "OK")} of 10 succeeded, final count ${docs.length}`);
    assert.ok(cs.every((x) => ["OK", "RESOURCE_EXHAUSTED", "ABORTED", "EMU_RESET"].includes(x)), `unexpected: ${[...new Set(cs)]}`);
    assert.equal(docs.length, CAP);
  });

  test("deleting frees a slot", async () => {
    const u = await createUser({ label: "capfree" });
    const ids = [];
    for (let i = 0; i < CAP; i++) {
      if (i > 0 && i % RATE === 0) await resetRateWindow(u.uid);
      ids.push(await createTaskAs(u, `f${i}`));
    }
    await resetRateWindow(u.uid);
    assert.equal((await as(u)("deleteTask", { taskId: ids[0] })).status, 200);
    assert.equal((await as(u)("createTask", { title: "fits now", requestId: newRequestId() })).status, 200);
  });
});

describe("Concurrent operations on the same task stay consistent", () => {
  test("10 parallel toggles: final state matches number of successful toggles", async () => {
    const u = await createUser({ label: "toggle" });
    const id = await createTaskAs(u, "flip me");
    const results = await Promise.all(Array.from({ length: 10 }, () => as(u)("toggleTask", { taskId: id })));
    const ok = results.filter((r) => r.status === 200).length;
    assert.ok(statusesOf(results).every((x) => ["OK", "ABORTED", "EMU_RESET"].includes(x)));
    const [doc] = await tasksOf(u.uid);
    assert.equal(doc.completed, ok % 2 === 1, `ok=${ok}`);
  });

  test("parallel double-delete: only one succeeds, counter decremented once", async () => {
    const u = await createUser({ label: "dbl" });
    const id = await createTaskAs(u, "delete twice");
    await createTaskAs(u, "keep");
    const results = await Promise.all([as(u)("deleteTask", { taskId: id }), as(u)("deleteTask", { taskId: id })]);
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal((await statsOf(u.uid)).taskCount, 1);
  });

  test("parallel edit + delete: task is not resurrected", async () => {
    const u = await createUser({ label: "race" });
    const id = await createTaskAs(u, "race");
    await Promise.all([
      as(u)("editTask", { taskId: id, title: "edited" }),
      as(u)("deleteTask", { taskId: id }),
      as(u)("toggleTask", { taskId: id }),
    ]);
    const docs = await tasksOf(u.uid);
    assert.equal(docs.length, 0);
    assert.equal((await statsOf(u.uid)).taskCount, 0);
  });

  test("Account B racing Account A's own operations still cannot modify A's task", async () => {
    const a = await createUser({ label: "ra" });
    const b = await createUser({ label: "rb" });
    const id = await createTaskAs(a, "A only");
    const results = await Promise.all([
      ...Array.from({ length: 5 }, () => as(b)("editTask", { taskId: id, title: "B wins" })),
      as(a)("toggleTask", { taskId: id }),
    ]);
    assert.ok(results.slice(0, 5).every((r) => r.error?.status === "NOT_FOUND"));
    const [doc] = await tasksOf(a.uid);
    assert.equal(doc.title, "A only");
  });
});
