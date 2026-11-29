// Suite 4: manipulated task IDs, malicious/oversized input, injection-style
// payloads and privilege-escalation attempts through extra fields.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import {
  callFn, as, createUser, createTaskAs, clearAuth, clearFirestore, setEmailVerificationRequired,
  newRequestId, tasksOf, adminDb,
} from "./helpers.mjs";

let alice, bob, aliceTask, call;

before(async () => {
  await clearAuth();
  await clearFirestore();
  await setEmailVerificationRequired(true);
  alice = await createUser({ label: "alice" });
  bob = await createUser({ label: "bob" });
  aliceTask = await createTaskAs(alice, "Alice task");
  call = as(bob);
});

const MANIPULATED_IDS = [
  ["path traversal", "../config/security"],
  ["nested path", `tasks/${"a".repeat(32)}`],
  ["slash", "abc/def"],
  ["empty", ""],
  ["whitespace", "   "],
  ["upper-case hex", "A".repeat(32)],
  ["too short", "a".repeat(31)],
  ["too long", "a".repeat(33)],
  ["Firestore reserved id", "__name__"],
  ["dots", ".."],
  ["unicode", "ａ".repeat(32)],
  ["null byte", "a".repeat(31) + "\u0000"],
  ["number", 12345],
  ["null", null],
  ["boolean", true],
  ["array", [aliceTask]],
  ["object (NoSQL operator style)", { $ne: "" }],
  ["huge string (1 MB)", "a".repeat(1024 * 1024)],
];

describe("Manipulated task IDs are rejected before touching the database", () => {
  for (const fn of ["toggleTask", "deleteTask"]) {
    for (const [label, taskId] of MANIPULATED_IDS) {
      test(`${fn}: ${label}`, async () => {
        const r = await call(fn, { taskId });
        assert.equal(r.error?.status, "INVALID_ARGUMENT", JSON.stringify(r.body).slice(0, 200));
      });
    }
  }
  for (const [label, taskId] of MANIPULATED_IDS.slice(0, 6)) {
    test(`editTask: ${label}`, async () => {
      const r = await call("editTask", { taskId, title: "x" });
      assert.equal(r.error?.status, "INVALID_ARGUMENT");
    });
  }
  test("config/security and Alice's task still intact", async () => {
    assert.equal((await adminDb.doc("config/security").get()).get("requireEmailVerification"), true);
    assert.equal((await tasksOf(alice.uid)).length, 1);
  });
});

describe("Title validation (server-side)", () => {
  const BAD_TITLES = [
    ["empty", ""],
    ["only spaces", "     "],
    ["101 characters", "x".repeat(101)],
    ["very long (10k)", "x".repeat(10000)],
    ["number", 42],
    ["null", null],
    ["object", { toString: "x" }],
    ["array", ["a"]],
    ["control character", "hello\u0007world"],
    ["newline", "line1\nline2"],
    ["right-to-left override (spoofing)", "invoice‮txt.exe"],
  ];
  for (const [label, title] of BAD_TITLES) {
    test(`createTask rejects ${label}`, async () => {
      const r = await call("createTask", { title, requestId: newRequestId() });
      assert.equal(r.error?.status, "INVALID_ARGUMENT");
    });
  }
  test("editTask rejects an over-long title on own task", async () => {
    const r = await as(alice)("editTask", { taskId: aliceTask, title: "y".repeat(101) });
    assert.equal(r.error?.status, "INVALID_ARGUMENT");
    assert.equal((await adminDb.doc(`tasks/${aliceTask}`).get()).get("title"), "Alice task");
  });
  test("exactly 100 characters (incl. emoji) is accepted", async () => {
    const title = "😀".repeat(50) + "a".repeat(50);
    const r = await call("createTask", { title, requestId: newRequestId() });
    assert.equal(r.status, 200);
  });
  test("Malay / non-English text is accepted", async () => {
    const r = await call("createTask", { title: "Siapkan laporan makmal — minggu 5", requestId: newRequestId() });
    assert.equal(r.status, 200);
  });
  test("XSS payload is stored as plain text (React renders it escaped; see e2e)", async () => {
    const payload = `<img src=x onerror="alert('xss')"><script>alert(1)</script>`;
    const r = await call("createTask", { title: payload, requestId: newRequestId() });
    assert.equal(r.status, 200);
    assert.equal((await adminDb.doc(`tasks/${r.result.taskId}`).get()).get("title"), payload);
  });
  test("SQL-injection style text is just text (Firestore has no SQL)", async () => {
    const payload = `'; DROP TABLE tasks; --`;
    const r = await call("createTask", { title: payload, requestId: newRequestId() });
    assert.equal(r.status, 200);
    assert.ok((await tasksOf(alice.uid)).length === 1, "other users' data unaffected");
  });
});

describe("Privilege escalation via extra / forged fields", () => {
  const EXTRA = [
    ["uid (create as another user)", () => ({ uid: alice.uid })],
    ["completed=true on create", () => ({ completed: true })],
    ["role=admin", () => ({ role: "admin" })],
    ["admin=true", () => ({ admin: true })],
    ["createdAt", () => ({ createdAt: "2000-01-01" })],
    ["__proto__", () => JSON.parse('{"__proto__": {"admin": true}}')],
  ];
  for (const [label, extra] of EXTRA) {
    test(`createTask rejects extra field: ${label}`, async () => {
      const r = await call("createTask", { title: "x", requestId: newRequestId(), ...extra() });
      assert.equal(r.error?.status, "INVALID_ARGUMENT");
    });
  }
  test("toggleTask rejects { completed: true } (cannot set arbitrary state)", async () => {
    const r = await as(alice)("toggleTask", { taskId: aliceTask, completed: true });
    assert.equal(r.error?.status, "INVALID_ARGUMENT");
  });
  test("editTask rejects uid change (cannot transfer ownership)", async () => {
    const r = await as(alice)("editTask", { taskId: aliceTask, title: "x", uid: bob.uid });
    assert.equal(r.error?.status, "INVALID_ARGUMENT");
    assert.equal((await adminDb.doc(`tasks/${aliceTask}`).get()).get("uid"), alice.uid);
  });
  test("no task anywhere was created with Alice's uid by Bob", async () => {
    const aliceTasks = await tasksOf(alice.uid);
    assert.equal(aliceTasks.length, 1);
  });
});

describe("Malformed requests", () => {
  const BAD_BODIES = [
    ["missing data", JSON.stringify({})],
    ["data is null", JSON.stringify({ data: null })],
    ["data is an array", JSON.stringify({ data: ["x"] })],
    ["data is a string", JSON.stringify({ data: "title" })],
    ["missing requestId", JSON.stringify({ data: { title: "x" } })],
    ["bad requestId", JSON.stringify({ data: { title: "x", requestId: "1234" } })],
  ];
  for (const [label, rawBody] of BAD_BODIES) {
    test(`createTask: ${label} -> rejected, no 500`, async () => {
      const r = await callFn("createTask", undefined, { idToken: bob.idToken, rawBody });
      assert.ok(r.status === 400, `status ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
      assert.ok(!JSON.stringify(r.body).match(/stack|at \w+ \(/), "no stack trace leaked");
    });
  }
  test("invalid JSON body is rejected with 400 (before our code runs)", async () => {
    // In the EMULATOR, the 400 page is produced by firebase-tools' own body
    // parser and includes its stack trace. That is emulator tooling, not our
    // code; the production runtime is checked by scripts/prod-security-check.mjs.
    const r = await callFn("createTask", undefined, { idToken: bob.idToken, rawBody: "{not json" });
    assert.equal(r.status, 400);
  });
  test("GET instead of POST is rejected", async () => {
    const res = await fetch("http://127.0.0.1:5001/demo-test/asia-southeast1/createTask");
    assert.ok(res.status >= 400 && res.status < 500);
  });
  test("error messages never contain internal details", async () => {
    const r = await call("createTask", { title: "x", requestId: newRequestId(), evil: 1 });
    assert.equal(r.error.message, "Invalid request.");
  });
});
