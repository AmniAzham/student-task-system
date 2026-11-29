// Real dependencies for the Edge Functions (Deno / Supabase Edge Runtime only).
//
// Secrets (set with `supabase secrets set`, never in the frontend or the repo):
//   FIREBASE_PROJECT_ID        your Firebase project id
//   FIREBASE_SERVICE_ACCOUNT   service-account JSON (plain or base64) of a
//                              LEAST-PRIVILEGE account with only:
//                                - Cloud Datastore User          (Firestore read/write)
//                                - Firebase Authentication Viewer (account lookup)
// Optional:
//   ALLOWED_ORIGINS            comma-separated browser origins (CORS)
//   RATE_LIMIT_PER_MINUTE      default 30
//   MAX_TASKS_PER_USER         default 100

import { createAccountLookup, createAuthenticator, createIdTokenVerifier } from "./firebase-auth.ts";
import { createTokenSource, parseServiceAccount } from "./google-auth.ts";
import { createFirestoreRepo } from "./firestore.ts";
import type { Deps } from "./handler.ts";

const SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]; // actual access is limited by IAM roles

function intEnv(name: string, fallback: number): number {
  const n = Number.parseInt(Deno.env.get(name) ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function createDeps(): Deps {
  const projectId = Deno.env.get("FIREBASE_PROJECT_ID")?.trim();
  if (!projectId || !/^[a-z0-9-]{4,40}$/.test(projectId)) throw new Error("FIREBASE_PROJECT_ID is missing or invalid");
  const sa = parseServiceAccount(Deno.env.get("FIREBASE_SERVICE_ACCOUNT"));
  if (sa.project_id !== projectId) throw new Error("service account belongs to a different project");

  const tokens = createTokenSource(sa, SCOPES);
  const getAccessToken = () => tokens.getToken();

  const allowedOrigins = (Deno.env.get("ALLOWED_ORIGINS") ?? "http://localhost:5173,http://localhost:4173")
    .split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);

  return {
    authenticate: createAuthenticator(
      createIdTokenVerifier({ projectId }),
      createAccountLookup({ projectId, getAccessToken }),
    ),
    repo: createFirestoreRepo({ projectId, getAccessToken }),
    allowedOrigins,
    limits: {
      ratePerMinute: intEnv("RATE_LIMIT_PER_MINUTE", 30),
      maxTasks: intEnv("MAX_TASKS_PER_USER", 100),
    },
    log(level, event, data = {}) {
      const line = JSON.stringify({ level, event, ...data });
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else console.log(line);
    },
  };
}

/** Builds the handler; if configuration is broken, every request gets a safe 503. */
export function serveOperation(build: (deps: Deps) => (req: Request) => Promise<Response>) {
  let handler: (req: Request) => Promise<Response>;
  try {
    handler = build(createDeps());
  } catch (err) {
    console.error(JSON.stringify({ level: "error", event: "config_error", error: (err as Error).message }));
    handler = () => Promise.resolve(new Response(
      JSON.stringify({ error: { code: "unavailable", message: "Service is not configured." } }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    ));
  }
  Deno.serve(handler);
}
