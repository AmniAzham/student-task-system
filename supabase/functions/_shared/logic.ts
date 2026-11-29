// Pure decision logic for task writes (rate limit, task cap, ownership).
// It is executed INSIDE a Firestore transaction (see firestore.ts): the
// transaction reads the task and the caller's userStats document, these
// functions decide what to write, and the writes are committed atomically.
// Because every write of one user also touches userStats/{uid}, Firestore
// serialises them, so parallel requests cannot slip past the limits.

export const WINDOW_MS = 60_000;

export type Limits = { ratePerMinute: number; maxTasks: number };
export type Stats = { taskCount: number; windowStart: number; windowCount: number };
export type StoredTask = { uid: string; title: string; completed: boolean };
export type Mutation = { type: "toggle" } | { type: "edit"; title: string } | { type: "delete" };

export function nextRateWindow(stats: Stats | null, now: number, limit: number) {
  const windowStart = stats?.windowStart ?? 0;
  const windowCount = stats?.windowCount ?? 0;
  if (now - windowStart >= WINDOW_MS) return { windowStart: now, windowCount: 1, limited: false };
  if (windowCount >= limit) return { windowStart, windowCount, limited: true };
  return { windowStart, windowCount: windowCount + 1, limited: false };
}

export type CreatePlan =
  | { outcome: "duplicate" }
  | { outcome: "rate-limited" }
  | { outcome: "cap-reached"; stats: Stats }
  | { outcome: "created"; stats: Stats };

export function planCreate(stats: Stats | null, taskExists: boolean, limits: Limits, now: number): CreatePlan {
  // Same requestId sent again: the task already exists, write nothing.
  if (taskExists) return { outcome: "duplicate" };
  const win = nextRateWindow(stats, now, limits.ratePerMinute);
  if (win.limited) return { outcome: "rate-limited" };
  const taskCount = stats?.taskCount ?? 0;
  const rate = { windowStart: win.windowStart, windowCount: win.windowCount };
  // Over the cap: still count the attempt against the rate limit.
  if (taskCount >= limits.maxTasks) return { outcome: "cap-reached", stats: { taskCount, ...rate } };
  return { outcome: "created", stats: { taskCount: taskCount + 1, ...rate } };
}

export type MutatePlan =
  | { outcome: "rate-limited" }
  | { outcome: "not-found"; stats: Stats }
  | { outcome: "not-owner"; stats: Stats }
  | { outcome: "update"; stats: Stats; fields: Partial<StoredTask>; result: StoredTask }
  | { outcome: "delete"; stats: Stats };

/**
 * Non-owners get exactly the same treatment as a task that does not exist,
 * and failed attempts still count against the caller's rate limit.
 */
export function planMutate(
  stats: Stats | null, task: StoredTask | null, uid: string, m: Mutation, limits: Limits, now: number,
): MutatePlan {
  const win = nextRateWindow(stats, now, limits.ratePerMinute);
  if (win.limited) return { outcome: "rate-limited" };
  const taskCount = stats?.taskCount ?? 0;
  const base: Stats = { taskCount, windowStart: win.windowStart, windowCount: win.windowCount };
  if (!task) return { outcome: "not-found", stats: base };
  if (task.uid !== uid) return { outcome: "not-owner", stats: base };
  if (m.type === "delete") return { outcome: "delete", stats: { ...base, taskCount: Math.max(0, taskCount - 1) } };
  if (m.type === "toggle") {
    const completed = task.completed !== true;
    return { outcome: "update", stats: base, fields: { completed }, result: { ...task, completed } };
  }
  return { outcome: "update", stats: base, fields: { title: m.title }, result: { ...task, title: m.title } };
}
