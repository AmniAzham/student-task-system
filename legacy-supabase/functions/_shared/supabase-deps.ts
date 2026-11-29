// Real dependencies for the Edge Functions (Deno runtime only).
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically by the
// Supabase Edge Runtime. The service-role key exists ONLY on the server; it is
// never sent to, or stored in, the frontend. Because it bypasses RLS, every
// query below is explicitly filtered by the VERIFIED user id.

import { createClient } from "npm:@supabase/supabase-js@2";
import type { AuthUser, Deps, InsertResult, Task, TaskRepo } from "./handler.ts";

const COLUMNS = "id, user_id, title, completed, created_at, updated_at";

function intEnv(name: string, fallback: number): number {
  const n = Number.parseInt(Deno.env.get(name) ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function createDeps(): Deps {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set");

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const rateLimit = intEnv("RATE_LIMIT_PER_MINUTE", 30);
  const allowedOrigins = (Deno.env.get("ALLOWED_ORIGINS") ?? "http://localhost:5173,http://localhost:4173")
    .split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);

  const fail = (op: string, error: { message: string; code?: string }): never => {
    throw new Error(`${op} failed: ${error.code ?? ""} ${error.message}`);
  };

  const repo: TaskRepo = {
    async countTasks(userId) {
      const { count, error } = await admin.from("tasks")
        .select("id", { count: "exact", head: true }).eq("user_id", userId);
      if (error) fail("countTasks", error);
      return count ?? 0;
    },

    async getTask(userId, taskId) {
      const { data, error } = await admin.from("tasks").select(COLUMNS)
        .eq("id", taskId).eq("user_id", userId).maybeSingle();
      if (error) fail("getTask", error);
      return (data as Task | null) ?? null;
    },

    async insertTask(row): Promise<InsertResult> {
      const { data, error } = await admin.from("tasks")
        .insert({ id: row.id, user_id: row.user_id, title: row.title, completed: false })
        .select(COLUMNS).single();
      if (error) {
        if (error.code === "23505") return { kind: "duplicate" };
        if (/task_cap_reached/.test(error.message)) return { kind: "cap-reached" };
        fail("insertTask", error);
      }
      return { kind: "created", task: data as Task };
    },

    async setCompleted(userId, taskId, from, to) {
      const { data, error } = await admin.from("tasks")
        .update({ completed: to, updated_at: new Date().toISOString() })
        .eq("id", taskId).eq("user_id", userId).eq("completed", from)
        .select(COLUMNS).maybeSingle();
      if (error) fail("setCompleted", error);
      return (data as Task | null) ?? null;
    },

    async setTitle(userId, taskId, title) {
      const { data, error } = await admin.from("tasks")
        .update({ title, updated_at: new Date().toISOString() })
        .eq("id", taskId).eq("user_id", userId)
        .select(COLUMNS).maybeSingle();
      if (error) fail("setTitle", error);
      return (data as Task | null) ?? null;
    },

    async deleteTask(userId, taskId) {
      const { data, error } = await admin.from("tasks")
        .delete().eq("id", taskId).eq("user_id", userId).select("id");
      if (error) fail("deleteTask", error);
      return Array.isArray(data) && data.length > 0;
    },

    async consumeRateLimit(userId) {
      const { data, error } = await admin.rpc("consume_task_rate_limit", {
        p_user_id: userId, p_limit: rateLimit, p_window_seconds: 60,
      });
      // Fail closed. If this errors with "function not found", run
      // supabase/migrations/20261129000000_secure_tasks.sql in the SQL Editor.
      if (error) fail("consumeRateLimit", error);
      return data === true;
    },
  };

  return {
    async verifyToken(token): Promise<AuthUser | null> {
      // Asks Supabase Auth to validate the access token (signature, expiry,
      // user still exists). Anon/publishable/service keys are not user tokens
      // and are rejected here.
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data?.user) return null;
      return { id: data.user.id, email_confirmed_at: data.user.email_confirmed_at ?? null };
    },
    repo,
    allowedOrigins,
    maxTasksPerUser: intEnv("MAX_TASKS_PER_USER", 100),
    log(level, event, data = {}) {
      const line = JSON.stringify({ level, event, ...data });
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else console.log(line);
    },
  };
}
