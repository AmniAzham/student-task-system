// Uploads the Edge Function secrets to Supabase WITHOUT printing them.
//
// Run it with node directly (PowerShell + npm can swallow "--" and flags):
//   node scripts/set-function-secrets.mjs --key <path-to-service-account.json> [--origins "http://localhost:5173,https://<project-id>.web.app"] [--yes]
//
//   --yes   confirm without a prompt (required when there is no interactive terminal);
//           forwarded to `supabase secrets set --yes`.
//
// Safety checks before anything is sent:
//   - the file must be a service-account key for YOUR Firebase project
//   - the key file must live OUTSIDE this project folder (so it cannot be committed)
//   - the default "firebase-adminsdk-..." account is refused (it is over-privileged)
// The secrets are written to a temporary file (OS temp folder) only for the CLI
// call. That file is overwritten and deleted afterwards on success AND failure;
// leftovers from earlier interrupted runs are wiped at start-up.
import { readFileSync, writeFileSync, rmSync, mkdtempSync, readdirSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { spawnSync } from "node:child_process";

const TMP_PREFIX = "fnsecrets-";

// ---------------------------------------------------------------- cleanup
function wipeDir(dir) {
  try {
    for (const name of readdirSync(dir)) {
      const f = join(dir, name);
      try { writeFileSync(f, Buffer.alloc(Math.max(8192, statSync(f).size))); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
}
function wipeStaleTempDirs() {
  for (const name of readdirSync(tmpdir())) {
    if (name.startsWith(TMP_PREFIX)) wipeDir(join(tmpdir(), name));
  }
}
let tempDir = null;
const cleanup = () => { if (tempDir) { wipeDir(tempDir); tempDir = null; } };
process.on("exit", cleanup); // backup: runs even on process.exit()
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { cleanup(); process.exit(130); });

class UsageError extends Error {}

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const out = { key: undefined, origins: undefined, yes: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--yes" || a === "-y") out.yes = true;
    else if (a === "--key") out.key = argv[++i];
    else if (a.startsWith("--key=")) out.key = a.slice(6);
    else if (a === "--origins") out.origins = argv[++i];
    else if (a.startsWith("--origins=")) out.origins = a.slice(10);
    else if (a === "--") continue;
    else if (!a.startsWith("-") && out.key === undefined) out.key = a; // positional key path
    else throw new UsageError(`Unknown argument: ${a}`);
  }
  return out;
}

function main() {
  wipeStaleTempDirs();
  const { key, origins, yes } = parseArgs(process.argv.slice(2));
  if (!key) throw new UsageError('Usage: node scripts/set-function-secrets.mjs --key "<path-to-key.json>" [--origins "a,b"] [--yes]');

  const abs = resolve(key);
  const rel = relative(process.cwd(), abs);
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    throw new UsageError("The key file is inside the project folder. Move it OUTSIDE the project (e.g. C:\\Users\\<you>\\secrets\\) and retry.");
  }
  if (!existsSync(abs)) throw new UsageError("Key file not found.");

  let sa;
  try { sa = JSON.parse(readFileSync(abs, "utf8")); } catch { throw new UsageError("Could not read the key file as JSON."); }
  if (sa.type !== "service_account" || !sa.private_key || !sa.client_email || !sa.project_id) {
    throw new UsageError("This is not a service-account key file.");
  }

  const envLocal = existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
  const projectId = /^VITE_FIREBASE_PROJECT_ID=(.*)$/m.exec(envLocal)?.[1]?.trim().replace(/^["']|["']$/g, "");
  if (!projectId) throw new UsageError("VITE_FIREBASE_PROJECT_ID not found in .env.local (run from the project folder).");
  if (sa.project_id !== projectId) throw new UsageError("The key belongs to a different Firebase project than VITE_FIREBASE_PROJECT_ID.");
  if (/^firebase-adminsdk-/.test(sa.client_email)) {
    throw new UsageError("This is the default Firebase Admin SDK account (full admin rights). Use the least-privilege account.");
  }
  if (origins !== undefined && !/^https?:\/\/[^,\s]+(,https?:\/\/[^,\s]+)*$/.test(origins)) {
    throw new UsageError("--origins must be a comma-separated list like http://localhost:5173,https://<project-id>.web.app");
  }

  tempDir = mkdtempSync(join(tmpdir(), TMP_PREFIX));
  const file = join(tempDir, "secrets.env");
  const lines = [
    `FIREBASE_PROJECT_ID=${projectId}`,
    `FIREBASE_SERVICE_ACCOUNT=${Buffer.from(JSON.stringify(sa)).toString("base64")}`,
  ];
  if (origins) lines.push(`ALLOWED_ORIGINS=${origins}`);

  try {
    writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
    const cliArgs = ["-y", "supabase@latest", "secrets", "set", "--env-file", `"${file}"`];
    if (yes) cliArgs.push("--yes");
    // stdin is ignored: the CLI never receives the key on stdin, and its own
    // output only lists secret names, never values.
    const res = spawnSync("npx", cliArgs, { stdio: ["ignore", "inherit", "inherit"], shell: true });
    if (res.status !== 0) {
      throw new UsageError(
        "supabase secrets set failed. Nothing was printed. " +
          (yes ? "Check that you are logged in and linked (npx supabase login / link)." : "If it asked for confirmation, re-run with --yes."),
      );
    }
  } finally {
    cleanup(); // always: success or failure
  }

  console.log(`\n✔ Uploaded FIREBASE_PROJECT_ID, FIREBASE_SERVICE_ACCOUNT${origins ? ", ALLOWED_ORIGINS" : ""}`);
  console.log(`  service account: ${sa.client_email}`);
  console.log("  The key itself was not printed. Temporary file deleted.");
}

try {
  main();
} catch (err) {
  cleanup();
  console.error(`\n✖ ${err instanceof UsageError ? err.message : "Unexpected error (details hidden to avoid leaking secrets)."}\n`);
  process.exitCode = 1;
}
