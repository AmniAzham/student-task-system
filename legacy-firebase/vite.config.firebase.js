import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// Guard rails that stop the wrong configuration from reaching production.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  if (mode === "production") {
    const problems = [];
    if (env.VITE_USE_EMULATORS === "true") problems.push("VITE_USE_EMULATORS must be false");
    if (!env.VITE_FIREBASE_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID.startsWith("demo-"))
      problems.push("VITE_FIREBASE_PROJECT_ID must be your real project ID");
    if (!env.VITE_FIREBASE_API_KEY) problems.push("VITE_FIREBASE_API_KEY is missing");
    if (!env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY)
      problems.push("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY is missing (App Check)");
    if (problems.length) {
      throw new Error(
        "Production build blocked. Fix .env.production.local:\n - " + problems.join("\n - "),
      );
    }
  }
  return {
    plugins: [react()],
    // No source maps in production (do not publish readable source). The
    // Firebase SDK makes the bundle ~870 kB (~270 kB gzipped); that is expected.
    build: { sourcemap: false, chunkSizeWarningLimit: 1000 },
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true },
  };
});
