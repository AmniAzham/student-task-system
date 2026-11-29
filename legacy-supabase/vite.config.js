import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

/** True if a value looks like a server-only Supabase key. */
function looksLikeServerKey(value) {
  if (!value) return false;
  if (value.startsWith("sb_secret_")) return true;
  const parts = value.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      return payload.role === "service_role";
    } catch {
      return false;
    }
  }
  return false;
}

// Guard rails that stop a wrong or dangerous configuration from being built.
export default defineConfig(({ mode }) => {
  // On Vercel the variables come from process.env; locally from .env.local.
  const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...pickVite(process.env) };

  // Every VITE_* variable is bundled into public JavaScript. Never allow a
  // service-role / secret key there - in ANY mode.
  const leaked = Object.entries(env)
    .filter(([name, value]) => /SERVICE_ROLE|SECRET/i.test(name) || looksLikeServerKey(value))
    .map(([name]) => name);
  if (leaked.length) {
    throw new Error(
      `Build blocked: ${leaked.join(", ")} looks like a server-only secret. ` +
        "Remove it from your VITE_* environment variables; it must never reach the browser.",
    );
  }

  if (mode === "production") {
    const problems = [];
    if (!/^https:\/\/.+/.test(env.VITE_SUPABASE_URL || ""))
      problems.push("VITE_SUPABASE_URL must be your https://<project-ref>.supabase.co URL");
    if (!env.VITE_SUPABASE_ANON_KEY) problems.push("VITE_SUPABASE_ANON_KEY (publishable key) is missing");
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
    build: { sourcemap: false },
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true },
  };
});

function pickVite(source) {
  return Object.fromEntries(Object.entries(source).filter(([k]) => k.startsWith("VITE_")));
}
