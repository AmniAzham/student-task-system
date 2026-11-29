// Minimal Cloud Firestore REST client + the TaskRepo used by the handler.
// Uses only fetch(), so it runs on the Supabase Edge Runtime (Deno) and in
// Node (tests against the Firestore emulator).
//
// Every write runs in a read-write transaction:
//   beginTransaction -> batchGet(task, userStats) -> decide (logic.ts) -> commit
// Commit preconditions (exists / not exists) plus Firestore's transaction
// locking make concurrent requests safe; contention is retried.
//
// The service account bypasses Firestore Security Rules (like the Admin SDK),
// which is why ownership is checked here, in code, on every operation.

import { ApiError } from "./validation.ts";
import {
  planCreate, planMutate,
  type Limits, type Mutation, type Stats, type StoredTask,
} from "./logic.ts";

export type TaskView = { id: string; title: string; completed: boolean };

export type CreateOutcome =
  | { kind: "created" | "duplicate"; task: TaskView }
  | { kind: "rate-limited" }
  | { kind: "cap-reached" };

export type MutateOutcome =
  | { kind: "updated"; task: TaskView }
  | { kind: "deleted" }
  | { kind: "rate-limited" }
  | { kind: "not-found" }
  | { kind: "not-owner" };

export interface TaskRepo {
  createTask(uid: string, taskId: string, title: string, limits: Limits): Promise<CreateOutcome>;
  mutateTask(uid: string, taskId: string, m: Mutation, limits: Limits): Promise<MutateOutcome>;
}

type FsValue = Record<string, unknown>;
type FsDoc = { name: string; fields?: Record<string, FsValue> };
type Write = Record<string, unknown>;

class FirestoreRequestError extends Error {
  status: number;
  grpcStatus: string;
  constructor(status: number, grpcStatus: string) {
    super(`firestore ${status} ${grpcStatus}`);
    this.status = status;
    this.grpcStatus = grpcStatus;
  }
}

const RETRYABLE = new Set(["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION", "UNAVAILABLE"]);
const MAX_ATTEMPTS = 6;

// ---- value helpers
const str = (v: string): FsValue => ({ stringValue: v });
const bool = (v: boolean): FsValue => ({ booleanValue: v });
const int = (v: number): FsValue => ({ integerValue: String(Math.trunc(v)) });

function num(v: FsValue | undefined): number | null {
  if (!v) return null;
  if (typeof v.integerValue === "string") return Number(v.integerValue);
  if (typeof v.doubleValue === "number") return v.doubleValue;
  return null;
}

function toStats(doc: FsDoc | null): Stats | null {
  if (!doc) return null;
  const f = doc.fields ?? {};
  return { taskCount: num(f.taskCount) ?? 0, windowStart: num(f.windowStart) ?? 0, windowCount: num(f.windowCount) ?? 0 };
}

function toTask(doc: FsDoc | null): StoredTask | null {
  if (!doc) return null;
  const f = doc.fields ?? {};
  return {
    uid: typeof f.uid?.stringValue === "string" ? f.uid.stringValue : "",
    title: typeof f.title?.stringValue === "string" ? f.title.stringValue : "",
    completed: f.completed?.booleanValue === true,
  };
}

export function createFirestoreRepo(opts: {
  projectId: string;
  getAccessToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  baseUrl?: string; // e.g. http://127.0.0.1:8080/v1 for the emulator
}): TaskRepo {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const root = `projects/${opts.projectId}/databases/(default)/documents`;
  const api = `${opts.baseUrl ?? "https://firestore.googleapis.com/v1"}/${root}`;
  const name = (path: string) => `${root}/${path}`;

  async function call(action: string, body: unknown): Promise<unknown> {
    const res = await fetchImpl(`${api}:${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await opts.getAccessToken()}` },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const status = (Array.isArray(json) ? json[0] : json)?.error?.status ?? "UNKNOWN";
      throw new FirestoreRequestError(res.status, status);
    }
    return json;
  }

  /** Runs read -> decide -> commit in one transaction, retrying on contention. */
  async function transact<T>(
    paths: string[],
    decide: (docs: Map<string, FsDoc | null>) => { writes: Write[]; result: T },
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let tx: string | null = null;
      let finished = false; // commit/rollback sent: transaction no longer open
      try {
        tx = ((await call("beginTransaction", { options: { readWrite: {} } })) as { transaction: string }).transaction;
        const got = (await call("batchGet", { documents: paths.map(name), transaction: tx })) as Array<{ found?: FsDoc; missing?: string }>;
        const docs = new Map<string, FsDoc | null>();
        for (const p of paths) docs.set(p, null);
        for (const r of got) {
          if (r.found) docs.set(r.found.name.slice(root.length + 1), r.found);
        }
        const { writes, result } = decide(docs);
        finished = true;
        if (writes.length) {
          await call("commit", { writes, transaction: tx });
        } else {
          await call("rollback", { transaction: tx }).catch(() => {});
        }
        return result;
      } catch (err) {
        if (tx && !finished) await call("rollback", { transaction: tx }).catch(() => {});
        if (err instanceof FirestoreRequestError && RETRYABLE.has(err.grpcStatus) && attempt < MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, 25 * 2 ** attempt + Math.random() * 50));
          continue;
        }
        if (err instanceof FirestoreRequestError && RETRYABLE.has(err.grpcStatus)) {
          throw new ApiError(409, "aborted", "Too many simultaneous requests. Please try again.", "tx-contention");
        }
        throw err;
      }
    }
  }

  function statsWrite(uid: string, existed: boolean, s: Stats): Write {
    const fields = { taskCount: int(s.taskCount), windowStart: int(s.windowStart), windowCount: int(s.windowCount) };
    return existed
      ? { update: { name: name(`userStats/${uid}`), fields }, updateMask: { fieldPaths: Object.keys(fields) }, currentDocument: { exists: true } }
      : { update: { name: name(`userStats/${uid}`), fields }, currentDocument: { exists: false } };
  }

  const now = () => Date.now();

  return {
    createTask(uid, taskId, title, limits) {
      const taskPath = `tasks/${taskId}`;
      const statsPath = `userStats/${uid}`;
      return transact<CreateOutcome>([taskPath, statsPath], (docs) => {
        const existing = docs.get(taskPath) ?? null;
        const statsDoc = docs.get(statsPath) ?? null;
        const plan = planCreate(toStats(statsDoc), existing !== null, limits, now());
        if (plan.outcome === "duplicate") {
          const t = toTask(existing)!;
          // Same deterministic id can only come from the same uid; double-check anyway.
          if (t.uid !== uid) throw new ApiError(409, "aborted", "Please try again.", "task-id-collision");
          return { writes: [], result: { kind: "duplicate", task: { id: taskId, title: t.title, completed: t.completed } } };
        }
        if (plan.outcome === "rate-limited") return { writes: [], result: { kind: "rate-limited" } };
        if (plan.outcome === "cap-reached") {
          return { writes: [statsWrite(uid, statsDoc !== null, plan.stats)], result: { kind: "cap-reached" } };
        }
        const taskWrite: Write = {
          update: {
            name: name(taskPath),
            // uid comes from the VERIFIED token, never from the client.
            // completed always starts false; the client cannot choose it.
            fields: { uid: str(uid), title: str(title), completed: bool(false) },
          },
          currentDocument: { exists: false },
          updateTransforms: [
            { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
            { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
          ],
        };
        return {
          writes: [taskWrite, statsWrite(uid, statsDoc !== null, plan.stats)],
          result: { kind: "created", task: { id: taskId, title, completed: false } },
        };
      });
    },

    mutateTask(uid, taskId, m, limits) {
      const taskPath = `tasks/${taskId}`;
      const statsPath = `userStats/${uid}`;
      return transact<MutateOutcome>([taskPath, statsPath], (docs) => {
        const statsDoc = docs.get(statsPath) ?? null;
        const plan = planMutate(toStats(statsDoc), toTask(docs.get(taskPath) ?? null), uid, m, limits, now());
        if (plan.outcome === "rate-limited") return { writes: [], result: { kind: "rate-limited" } };
        const stats = statsWrite(uid, statsDoc !== null, plan.stats);
        if (plan.outcome === "not-found" || plan.outcome === "not-owner") {
          return { writes: [stats], result: { kind: plan.outcome } };
        }
        if (plan.outcome === "delete") {
          return { writes: [{ delete: name(taskPath), currentDocument: { exists: true } }, stats], result: { kind: "deleted" } };
        }
        const fields: Record<string, FsValue> = {};
        if (plan.fields.completed !== undefined) fields.completed = bool(plan.fields.completed);
        if (plan.fields.title !== undefined) fields.title = str(plan.fields.title);
        const update: Write = {
          update: { name: name(taskPath), fields },
          updateMask: { fieldPaths: Object.keys(fields) },
          currentDocument: { exists: true },
          updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        };
        return {
          writes: [update, stats],
          result: { kind: "updated", task: { id: taskId, title: plan.result.title, completed: plan.result.completed } },
        };
      });
    },
  };
}
