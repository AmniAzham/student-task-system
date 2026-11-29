// Suite 1: Firestore Security Rules, tested INDEPENDENTLY of the Cloud Functions.
// Uses the official @firebase/rules-unit-testing library with the real rules
// engine in the Firestore emulator. These are the checks a browser hits when it
// talks to Firestore directly (e.g. an attacker using DevTools).
import { test, describe, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { PROJECT } from "./helpers.mjs";

let env;
const A = "alice-uid";
const B = "bob-uid";

const verified = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true }).firestore();
const unverified = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: false }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

async function seed(fn) {
  await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore()));
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") },
  });
});
after(async () => env && env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await db.doc("config/security").set({ requireEmailVerification: true });
    await db.doc("tasks/taskA1").set({ uid: A, title: "Alice task", completed: false, createdAt: new Date() });
    await db.doc("tasks/taskB1").set({ uid: B, title: "Bob task", completed: false, createdAt: new Date() });
    await db.doc(`userStats/${A}`).set({ taskCount: 1, windowStart: 0, windowCount: 0 });
  });
});

describe("Rules: reading tasks", () => {
  test("owner can read their own task", async () => {
    await assertSucceeds(verified(A).doc("tasks/taskA1").get());
  });
  test("unauthenticated user cannot read any task", async () => {
    await assertFails(anon().doc("tasks/taskA1").get());
  });
  test("Account B cannot read Account A's task (IDOR via direct get)", async () => {
    await assertFails(verified(B).doc("tasks/taskA1").get());
  });
  test("owner can query their own tasks with where(uid == self)", async () => {
    await assertSucceeds(verified(A).collection("tasks").where("uid", "==", A).get());
  });
  test("query WITHOUT a uid filter is rejected (cannot list everyone's tasks)", async () => {
    await assertFails(verified(A).collection("tasks").get());
  });
  test("Account B cannot query for Account A's tasks", async () => {
    await assertFails(verified(B).collection("tasks").where("uid", "==", A).get());
  });
  test("reading a non-existent task id is denied (no existence oracle)", async () => {
    await assertFails(verified(B).doc("tasks/does-not-exist").get());
  });
});

describe("Rules: browser cannot write to Firestore directly", () => {
  test("owner cannot create a task directly (even well-formed)", async () => {
    await assertFails(verified(A).doc("tasks/new1").set({ uid: A, title: "x", completed: false }));
  });
  test("user cannot create a task claiming another user's uid", async () => {
    await assertFails(verified(B).doc("tasks/forged").set({ uid: A, title: "planted", completed: false }));
  });
  test("owner cannot update their own task directly", async () => {
    await assertFails(verified(A).doc("tasks/taskA1").update({ completed: true }));
  });
  test("owner cannot change the uid of their task (ownership transfer)", async () => {
    await assertFails(verified(A).doc("tasks/taskA1").update({ uid: B }));
  });
  test("owner cannot delete their own task directly", async () => {
    await assertFails(verified(A).doc("tasks/taskA1").delete());
  });
  test("Account B cannot update or delete Account A's task directly", async () => {
    await assertFails(verified(B).doc("tasks/taskA1").update({ title: "hacked" }));
    await assertFails(verified(B).doc("tasks/taskA1").delete());
  });
  test("unauthenticated user cannot write", async () => {
    await assertFails(anon().doc("tasks/x").set({ uid: "x", title: "x" }));
  });
});

describe("Rules: server-only data (privilege escalation attempts)", () => {
  test("user cannot read or reset their own rate-limit counters", async () => {
    await assertFails(verified(A).doc(`userStats/${A}`).get());
    await assertFails(verified(A).doc(`userStats/${A}`).set({ windowCount: 0, taskCount: 0 }));
  });
  test("user cannot read another user's stats", async () => {
    await assertFails(verified(B).doc(`userStats/${A}`).get());
  });
  test("signed-in user can read config/security but cannot change it", async () => {
    await assertSucceeds(verified(A).doc("config/security").get());
    await assertFails(verified(A).doc("config/security").set({ requireEmailVerification: false }));
    await assertFails(verified(A).doc("config/security").update({ requireEmailVerification: false }));
    await assertFails(verified(A).doc("config/security").delete());
  });
  test("anonymous user cannot read config", async () => {
    await assertFails(anon().doc("config/security").get());
  });
  test("cannot list the config collection or create other config docs", async () => {
    await assertFails(verified(A).collection("config").get());
    await assertFails(verified(A).doc("config/roles").set({ admin: A }));
  });
  test("unknown collections are denied (e.g. users/admins)", async () => {
    await assertFails(verified(A).doc(`users/${A}`).set({ role: "admin" }));
    await assertFails(verified(A).doc("admins/x").get());
  });
});

describe("Rules: configurable email verification", () => {
  test("required: unverified owner cannot read own tasks", async () => {
    await assertFails(unverified(A).doc("tasks/taskA1").get());
    await assertFails(unverified(A).collection("tasks").where("uid", "==", A).get());
  });
  test("config document missing => verification still required (secure default)", async () => {
    await seed((db) => db.doc("config/security").delete());
    await assertFails(unverified(A).doc("tasks/taskA1").get());
    await assertSucceeds(verified(A).doc("tasks/taskA1").get());
  });
  test("disabled: unverified owner can read own tasks, but still not others'", async () => {
    await seed((db) => db.doc("config/security").set({ requireEmailVerification: false }));
    await assertSucceeds(unverified(A).doc("tasks/taskA1").get());
    await assertFails(unverified(B).doc("tasks/taskA1").get());
  });
  test("non-boolean config value is treated as 'required'", async () => {
    await seed((db) => db.doc("config/security").set({ requireEmailVerification: "no" }));
    await assertFails(unverified(A).doc("tasks/taskA1").get());
  });
});
