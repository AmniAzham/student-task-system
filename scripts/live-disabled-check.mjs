// Live check: a DISABLED Firebase user's still-valid ID token must be rejected.
//
//   node scripts/live-disabled-check.mjs prepare   -> creates a throwaway account, saves its token
//   (you disable that account in Firebase Console -> Authentication -> Users)
//   node scripts/live-disabled-check.mjs check     -> calls the function with the saved token (expect 401)
//   (you then delete the account in the console)
//
// The saved token lives in tests/live/disabled-user.local.json (git-ignored) and
// expires after 1 hour, so run "check" within the hour.
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";

const STATE = "tests/live/disabled-user.local.json";
const env = Object.fromEntries(readFileSync(".env.local", "utf8").split(/\r?\n/)
  .filter((l) => /^VITE_[A-Z_]+=/.test(l))
  .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }));
const KEY = env.VITE_FIREBASE_API_KEY;
const FN = env.VITE_FUNCTIONS_URL.replace(/\/+$/, "");
const ORIGIN = "http://localhost:5173";

async function idt(path, body) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/${path}?key=${KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json", Referer: `${ORIGIN}/` }, body: JSON.stringify(body),
  });
  return { ok: r.ok, body: await r.json() };
}

const phase = process.argv[2];
if (phase === "prepare") {
  const email = `sttest-disabled-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const password = `Tmp-${crypto.randomUUID().slice(0, 10)}Aa1`;
  const r = await idt("accounts:signUp", { email, password, returnSecureToken: true });
  if (!r.ok) throw new Error(`signUp failed: ${r.body?.error?.message}`);
  // Baseline: while enabled, the token is accepted by authentication (403 = only "unverified").
  const base = await fetch(`${FN}/delete-task`, {
    method: "POST", headers: { Authorization: `Bearer ${r.body.idToken}`, "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ taskId: "0".repeat(32) }),
  });
  writeFileSync(STATE, JSON.stringify({ email, password, idToken: r.body.idToken, createdAt: Date.now() }));
  console.log(`Created throwaway account: ${email}`);
  console.log(`Baseline (enabled, unverified): HTTP ${base.status} (expected 403)`);
  console.log("\nNEXT: Firebase Console -> Authentication -> Users -> find that email -> ⋮ -> Disable account.");
  console.log("Then run: node scripts/live-disabled-check.mjs check");
} else if (phase === "check") {
  if (!existsSync(STATE)) throw new Error("Run 'prepare' first.");
  const s = JSON.parse(readFileSync(STATE, "utf8"));
  if (Date.now() - s.createdAt > 55 * 60_000) throw new Error("Saved token is too old (>55 min). Run 'prepare' again.");
  const res = await fetch(`${FN}/delete-task`, {
    method: "POST", headers: { Authorization: `Bearer ${s.idToken}`, "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ taskId: "0".repeat(32) }),
  });
  const login = await idt("accounts:signInWithPassword", { email: s.email, password: s.password, returnSecureToken: true });
  console.log(`Sign-in attempt for disabled account: ${login.ok ? "SUCCEEDED (account not disabled?)" : login.body?.error?.message}`);
  console.log(`Function call with the disabled user's unexpired token: HTTP ${res.status} (expected 401)`);
  console.log(res.status === 401 ? "PASS: disabled user rejected" : "FAIL: disabled user was NOT rejected");
  rmSync(STATE);
  console.log(`\nNEXT: delete ${s.email} in Firebase Console -> Authentication -> Users.`);
  process.exit(res.status === 401 ? 0 : 1);
} else {
  console.log("Usage: node scripts/live-disabled-check.mjs prepare|check");
}
