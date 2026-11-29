// All task WRITES go through the Supabase Edge Functions. The browser never
// writes to Firestore directly (Security Rules reject it anyway); it only
// reads its own tasks. Each call carries the user's Firebase ID token, which
// the function verifies server-side; the uid is taken from that token only.
import { auth, FUNCTIONS_URL } from "../firebase";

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

async function call(name, body) {
  const user = auth.currentUser;
  if (!user) throw new ApiError("unauthenticated", "Please login first.", 401);
  const token = await user.getIdToken(); // refreshed automatically when close to expiry

  let res;
  try {
    res = await fetch(`${FUNCTIONS_URL}/${name}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ApiError("unavailable", "", 0); // network error, timeout or CORS block
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data?.error?.code || "internal", data?.error?.message, res.status);
  return data;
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
