// Request pipeline shared by all four task Edge Functions.
//
//   1. CORS / method checks.
//   2. Authentication: the caller's access token is verified with Supabase
//      Auth. The user id ALWAYS comes from that verified token, never from the
//      request body.
//   3. Email must be confirmed.
//   4. Body: JSON only, size-limited, exact keys, every field validated.
//   5. Per-user rate limit.
//   6. The operation. Every query is filtered by user_id = verified user id,
//      so a user can never read or change someone else's task. A task owned
//      by someone else gets exactly the same "not found" answer as a task that
//      does not exist, so the API never reveals whether another user's id is real.
//
// Pure TypeScript with injected dependencies, so it is unit-tested in Node
// (tests/edge-functions.test.mjs). The real Supabase wiring is in supabase-deps.ts.

import {
  ApiError, MAX_BODY_BYTES, requireShape, taskIdFor,
  validateRequestId, validateTaskId, validateTitle,
} from "./validation.ts";

export type Task = {
  id: string;
  user_id: string;
  title: string;
  completed: boolean;
  created_at: string;
  updated_at: string;
};

export type AuthUser = { id: string; email_confirmed_at: string | null };

export type InsertResult =
  | { kind: "created"; task: Task }
  | { kind: "duplicate" }
  | { kind: "cap-reached" };

/** Every method receives the VERIFIED user id and must filter by it. */
export interface TaskRepo {
  countTasks(userId: string): Promise<number>;
  getTask(userId: string, taskId: string): Promise<Task | null>;
  insertTask(row: { id: string; user_id: string; title: string }): Promise<InsertResult>;
  /** Sets completed=`to` only if it is currently `from` (no lost updates). */
  setCompleted(userId: string, taskId: string, from: boolean, to: boolean): Promise<Task | null>;
  setTitle(userId: string, taskId: string, title: string): Promise<Task | null>;
  deleteTask(userId: string, taskId: string): Promise<boolean>;
  /** Returns false when the user is over the rate limit. */
  consumeRateLimit(userId: string): Promise<boolean>;
}

export type Deps = {
  verifyToken(token: string): Promise<AuthUser | null>;
  repo: TaskRepo;
  allowedOrigins: string[];
  maxTasksPerUser: number;
  log(level: "info" | "warn" | "error", event: string, data?: Record<string, unknown>): void;
};

type Ctx = { userId: string; deps: Deps };

export type Operation = {
  name: string;
  keys: string[];
  parse(body: Record<string, unknown>): Record<string, string>;
  run(ctx: Ctx, input: Record<string, string>): Promise<Record<string, unknown>>;
};

const notFound = () => new ApiError(404, "not-found", "Task not found.");

export const operations: Record<string, Operation> = {
  createTask: {
    name: "create-task",
    keys: ["title", "requestId"],
    parse: (b) => ({ title: validateTitle(b.title), requestId: validateRequestId(b.requestId) }),
    async run({ userId, deps }, { title, requestId }) {
      const id = await taskIdFor(userId, requestId);
      // Same requestId sent again: return the existing task, write nothing.
      const existing = await deps.repo.getTask(userId, id);
      if (existing) return { success: true, message: "Task created successfully!", task: existing, duplicate: true };

      if ((await deps.repo.countTasks(userId)) >= deps.maxTasksPerUser) throw capError(deps);

      const result = await deps.repo.insertTask({ id, user_id: userId, title });
      if (result.kind === "cap-reached") throw capError(deps);
      if (result.kind === "duplicate") {
        // A parallel retry inserted it first.
        const task = await deps.repo.getTask(userId, id);
        if (!task) throw new ApiError(409, "aborted", "Please try again.");
        return { success: true, message: "Task created successfully!", task, duplicate: true };
      }
      deps.log("info", "task.created", { userId, taskId: id });
      return { success: true, message: "Task created successfully!", task: result.task };
    },
  },

  toggleTask: {
    name: "toggle-task",
    keys: ["taskId"],
    parse: (b) => ({ taskId: validateTaskId(b.taskId) }),
    async run({ userId, deps }, { taskId }) {
      const task = await deps.repo.getTask(userId, taskId);
      if (!task) throw ownershipOrMissing(deps, userId, taskId, "toggle-task");
      const updated = await deps.repo.setCompleted(userId, taskId, task.completed, !task.completed);
      if (!updated) throw new ApiError(409, "aborted", "The task was changed at the same time. Please try again.");
      deps.log("info", "task.toggled", { userId, taskId });
      return { success: true, completed: updated.completed, task: updated };
    },
  },

  editTask: {
    name: "edit-task",
    keys: ["taskId", "title"],
    parse: (b) => ({ taskId: validateTaskId(b.taskId), title: validateTitle(b.title) }),
    async run({ userId, deps }, { taskId, title }) {
      const updated = await deps.repo.setTitle(userId, taskId, title);
      if (!updated) throw ownershipOrMissing(deps, userId, taskId, "edit-task");
      deps.log("info", "task.edited", { userId, taskId });
      return { success: true, message: "Task updated successfully!", title: updated.title, task: updated };
    },
  },

  deleteTask: {
    name: "delete-task",
    keys: ["taskId"],
    parse: (b) => ({ taskId: validateTaskId(b.taskId) }),
    async run({ userId, deps }, { taskId }) {
      const deleted = await deps.repo.deleteTask(userId, taskId);
      if (!deleted) throw ownershipOrMissing(deps, userId, taskId, "delete-task");
      deps.log("info", "task.deleted", { userId, taskId });
      return { success: true, message: "Task deleted successfully!", taskId };
    },
  },
};

function capError(deps: Deps): ApiError {
  return new ApiError(429, "resource-exhausted",
    `You can have at most ${deps.maxTasksPerUser} tasks. Delete some before adding more.`, "task-cap");
}

function ownershipOrMissing(deps: Deps, userId: string, taskId: string, fn: string): ApiError {
  // Either the task does not exist or it belongs to someone else. Same answer.
  deps.log("warn", "security.task_not_found_or_not_owned", { fn, userId, taskId });
  return notFound();
}

// ---------------------------------------------------------------- HTTP layer

function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  if (origin && allowed.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

function json(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function errorBody(err: ApiError) {
  return { error: { code: err.code, message: err.message } };
}

export function makeHandler(op: Operation, deps: Deps): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    const origin = req.headers.get("Origin");
    const cors = corsHeaders(origin, deps.allowedOrigins);
    const originAllowed = !origin || deps.allowedOrigins.includes(origin);
    let userId: string | null = null;

    try {
      if (req.method === "OPTIONS") {
        return new Response(null, { status: originAllowed ? 204 : 403, headers: cors });
      }
      if (!originAllowed) {
        throw new ApiError(403, "permission-denied", "Origin not allowed.", "origin");
      }
      if (req.method !== "POST") {
        throw new ApiError(405, "invalid-argument", "Method not allowed.", "method");
      }

      // ---- 2/3. Authentication + email confirmation
      const auth = req.headers.get("Authorization") ?? "";
      const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/.exec(auth);
      if (!match) throw new ApiError(401, "unauthenticated", "Please login first.", "no-token");
      const user = await deps.verifyToken(match[1]);
      if (!user) throw new ApiError(401, "unauthenticated", "Please login first.", "bad-token");
      userId = user.id; // trusted: comes from the verified token
      if (!user.email_confirmed_at) {
        throw new ApiError(403, "permission-denied", "Please verify your email address first.", "email-unverified");
      }

      // ---- 4. Body
      const type = req.headers.get("Content-Type") ?? "";
      if (!/^application\/json\b/i.test(type)) {
        throw new ApiError(415, "invalid-argument", "Invalid request.", "content-type");
      }
      const text = await req.text();
      if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
        throw new ApiError(413, "invalid-argument", "Request is too large.", "body-too-large");
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new ApiError(400, "invalid-argument", "Invalid request.", "bad-json");
      }
      const input = op.parse(requireShape(body, op.keys));

      // ---- 5. Rate limit
      if (!(await deps.repo.consumeRateLimit(userId))) {
        throw new ApiError(429, "resource-exhausted", "Too many requests. Please wait a minute and try again.", "rate-limited");
      }

      // ---- 6. Operation
      const result = await op.run({ userId, deps }, input);
      return json(200, result, cors);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status !== 404) {
          deps.log("warn", "security.request_rejected", { fn: op.name, userId, status: err.status, reason: err.reason });
        }
        return json(err.status, errorBody(err), cors);
      }
      // Unknown error: log details server-side, return a generic message.
      deps.log("error", "unhandled_error", { fn: op.name, userId, error: (err as Error)?.message });
      return json(500, errorBody(new ApiError(500, "internal", "Something went wrong. Please try again.")), cors);
    }
  };
}
