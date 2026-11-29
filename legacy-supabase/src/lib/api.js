// All task WRITES go through Supabase Edge Functions. The browser never writes
// to the tasks table directly (RLS + table grants reject it anyway); it only
// reads its own tasks. supabase.functions.invoke() automatically sends the
// signed-in user's access token, which the function verifies server-side.
import { supabase } from "../supabase";

export const TITLE_MAX = 100;

/** Error thrown for failed function calls. `message` is only shown if `code` is safe. */
export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message || "Request failed");
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

/** Tells useTasks to re-fetch immediately (in addition to Realtime events). */
function notifyChanged() {
  window.dispatchEvent(new Event("tasks:changed"));
}

async function call(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body, timeout: 20000 });
  if (!error) {
    notifyChanged();
    return data;
  }
  if (error.name === "FunctionsHttpError" && error.context) {
    let payload = null;
    try {
      payload = await error.context.json();
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(payload?.error?.code || "internal", payload?.error?.message, error.context.status);
  }
  // FunctionsFetchError / FunctionsRelayError / timeout: network or platform problem.
  throw new ApiError("unavailable", "", 0);
}

export function newRequestId() {
  return crypto.randomUUID();
}

// requestId makes "create" idempotent: retrying with the same id never creates
// a duplicate task on the server.
export function createTask(title, requestId) {
  return call("create-task", { title, requestId });
}
export function toggleTask(taskId) {
  return call("toggle-task", { taskId });
}
export function editTask(taskId, title) {
  return call("edit-task", { taskId, title });
}
export function deleteTask(taskId) {
  return call("delete-task", { taskId });
}

/** Client-side check for instant feedback only; the server re-validates. */
export function checkTitle(title) {
  const t = title.trim();
  if (!t) return "Please enter a task title.";
  if ([...t].length > TITLE_MAX) return `Task title must be ${TITLE_MAX} characters or fewer.`;
  return null;
}
