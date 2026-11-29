import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

/** True if a value looks like a server-only credential. */
function looksLikeSecret(value) {
  if (!value) return false;
  if (/PRIVATE KEY|"type"\s*:\s*"service_account"|"private_key"/.test(value)) return true;
  if (value.startsWith("sb_secret_")) return true;
  try {
    // base64-encoded service-account JSON
    if (/^[A-Za-z0-9+/=]{200,}$/.test(value) && /service_account|PRIVATE KEY/.test(Buffer.from(value, "base64").toString("utf8"))) return true;
  } catch { /* not base64 */ }
  const parts = value.split(".");
  if (parts.length === 3) {
    try {
      return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).role === "service_role";
    } catch {
      return false;
    }
  }
  return false;
}

// Guard rails that stop a wrong or dangerous configuration from being built.
export default defineConfig(({ mode }) => {
  // On Vercel the variables come from process.env; locally from .env.local.
  const env = { ...loadEnv(mode, process.cwd(), "VITE_") };
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith("VITE_")) env[k] = v;

  // Every VITE_* variable can end up in public JavaScript. Never allow a
  // service-account key, private key or server secret there - in ANY mode.
  const leaked = Object.entries(env)
    .filter(([name, value]) => /SERVICE_ACCOUNT|SERVICE_ROLE|PRIVATE|SECRET/i.test(name) || looksLikeSecret(value))
    .map(([name]) => name);
  if (leaked.length) {
    throw new Error(
      `Build blocked: ${leaked.join(", ")} looks like a server-only secret. ` +
        "Remove it from your VITE_* environment variables; it must never reach the browser.",
    );
  }

  if (mode === "production") {
    const problems = [];
    for (const k of ["VITE_FIREBASE_API_KEY", "VITE_FIREBASE_AUTH_DOMAIN", "VITE_FIREBASE_PROJECT_ID", "VITE_FIREBASE_APP_ID"]) {
      if (!env[k]) problems.push(`${k} is missing`);
    }
    if (env.VITE_FIREBASE_PROJECT_ID?.startsWith("demo-")) problems.push("VITE_FIREBASE_PROJECT_ID must be your real project id");
    if (!/^https:\/\/.+\/functions\/v1\/?$/.test(env.VITE_FUNCTIONS_URL || ""))
      problems.push("VITE_FUNCTIONS_URL must be https://<supabase-ref>.supabase.co/functions/v1");
    if (problems.length) {
      throw new Error(
        "Production build blocked. Set these in .env.local (local) or in Vercel -> Project -> Settings -> Environment Variables:\n - " +
          problems.join("\n - "),
      );
    }
  }

  return {
    plugins: [react()],
    // No source maps in production (do not publish readable source).
    // The Firebase SDK makes the main chunk larger than Vite's default warning.
    build: { sourcemap: false, chunkSizeWarningLimit: 1000 },
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true },
  };
});
