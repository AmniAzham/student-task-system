// Suite 2: authentication, App Check and email-verification enforcement in
// the Cloud Functions, tested with raw HTTP calls (no frontend involved).
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import {
  callFn, createUser, createTaskAs, clearAuth, clearFirestore, setEmailVerificationRequired,
  newRequestId, tasksOf,
} from "./helpers.mjs";

const FUNCTIONS = ["createTask", "toggleTask", "editTask", "deleteTask"];
let alice, unverifiedUser, aliceTask;

before(async () => {
  await clearAuth();
  await clearFirestore();
  await setEmailVerificationRequired(true);
  alice = await createUser({ label: "alice" });
  unverifiedUser = await createUser({ label: "unverified", verified: false });
  aliceTask = await createTaskAs(alice, "Alice's private task");
});

const sampleData = (fn) => ({
  createTask: { title: "x", requestId: newRequestId() },
  toggleTask: { taskId: aliceTask },
  editTask: { taskId: aliceTask, title: "hacked" },
  deleteTask: { taskId: aliceTask },
})[fn];

describe("Unauthenticated requests are rejected", () => {
  for (const fn of FUNCTIONS) {
    test(`${fn}: no Authorization header -> UNAUTHENTICATED`, async () => {
      const r = await callFn(fn, sampleData(fn));
      assert.equal(r.status, 401);
      assert.equal(r.error.status, "UNAUTHENTICATED");
    });
  }
  test("malformed bearer token is rejected", async () => {
    const r = await callFn("createTask", sampleData("createTask"), { authorization: "Bearer not-a-jwt" });
    assert.equal(r.status, 401);
  });
  test("Alice's task is untouched after all anonymous attempts", async () => {
    const [t] = await tasksOf(alice.uid);
    assert.equal(t.title, "Alice's private task");
    assert.equal(t.completed, false);
  });
});

describe("App Check is enforced (REQUIRE_APP_CHECK=true in this environment)", () => {
  for (const fn of FUNCTIONS) {
    test(`${fn}: signed-in caller WITHOUT App Check token -> rejected`, async () => {
      const r = await callFn(fn, sampleData(fn), { idToken: alice.idToken, appCheck: false });
      assert.equal(r.status, 400);
      assert.equal(r.error.status, "FAILED_PRECONDITION");
      assert.match(r.error.message, /verified app/);
    });
  }
  test("no task was created or changed by App-Check-less calls", async () => {
    const tasks = await tasksOf(alice.uid);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].title, "Alice's private task");
  });
  test("same call WITH an App Check token succeeds (control test)", async () => {
    const r = await callFn("toggleTask", { taskId: aliceTask }, { idToken: alice.idToken });
    assert.equal(r.status, 200);
    assert.equal(r.result.completed, true);
  });
});

describe("Email verification (configurable)", () => {
  test("required: unverified user is blocked from every function", async () => {
    await setEmailVerificationRequired(true);
    for (const fn of FUNCTIONS) {
      const r = await callFn(fn, sampleData(fn), { idToken: unverifiedUser.idToken });
      assert.equal(r.error?.status, "PERMISSION_DENIED", fn);
    }
  });
  test("config document missing => still required (secure default)", async () => {
    await setEmailVerificationRequired(undefined);
    const r = await callFn("createTask", { title: "x", requestId: newRequestId() }, { idToken: unverifiedUser.idToken });
    assert.equal(r.error?.status, "PERMISSION_DENIED");
  });
  test("disabled: unverified user can create their own task", async () => {
    await setEmailVerificationRequired(false);
    const r = await callFn("createTask", { title: "demo", requestId: newRequestId() }, { idToken: unverifiedUser.idToken });
    assert.equal(r.status, 200);
    assert.equal((await tasksOf(unverifiedUser.uid)).length, 1);
  });
  test("disabled: unverified user still cannot touch someone else's task", async () => {
    await setEmailVerificationRequired(false);
    const r = await callFn("deleteTask", { taskId: aliceTask }, { idToken: unverifiedUser.idToken });
    assert.equal(r.error?.status, "NOT_FOUND");
    assert.equal((await tasksOf(alice.uid)).length, 1);
    await setEmailVerificationRequired(true);
  });
});
