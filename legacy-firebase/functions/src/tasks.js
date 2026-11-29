// Business logic for task operations. Every write happens inside a Firestore
// transaction that ALSO reads/updates the caller's userStats document. Because
// all of one user's writes touch that same document, Firestore serialises
// them, so concurrent requests cannot slip past the rate limit or task cap.
const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { RATE_LIMIT_PER_MINUTE, MAX_TASKS_PER_USER } = require("./config");
const { securityEvent } = require("./guards");

const WINDOW_MS = 60_000;

/**
 * Deterministic task ID derived from (uid, requestId). If the browser sends the
 * same create request twice (double-click, network retry), both map to the same
 * document, so no duplicate task is created. Including the uid means one user
 * can never produce (or guess into) another user's task ID space.
 */
function taskIdFor(uid, requestId) {
  return crypto.createHash("sha256").update(`${uid}:${requestId}`).digest("hex").slice(0, 32);
}

/**
 * Applies the fixed-window rate limit to the stats snapshot.
 * Returns the stats fields to write, or throws if the limit is exceeded.
 */
function nextRateWindow(stats, now) {
  const limit = RATE_LIMIT_PER_MINUTE.value();
  const windowStart = typeof stats.windowStart === "number" ? stats.windowStart : 0;
  const windowCount = typeof stats.windowCount === "number" ? stats.windowCount : 0;
  if (now - windowStart >= WINDOW_MS) {
    return { windowStart: now, windowCount: 1, limited: false };
  }
  if (windowCount >= limit) {
    return { windowStart, windowCount, limited: true };
  }
  return { windowStart, windowCount: windowCount + 1, limited: false };
}

function rateLimited(request, fn) {
  securityEvent("rate_limited", request, { fn });
  return new HttpsError("resource-exhausted", "Too many requests. Please wait a minute and try again.");
}

/**
 * Writes the caller's userStats inside the transaction.
 * If the document does not exist yet we use create(), NOT set(): when several
 * first-ever requests race, only one create() can win and the others are
 * retried by Firestore and then see the real counters. (A set()/merge here let
 * a parallel burst from a brand-new account bypass the rate limit; found by
 * the concurrency test suite and fixed.)
 */
function writeStats(tx, statsRef, statsSnap, fields) {
  if (statsSnap.exists) {
    tx.update(statsRef, fields);
  } else {
    tx.create(statsRef, { taskCount: 0, windowStart: 0, windowCount: 0, ...fields });
  }
}

/**
 * Runs a transaction and converts Firestore errors into safe client errors.
 * ALREADY_EXISTS (code 6) means a racing request created the same document
 * first (the stats counter, or a duplicate-submitted task). Re-running the
 * transaction makes it read the now-existing document and decide correctly.
 */
async function runTx(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getFirestore().runTransaction(fn, { maxAttempts: 5 });
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      const code = err && err.code;
      if ((code === 6 || code === "already-exists") && attempt < 4) continue;
      if (code === 10 || code === 6 || code === "aborted" || /contention|aborted/i.test(err && err.message)) {
        throw new HttpsError("aborted", "Too many simultaneous requests. Please try again.");
      }
      logger.error("tx.failed", { error: err && err.message, code });
      throw new HttpsError("internal", "Something went wrong. Please try again.");
    }
  }
}

async function createTask(request, uid, { title, requestId }) {
  const db = getFirestore();
  const taskId = taskIdFor(uid, requestId);
  const taskRef = db.collection("tasks").doc(taskId);
  const statsRef = db.collection("userStats").doc(uid);
  const now = Date.now();

  const outcome = await runTx(async (tx) => {
    const [statsSnap, taskSnap] = await Promise.all([tx.get(statsRef), tx.get(taskRef)]);

    // Same requestId sent again: return the existing task, write nothing.
    if (taskSnap.exists) return { duplicate: true };

    const stats = statsSnap.exists ? statsSnap.data() : {};
    const win = nextRateWindow(stats, now);
    if (win.limited) return { limited: true };

    const taskCount = typeof stats.taskCount === "number" ? stats.taskCount : 0;
    if (taskCount >= MAX_TASKS_PER_USER.value()) {
      // Still count the attempt against the rate limit.
      writeStats(tx, statsRef, statsSnap, { windowStart: win.windowStart, windowCount: win.windowCount });
      return { capReached: true };
    }

    tx.create(taskRef, {
      uid, // from the verified token, never from the client
      title,
      completed: false, // always starts pending; client cannot choose
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    writeStats(tx, statsRef, statsSnap, {
      taskCount: taskCount + 1,
      windowStart: win.windowStart,
      windowCount: win.windowCount,
    });
    return { created: true };
  });

  if (outcome.limited) throw rateLimited(request, "createTask");
  if (outcome.capReached) {
    securityEvent("task_cap_reached", request, { fn: "createTask" });
    throw new HttpsError("resource-exhausted",
      `You can have at most ${MAX_TASKS_PER_USER.value()} tasks. Delete some before adding more.`);
  }
  logger.info("task.created", { uid, taskId, duplicate: !!outcome.duplicate });
  return { success: true, message: "Task created successfully!", taskId };
}

/**
 * Shared transaction wrapper for operations on an EXISTING task.
 * `mutate(tx, taskRef, taskData)` performs the change and returns a result.
 * Non-owners get exactly the same "not found" answer as for a task that does
 * not exist, so the API never reveals whether someone else's task ID is real.
 * Failed ownership attempts still count against the caller's rate limit.
 */
async function withOwnedTask(request, uid, taskId, fnName, mutate) {
  const db = getFirestore();
  const taskRef = db.collection("tasks").doc(taskId);
  const statsRef = db.collection("userStats").doc(uid);
  const now = Date.now();

  const outcome = await runTx(async (tx) => {
    const [statsSnap, taskSnap] = await Promise.all([tx.get(statsRef), tx.get(taskRef)]);
    const stats = statsSnap.exists ? statsSnap.data() : {};
    const win = nextRateWindow(stats, now);
    if (win.limited) return { limited: true };

    const rateFields = { windowStart: win.windowStart, windowCount: win.windowCount };
    if (!taskSnap.exists) {
      writeStats(tx, statsRef, statsSnap, rateFields);
      return { missing: true };
    }
    if (taskSnap.get("uid") !== uid) {
      writeStats(tx, statsRef, statsSnap, rateFields);
      return { notOwner: true };
    }
    const result = mutate(tx, taskRef, taskSnap.data(), stats);
    writeStats(tx, statsRef, statsSnap, { ...rateFields, ...(result.statsUpdate || {}) });
    return { result: result.response };
  });

  if (outcome.limited) throw rateLimited(request, fnName);
  if (outcome.notOwner) {
    securityEvent("ownership_denied", request, { fn: fnName, taskId });
    throw new HttpsError("not-found", "Task not found.");
  }
  if (outcome.missing) {
    throw new HttpsError("not-found", "Task not found.");
  }
  logger.info(`task.${fnName}`, { uid, taskId });
  return outcome.result;
}

function toggleTask(request, uid, { taskId }) {
  return withOwnedTask(request, uid, taskId, "toggleTask", (tx, ref, task) => {
    const completed = task.completed !== true;
    tx.update(ref, { completed, updatedAt: FieldValue.serverTimestamp() });
    return { response: { success: true, completed } };
  });
}

function editTask(request, uid, { taskId, title }) {
  return withOwnedTask(request, uid, taskId, "editTask", (tx, ref) => {
    tx.update(ref, { title, updatedAt: FieldValue.serverTimestamp() });
    return { response: { success: true, message: "Task updated successfully!", title } };
  });
}

function deleteTask(request, uid, { taskId }) {
  return withOwnedTask(request, uid, taskId, "deleteTask", (tx, ref, task, stats) => {
    tx.delete(ref);
    const taskCount = Math.max(0, (typeof stats.taskCount === "number" ? stats.taskCount : 1) - 1);
    return {
      response: { success: true, message: "Task deleted successfully!" },
      statsUpdate: { taskCount },
    };
  });
}

module.exports = { createTask, toggleTask, editTask, deleteTask, taskIdFor };
