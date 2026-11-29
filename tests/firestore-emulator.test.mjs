// Integration tests against the local Firestore emulator.
//   npm run test:emulator
// Part 1: the REAL Firestore REST repo used by the Edge Functions
//         (transactions, preconditions, concurrency, ownership).
// Part 2: the REAL firestore.rules file (what a browser/attacker can do directly).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, orderBy, getDocs,
} from "firebase/firestore";
import { createFirestoreRepo } from "../supabase/functions/_shared/firestore.ts";

const PROJECT = "demo-test";
const EMU = "http://127.0.0.1:8080";
const ROOT = `${EMU}/v1/projects/${PROJECT}/databases/(default)/documents`;
const ALICE = "aliceUid0000000000000000001";
const BOB = "bobUid000000000000000000002";
const hex = () => crypto.randomUUID().replaceAll("-", "");

// "Bearer owner" = admin access on the emulator (like the service account in production).
const repo = createFirestoreRepo({ projectId: PROJECT, getAccessToken: async () => "owner", baseUrl: `${EMU}/v1` });
const LIMITS = { ratePerMinute: 1000, maxTasks: 1000 };

async function adminGet(path) {
  const r = await fetch(`${ROOT}/${path}`, { headers: { Authorization: "Bearer owner" } });
  return r.status === 404 ? null : (await r.json()).fields;
}
async function clearAll() {
  await fetch(`${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
}

describe("Firestore REST repo (Edge Function data layer)", () => {
  before(clearAll);

  test("create writes owner uid from server, completed=false, server timestamps, stats", async () => {
    const id = hex();
    const out = await repo.createTask(ALICE, id, "Write report", LIMITS);
    assert.equal(out.kind, "created");
    const f = await adminGet(`tasks/${id}`);
    assert.equal(f.uid.stringValue, ALICE);
    assert.equal(f.title.stringValue, "Write report");
    assert.equal(f.completed.booleanValue, false);
    assert.ok(f.createdAt.timestampValue && f.updatedAt.timestampValue, "server timestamps");
    assert.deepEqual(Object.keys(f).sort(), ["completed", "createdAt", "title", "uid", "updatedAt"]);
    assert.equal((await adminGet(`userStats/${ALICE}`)).taskCount.integerValue, "1");
  });

  test("duplicate create (same id) writes nothing new", async () => {
    const id = hex();
    await repo.createTask(ALICE, id, "Once", LIMITS);
    const before = await adminGet(`userStats/${ALICE}`);
    const out = await repo.createTask(ALICE, id, "Once", LIMITS);
    assert.equal(out.kind, "duplicate");
    assert.deepEqual(await adminGet(`userStats/${ALICE}`), before);
  });

  test("toggle / edit / delete by owner", async () => {
    const id = hex();
    await repo.createTask(ALICE, id, "T", LIMITS);
    assert.equal((await repo.mutateTask(ALICE, id, { type: "toggle" }, LIMITS)).task.completed, true);
    assert.equal((await adminGet(`tasks/${id}`)).completed.booleanValue, true);
    await repo.mutateTask(ALICE, id, { type: "edit", title: "New" }, LIMITS);
    assert.equal((await adminGet(`tasks/${id}`)).title.stringValue, "New");
    const countBefore = Number((await adminGet(`userStats/${ALICE}`)).taskCount.integerValue);
    assert.equal((await repo.mutateTask(ALICE, id, { type: "delete" }, LIMITS)).kind, "deleted");
    assert.equal(await adminGet(`tasks/${id}`), null);
    assert.equal(Number((await adminGet(`userStats/${ALICE}`)).taskCount.integerValue), countBefore - 1);
  });

  test("IDOR: Bob cannot toggle/edit/delete Alice's task; document unchanged", async () => {
    const id = hex();
    await repo.createTask(ALICE, id, "Alice only", LIMITS);
    for (const m of [{ type: "toggle" }, { type: "edit", title: "pwned" }, { type: "delete" }]) {
      assert.equal((await repo.mutateTask(BOB, id, m, LIMITS)).kind, "not-owner", m.type);
    }
    const f = await adminGet(`tasks/${id}`);
    assert.deepEqual([f.uid.stringValue, f.title.stringValue, f.completed.booleanValue], [ALICE, "Alice only", false]);
  });

  test("missing task -> not-found", async () => {
    assert.equal((await repo.mutateTask(ALICE, hex(), { type: "toggle" }, LIMITS)).kind, "not-found");
  });

  // Under heavy contention some requests give up with 409 "aborted" (safe:
  // nothing written). The security property: NEVER more than the limit, and
  // the counters always match what was actually written.
  async function burst(n, limits) {
    const uid = "burst" + hex().slice(0, 16);
    const outs = await Promise.allSettled(Array.from({ length: n }, () => repo.createTask(uid, hex(), "x", limits)));
    const kinds = outs.map((o) => (o.status === "fulfilled" ? o.value.kind : o.reason?.code));
    const created = kinds.filter((k) => k === "created").length;
    const listed = await fetch(`${EMU}/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`, {
      method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
      body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "tasks" }], where: { fieldFilter: { field: { fieldPath: "uid" }, op: "EQUAL", value: { stringValue: uid } } } } }),
    }).then((r) => r.json());
    const stored = listed.filter((x) => x.document).length;
    const stats = await adminGet(`userStats/${uid}`);
    return { kinds, created, stored, taskCount: Number(stats?.taskCount?.integerValue ?? 0) };
  }

  test("CONCURRENCY: 25 parallel creates, rate limit 10 -> never more than 10", async () => {
    const r = await burst(25, { ratePerMinute: 10, maxTasks: 1000 });
    assert.ok(r.created >= 1 && r.created <= 10, JSON.stringify(r));
    assert.equal(r.stored, r.created, "documents written == successes");
    assert.equal(r.taskCount, r.created, "counter consistent");
    assert.ok(r.kinds.every((k) => ["created", "rate-limited", "aborted"].includes(k)), JSON.stringify(r.kinds));
  });

  test("CONCURRENCY: 15 parallel creates, cap 5 -> never more than 5", async () => {
    const r = await burst(15, { ratePerMinute: 1000, maxTasks: 5 });
    assert.ok(r.created >= 1 && r.created <= 5, JSON.stringify(r));
    assert.equal(r.stored, r.created);
    assert.equal(r.taskCount, r.created);
  });

  test("sequential creates past the rate limit -> exactly the limit", async () => {
    const uid = "seq" + hex().slice(0, 16);
    const kinds = [];
    for (let i = 0; i < 6; i++) kinds.push((await repo.createTask(uid, hex(), "x", { ratePerMinute: 4, maxTasks: 1000 })).kind);
    assert.deepEqual(kinds, ["created", "created", "created", "created", "rate-limited", "rate-limited"]);
  });

  test("CONCURRENCY: 10 parallel toggles -> no lost updates (even count => false)", async () => {
    const id = hex();
    await repo.createTask(ALICE, id, "flip", LIMITS);
    const outs = await Promise.allSettled(Array.from({ length: 10 }, () => repo.mutateTask(ALICE, id, { type: "toggle" }, LIMITS)));
    const ok = outs.filter((o) => o.status === "fulfilled").length;
    const f = await adminGet(`tasks/${id}`);
    assert.equal(f.completed.booleanValue, ok % 2 === 1, `${ok} toggles succeeded`);
  });
});

describe("Firestore Security Rules (direct browser access)", () => {
  let env;
  const aliceTask = "a".repeat(32);
  const bobTask = "b".repeat(32);

  before(async () => {
    await clearAll();
    env = await initializeTestEnvironment({
      projectId: PROJECT,
      firestore: { rules: readFileSync("firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 },
    });
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `tasks/${aliceTask}`), { uid: ALICE, title: "A", completed: false, createdAt: new Date() });
      await setDoc(doc(db, `tasks/${bobTask}`), { uid: BOB, title: "B", completed: false, createdAt: new Date() });
      await setDoc(doc(db, `userStats/${ALICE}`), { taskCount: 1, windowStart: 0, windowCount: 0 });
    });
  });
  after(async () => { await env?.cleanup(); });

  const alice = () => env.authenticatedContext(ALICE, { email_verified: true }).firestore();
  const aliceUnverified = () => env.authenticatedContext(ALICE, { email_verified: false }).firestore();
  const anon = () => env.unauthenticatedContext().firestore();

  test("Alice can read her own task and query her own tasks", async () => {
    await assertSucceeds(getDoc(doc(alice(), `tasks/${aliceTask}`)));
    await assertSucceeds(getDocs(query(collection(alice(), "tasks"), where("uid", "==", ALICE), orderBy("createdAt", "desc"))));
  });
  test("Alice CANNOT read Bob's task (get)", async () => {
    await assertFails(getDoc(doc(alice(), `tasks/${bobTask}`)));
  });
  test("Alice CANNOT query Bob's tasks or list all tasks", async () => {
    await assertFails(getDocs(query(collection(alice(), "tasks"), where("uid", "==", BOB))));
    await assertFails(getDocs(collection(alice(), "tasks")));
  });
  test("unverified and anonymous users cannot read tasks", async () => {
    await assertFails(getDoc(doc(aliceUnverified(), `tasks/${aliceTask}`)));
    await assertFails(getDoc(doc(anon(), `tasks/${aliceTask}`)));
    await assertFails(getDocs(collection(anon(), "tasks")));
  });
  test("browser writes are DENIED, even on own tasks (must use Edge Functions)", async () => {
    await assertFails(setDoc(doc(alice(), `tasks/${hex()}`), { uid: ALICE, title: "direct", completed: false }));
    await assertFails(addDoc(collection(alice(), "tasks"), { uid: ALICE, title: "direct" }));
    await assertFails(updateDoc(doc(alice(), `tasks/${aliceTask}`), { completed: true }));
    await assertFails(updateDoc(doc(alice(), `tasks/${aliceTask}`), { uid: BOB }));
    await assertFails(deleteDoc(doc(alice(), `tasks/${aliceTask}`)));
    await assertFails(deleteDoc(doc(alice(), `tasks/${bobTask}`)));
  });
  test("rate-limit counters and config cannot be read or changed by the browser", async () => {
    await assertFails(getDoc(doc(alice(), `userStats/${ALICE}`)));
    await assertFails(setDoc(doc(alice(), `userStats/${ALICE}`), { windowCount: 0 }));
    await assertFails(setDoc(doc(alice(), "config/security"), { requireEmailVerification: false }));
  });
  test("any other collection is denied", async () => {
    await assertFails(getDoc(doc(alice(), "users/x")));
    await assertFails(setDoc(doc(alice(), "anything/x"), { a: 1 }));
  });
});
