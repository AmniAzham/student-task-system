// Server-side input validation. The browser is never trusted: every value in
// the request body is checked here before it touches the database.
// Pure TypeScript (no Deno/Node APIs) so it can be unit-tested with Node.

export const TITLE_MAX_CHARS = 100;
export const MAX_BODY_BYTES = 4096;

// Postgres UUIDs (gen_random_uuid() and our deterministic ids).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Client-generated request ids (duplicate-submit protection) must be UUIDs.
const REQUEST_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Control characters and bidirectional-override characters (used to visually
// disguise text) are not allowed in titles.
const FORBIDDEN_CHARS_RE = /[\p{Cc}‪-‮⁦-⁩]/u;

/** An error whose `message` is safe to show to the user. */
export class ApiError extends Error {
  status: number;
  code: string;
  reason: string | undefined; // internal detail for logs only, never returned

  constructor(status: number, code: string, message: string, reason?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.reason = reason;
  }
}

export function invalid(message: string, reason: string): ApiError {
  return new ApiError(400, "invalid-argument", message, reason);
}

/**
 * The body must be a plain object containing exactly the allowed keys.
 * Extra keys (e.g. "user_id", "completed", "role") are rejected so a caller
 * cannot smuggle privileged fields into a write.
 */
export function requireShape(data: unknown, allowedKeys: string[]): Record<string, unknown> {
  if (data === null || typeof data !== "object" || Array.isArray(data) ||
      Object.getPrototypeOf(data) !== Object.prototype) {
    throw invalid("Invalid request.", "data-not-object");
  }
  const obj = data as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!allowedKeys.includes(k)) throw invalid("Invalid request.", `unexpected-field:${k.slice(0, 40)}`);
  }
  for (const k of allowedKeys) {
    if (!(k in obj)) throw invalid("Invalid request.", `missing-field:${k}`);
  }
  return obj;
}

export function validateTitle(raw: unknown): string {
  const msg = `Task title must contain 1-${TITLE_MAX_CHARS} characters.`;
  if (typeof raw !== "string") throw invalid(msg, "title-type");
  if (raw.length > TITLE_MAX_CHARS * 4) throw invalid(msg, "title-too-long"); // cheap guard first
  const title = raw.normalize("NFC").trim();
  const length = [...title].length; // count characters, not UTF-16 units
  if (length < 1 || length > TITLE_MAX_CHARS) throw invalid(msg, "title-length");
  if (FORBIDDEN_CHARS_RE.test(title)) {
    throw invalid("Task title contains characters that are not allowed.", "title-chars");
  }
  return title;
}

export function validateTaskId(raw: unknown): string {
  if (typeof raw !== "string") throw invalid("Invalid task ID.", "task-id-type");
  const id = raw.toLowerCase();
  if (!UUID_RE.test(id)) throw invalid("Invalid task ID.", "task-id-format");
  return id;
}

export function validateRequestId(raw: unknown): string {
  if (typeof raw !== "string") throw invalid("Invalid request.", "request-id-type");
  const id = raw.toLowerCase();
  if (!REQUEST_ID_RE.test(id)) throw invalid("Invalid request.", "request-id-format");
  return id;
}

/**
 * Deterministic task id derived from (userId, requestId). Sending the same
 * create request twice (double-click, network retry) maps to the same row, so
 * no duplicate task is created. Including the user id means one user can never
 * produce another user's task id.
 */
export async function taskIdFor(userId: string, requestId: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${userId}:${requestId}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  // Format as an RFC 9562 version-8 (custom) UUID.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
