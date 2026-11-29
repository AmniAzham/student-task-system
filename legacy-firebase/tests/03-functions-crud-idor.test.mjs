// Suite 3: normal operations work, and Account B cannot read, edit, toggle or
// delete Account A's tasks (Broken Access Control / IDOR), via the functions
// OR via Firestore directly.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import {
  callFn, as, createUser, createTaskAs, clearAuth, clearFirestore, setEmailVerificationRequired,
  newRequestId, tasksOf, statsOf, adminDb, firestoreRest,
} from "./helpers.mjs";

let alice, bob;

before(async () => {
  await clearAuth();
  await clearFirestore();
  await setEmailVerificationRequired(true);
  alice = await createUser({ label: "alice" });
  bob = await createUser({ label: "bob" });
});

describe("Functional: create / toggle / edit / delete", () => {
  let taskId;
  test("createTask stores a task owned by the caller, server-controlled fields", async () => {
    const r = await as(alice)("createTask", { title: "  Complete lab report  ", requestId: newRequestId() });
    assert.equal(r.status, 200);
    assert.equal(r.result.success, true);
    taskId = r.result.taskId;
    const doc = (await adminDb.doc(`tasks/${taskId}`).get()).data();
    assert.equal(doc.uid, alice.uid, "uid comes from the verified token");
    assert.equal(doc.title, "Complete lab report", "title is trimmed");
    assert.equal(doc.completed, false, "new tasks always start pending");
    assert.ok(doc.createdAt?.toDate, "server timestamp set");
    assert.equal((await statsOf(alice.uid)).taskCount, 1);
  });
  test("toggleTask flips completed true -> false", async () => {
    assert.equal((await as(alice)("toggleTask", { taskId })).result.completed, true);
    assert.equal((await adminDb.doc(`tasks/${taskId}`).get()).get("completed"), true);
    assert.equal((await as(alice)("toggleTask", { taskId })).result.completed, false);
  });
  test("editTask changes the title", async () => {
    const r = await as(alice)("editTask", { taskId, title: "Deploy Cloud Functions" });
    assert.equal(r.status, 200);
    assert.equal((await adminDb.doc(`tasks/${taskId}`).get()).get("title"), "Deploy Cloud Functions");
  });
  test("deleteTask removes the task and decrements the counter", async () => {
    const r = await as(alice)("deleteTask", { taskId });
    assert.equal(r.status, 200);
    assert.equal((await adminDb.doc(`tasks/${taskId}`).get()).exists, false);
    assert.equal((await statsOf(alice.uid)).taskCount, 0);
  });
  test("operating on a deleted task returns NOT_FOUND", async () => {
    const r = await as(alice)("toggleTask", { taskId });
    assert.equal(r.error.status, "NOT_FOUND");
  });
  test("duplicate submit (same requestId twice) creates only ONE task", async () => {
    const requestId = newRequestId();
    const [r1, r2] = await Promise.all([
      as(alice)("createTask", { title: "Once", requestId }),
      as(alice)("createTask", { title: "Once", requestId }),
    ]);
    assert.equal(r1.result.taskId, r2.result.taskId);
    const tasks = (await tasksOf(alice.uid)).filter((t) => t.title === "Once");
    assert.equal(tasks.length, 1);
    assert.equal((await statsOf(alice.uid)).taskCount, 1);
  });
});

describe("IDOR: Account B vs Account A's task (via Cloud Functions)", () => {
  let aliceTask;
  before(async () => {
    aliceTask = await createTaskAs(alice, "Alice secret task");
  });

  test("B cannot toggle A's task", async () => {
    const r = await as(bob)("toggleTask", { taskId: aliceTask });
    assert.equal(r.error.status, "NOT_FOUND");
  });
  test("B cannot edit A's task", async () => {
    const r = await as(bob)("editTask", { taskId: aliceTask, title: "pwned by bob" });
    assert.equal(r.error.status, "NOT_FOUND");
  });
  test("B cannot delete A's task", async () => {
    const r = await as(bob)("deleteTask", { taskId: aliceTask });
    assert.equal(r.error.status, "NOT_FOUND");
  });
  test("A's task is completely unchanged after B's attempts", async () => {
    const doc = (await adminDb.doc(`tasks/${aliceTask}`).get()).data();
    assert.equal(doc.title, "Alice secret task");
    assert.equal(doc.completed, false);
    assert.equal(doc.uid, alice.uid);
  });
  test("response for someone else's task is IDENTICAL to a non-existent task (no ID oracle)", async () => {
    const other = await as(bob)("deleteTask", { taskId: aliceTask });
    const missing = await as(bob)("deleteTask", { taskId: "0".repeat(32) });
    assert.deepEqual(other.body, missing.body);
    assert.equal(other.status, missing.status);
  });
  test("B cannot claim A's task by sending uid in the request", async () => {
    const r = await as(bob)("toggleTask", { taskId: aliceTask, uid: alice.uid });
    assert.equal(r.error.status, "INVALID_ARGUMENT");
  });
  test("B's ownership probes count against B's rate limit", async () => {
    const before = (await statsOf(bob.uid)).windowCount || 0;
    await as(bob)("toggleTask", { taskId: aliceTask });
    const after = (await statsOf(bob.uid)).windowCount;
    assert.equal(after, before + 1);
  });
});

describe("IDOR: Account B vs Account A's task (directly via Firestore REST)", () => {
  let aliceTask;
  before(async () => {
    aliceTask = await createTaskAs(alice, "Alice REST target");
  });
  test("B cannot GET A's task document", async () => {
    const r = await firestoreRest("GET", `/tasks/${aliceTask}`, bob.idToken);
    assert.equal(r.status, 403);
  });
  test("B cannot PATCH A's task document", async () => {
    const r = await firestoreRest("PATCH", `/tasks/${aliceTask}`, bob.idToken,
      { fields: { title: { stringValue: "hacked" }, uid: { stringValue: bob.uid } } });
    assert.equal(r.status, 403);
  });
  test("B cannot DELETE A's task document", async () => {
    const r = await firestoreRest("DELETE", `/tasks/${aliceTask}`, bob.idToken);
    assert.equal(r.status, 403);
  });
  test("A cannot write her OWN task directly either (writes only via functions)", async () => {
    const r = await firestoreRest("PATCH", `/tasks/${aliceTask}?updateMask.fieldPaths=completed`, alice.idToken,
      { fields: { completed: { booleanValue: true } } });
    assert.equal(r.status, 403);
  });
  test("A cannot create a task directly with POST", async () => {
    const r = await firestoreRest("POST", `/tasks`, alice.idToken,
      { fields: { uid: { stringValue: alice.uid }, title: { stringValue: "direct" }, completed: { booleanValue: false } } });
    assert.equal(r.status, 403);
  });
  test("A can read her own task directly (reads are allowed for owners)", async () => {
    const r = await firestoreRest("GET", `/tasks/${aliceTask}`, alice.idToken);
    assert.equal(r.status, 200);
  });
  test("B listing the whole tasks collection is denied", async () => {
    const r = await firestoreRest("GET", `/tasks`, bob.idToken);
    assert.equal(r.status, 403);
  });
  test("anonymous REST read is denied", async () => {
    const r = await firestoreRest("GET", `/tasks/${aliceTask}`, null);
    assert.equal(r.status, 403);
  });
  test("A's REST target still intact", async () => {
    const doc = (await adminDb.doc(`tasks/${aliceTask}`).get()).data();
    assert.equal(doc.title, "Alice REST target");
    assert.equal(doc.completed, false);
  });
});

describe("Two-account isolation (the assignment demo, at API level)", () => {
  test("each account sees only its own tasks", async () => {
    await createTaskAs(bob, "Bob task");
    const aliceView = await firestoreRest("POST", ":runQuery", alice.idToken, {
      structuredQuery: {
        from: [{ collectionId: "tasks" }],
        where: { fieldFilter: { field: { fieldPath: "uid" }, op: "EQUAL", value: { stringValue: alice.uid } } },
      },
    });
    assert.equal(aliceView.status, 200);
    const owners = aliceView.body.filter((x) => x.document).map((x) => x.document.fields.uid.stringValue);
    assert.ok(owners.length > 0);
    assert.ok(owners.every((u) => u === alice.uid));

    const bobSnoop = await firestoreRest("POST", ":runQuery", bob.idToken, {
      structuredQuery: {
        from: [{ collectionId: "tasks" }],
        where: { fieldFilter: { field: { fieldPath: "uid" }, op: "EQUAL", value: { stringValue: alice.uid } } },
      },
    });
    assert.equal(bobSnoop.status, 403);
  });
});
