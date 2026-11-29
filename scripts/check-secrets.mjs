// Scans the project (and the built bundle in dist/) for leaked credentials and
// for dangerous Firestore rules. Prints file names only, never the secret.
//   npm run build && npm run check:secrets
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", ".vercel", ".firebase"]);
const PATTERNS = [
  ["PEM private key", /-----BEGIN (RSA |EC )?PRIVATE KEY-----(\\n|\r?\n)[A-Za-z0-9+/]{40,}/],
  ["service-account JSON", /"type"\s*:\s*"service_account"[\s\S]{0,4000}"private_key"\s*:\s*"-----BEGIN/],
  ["Supabase secret key", /sb_secret_[A-Za-z0-9_-]{20,}/],
  ["Supabase service_role JWT", /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]*cm9sZSI6InNlcnZpY2Vfcm9sZS[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+/],
  ["Google OAuth access token", /ya29\.[A-Za-z0-9_-]{30,}/],
];

// Firebase web API keys are public by design (they ship in the bundle), but
// they should still not be committed: GitHub secret scanning flags them.
PATTERNS.push(["Google API key", /AIza[0-9A-Za-z_-]{35}/]);

const findings = [];

// Inside a git repo: scan exactly what would be committed (tracked + untracked
// but not ignored). Outside git: walk the folder.
let gitFiles = null;
try {
  const { execSync } = await import("node:child_process");
  gitFiles = execSync("git ls-files --cached --others --exclude-standard -z", { stdio: ["ignore", "pipe", "ignore"] })
    .toString("utf8").split("\0").filter(Boolean);
} catch { /* not a git repo */ }

function scanFile(p) {
  let st;
  try { st = statSync(p); } catch { return; }
  if (st.size > 5_000_000 || /\.(png|jpe?g|gif|ico|webp)$/i.test(p)) return;
  const text = readFileSync(p, "utf8");
  for (const [label, re] of PATTERNS) if (re.test(text)) findings.push(`${label}: ${p}`);
}

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { walk(p); continue; }
    scanFile(p);
  }
}
if (gitFiles) {
  console.log(`Scanning ${gitFiles.length} files that git would commit...`);
  gitFiles.forEach(scanFile);
} else {
  walk(".");
}

// Bundle must not contain any of the service-account variable names either.
if (existsSync("dist")) {
  const bundle = readdirSync("dist/assets").map((f) => readFileSync(join("dist/assets", f), "utf8")).join("\n");
  for (const s of ["FIREBASE_SERVICE_ACCOUNT", "private_key", "client_email", "SUPABASE_SERVICE_ROLE_KEY"]) {
    if (bundle.includes(s)) findings.push(`bundle references "${s}"`);
  }
} else {
  console.warn("! dist/ not found - run npm run build first to scan the bundle.");
}

// Firestore rules sanity.
const rules = readFileSync("firestore.rules", "utf8").replace(/\/\/.*$/gm, "");
if (/allow\s+[^;]*:\s*if\s+true\s*;/.test(rules)) findings.push("firestore.rules contains 'if true'");
if (/allow\s+(read|write|create|update|delete)[^;]*;/.test(rules) === false) findings.push("firestore.rules: no allow statements found?");
if (/match\s+\/tasks\/\{[^}]+\}\s*\{[\s\S]*?allow\s+create,\s*update,\s*delete:\s*if\s+false;/.test(rules) === false) {
  findings.push("firestore.rules: tasks are not write-protected (expected 'allow create, update, delete: if false;')");
}

if (findings.length) {
  console.error("✖ Potential secret / rules problems:\n - " + findings.join("\n - "));
  process.exit(1);
}
console.log("✔ No credentials found in the project or bundle; Firestore rules deny client writes to tasks.");
