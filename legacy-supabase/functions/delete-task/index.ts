// Edge Function: delete-task
// See ../_shared/handler.ts for the full security pipeline
// (auth -> email confirmed -> input validation -> rate limit -> ownership).
import { makeHandler, operations } from "../_shared/handler.ts";
import { createDeps } from "../_shared/supabase-deps.ts";

Deno.serve(makeHandler(operations.deleteTask, createDeps()));
