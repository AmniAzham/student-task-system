// Builds the app in emulator mode, then runs the browser test while the
// emulators (Auth, Firestore, Functions, Hosting) are running.
import { execSync } from "node:child_process";

const run = (cmd) => execSync(cmd, { stdio: "inherit" });
run("npx vite build --mode emulator");
run(
  'firebase emulators:exec --project demo-student-task --only auth,firestore,functions,hosting "node scripts/e2e.mjs"',
);
