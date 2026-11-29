// Request pipeline shared by all four task Edge Functions.
//
//   1. CORS / method checks.
//   2. Authentication: the Firebase ID token is verified cryptographically
//      AND checked against the live Firebase Auth account (deleted, disabled,
//      revoked -> rejected). The uid ALWAYS comes from the verified token,
//      never from the request body.
//   3. Email must be verified.
//   4. Body: JSON only, size-limited, exact keys, every field validated.
//   5. One Firestore transaction: rate limit, task cap, ownership, write.
//      A task owned by someone else gets exactly the same "not found" answer
//      as a task that does not exist.
//
// Pure TypeScript with injected dependencies, so it is unit-tested in Node.
// The real wiring (Google keys, service account, Firestore) is in deps.ts.

import {
  ApiError, MAX_BODY_BYTES, requireShape, taskIdFor,
  validateRequestId, validateTaskId, validateTitle,
} from "./validation.ts";
import type { AuthResult } from "./firebase-auth.ts";
import type { TaskRepo } from "./firestore.ts";
import type { Limits } from "./logic.ts";

export type Deps = {
  authenticate(token: string): Promise<AuthResult>;
  repo: TaskRepo;
  allowedOrigins: string[];
  limits: Limits;
  log(level: "info" | "warn" | "error", event: string, data?: Record<string, unknown>): void;
};

type Ctx = { uid: string; deps: Deps };

export type Operation = {
  name: string;
  keys: string[];
  parse(body: Record<string, unknown>): Record<string, string>;
  run(ctx: Ctx, input: Record<string, string>): Promise<Record<string, unknown>>;
};

const rateLimited = () =>
  new ApiError(429, "resource-exhausted", "Too many requests. Please wait a minute and try again.", "rate-limited");

function notFound(deps: Deps, uid: string, taskId: string, fn: string, kind: string): ApiError {
  if (kind === "not-owner") deps.log("warn", "security.ownership_denied", { fn, uid, taskId });
  return new ApiError(404, "not-found", "Task not found.", kind);
}

async function mutate(ctx: Ctx, fn: string, taskId: string, m: Parameters<TaskRepo["mutateTask"]>[2]) {
  const out = await ctx.deps.repo.mutateTask(ctx.uid, taskId, m, ctx.deps.limits);
  if (out.kind === "rate-limited") throw rateLimited();
  if (out.kind === "not-found" || out.kind === "not-owner") throw notFound(ctx.deps, ctx.uid, taskId, fn, out.kind);
  ctx.deps.log("info", `task.${fn}`, { uid: ctx.uid, taskId });
  return out;
}

export const operations: Record<string, Operation> = {
  createTask: {
    name: "create-task",
    keys: ["title", "requestId"],
    parse: (b) => ({ title: validateTitle(b.title), requestId: validateRequestId(b.requestId) }),
    async run({ uid, deps }, { title, requestId }) {
      const taskId = await taskIdFor(uid, requestId);
      const out = await deps.repo.createTask(uid, taskId, title, deps.limits);
      if (out.kind === "rate-limited") throw rateLimited();
      if (out.kind === "cap-reached") {
        deps.log("warn", "security.task_cap_reached", { uid });
        throw new ApiError(429, "resource-exhausted",
          `You can have at most ${deps.limits.maxTasks} tasks. Delete some before adding more.`, "task-cap");
      }
      deps.log("info", "task.created", { uid, taskId, duplicate: out.kind === "duplicate" });
      return { success: true, message: "Task created successfully!", taskId, task: out.task, duplicate: out.kind === "duplicate" };
    },
  },

  toggleTask: {
    name: "toggle-task",
    keys: ["taskId"],
    parse: (b) => ({ taskId: validateTaskId(b.taskId) }),
    async run(ctx, { taskId }) {
      const out = await mutate(ctx, "toggle-task", taskId, { type: "toggle" });
      const task = out.kind === "updated" ? out.task : null;
      return { success: true, completed: task?.completed, task };
    },
  },

  editTask: {
    name: "edit-task",
    keys: ["taskId", "title"],
    parse: (b) => ({ taskId: validateTaskId(b.taskId), title: validateTitle(b.title) }),
    async run(ctx, { taskId, title }) {
      const out = await mutate(ctx, "edit-task", taskId, { type: "edit", title });
      const task = out.kind === "updated" ? out.task : null;
      return { success: true, message: "Task updated successfully!", title: task?.title, task };
    },
  },

  deleteTask: {
    name: "delete-task",
    keys: ["taskId"],
    parse: (b) => ({ taskId: validateTaskId(b.taskId) }),
    async run(ctx, { taskId }) {
      await mutate(ctx, "delete-task", taskId, { type: "delete" });
      return { success: true, message: "Task deleted successfully!", taskId };
    },
  },
};

// ---------------------------------------------------------------- HTTP layer

function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type",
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

const errorBody = (err: ApiError) => ({ error: { code: err.code, message: err.message } });

export function makeHandler(op: Operation, deps: Deps): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    const origin = req.headers.get("Origin");
    const cors = corsHeaders(origin, deps.allowedOrigins);
    const originAllowed = !origin || deps.allowedOrigins.includes(origin);
    let uid: string | null = null;

    try {
      if (req.method === "OPTIONS") {
        return new Response(null, { status: originAllowed ? 204 : 403, headers: cors });
      }
      if (!originAllowed) throw new ApiError(403, "permission-denied", "Origin not allowed.", "origin");
      if (req.method !== "POST") throw new ApiError(405, "invalid-argument", "Method not allowed.", "method");

      // ---- 2/3. Authentication + email verification
      const match = /^Bearer ([A-Za-z0-9._-]{1,4096})$/.exec(req.headers.get("Authorization") ?? "");
      if (!match) throw new ApiError(401, "unauthenticated", "Please login first.", "no-token");
      const auth = await deps.authenticate(match[1]);
      if (!auth.ok) throw new ApiError(401, "unauthenticated", "Your session is not valid. Please login again.", auth.reason);
      uid = auth.user.uid; // trusted: comes from the verified token
      if (!auth.user.emailVerified) {
        throw new ApiError(403, "permission-denied", "Please verify your email address first.", "email-unverified");
      }

      // ---- 4. Body
      if (!/^application\/json\b/i.test(req.headers.get("Content-Type") ?? "")) {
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

      // ---- 5. Transactional operation
      return json(200, await op.run({ uid, deps }, input), cors);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status !== 404) {
          deps.log("warn", "security.request_rejected", { fn: op.name, uid, status: err.status, reason: err.reason });
        }
        return json(err.status, errorBody(err), cors);
      }
      // Unknown error: log a short message server-side, return a generic one.
      deps.log("error", "unhandled_error", { fn: op.name, uid, error: String((err as Error)?.message ?? err).slice(0, 200) });
      return json(500, errorBody(new ApiError(500, "internal", "Something went wrong. Please try again.")), cors);
    }
  };
}
