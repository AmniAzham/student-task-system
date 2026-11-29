// LOCAL EMULATOR ONLY: switch the email-verification requirement on or off.
//   npm run emu:verification -- on
//   npm run emu:verification -- off
// (The emulators must be running: `npm run emulators`.)
// For PRODUCTION, change the value in the Firebase console instead
// (Firestore Database -> Data -> config -> security). See docs/MANUAL-SETUP-GUIDE.md.
import { createRequire } from "node:module";

const arg = process.argv[2];
if (!["on", "off"].includes(arg)) {
  console.error('Usage: npm run emu:verification -- on|off');
  process.exit(2);
}
process.env.FIRESTORE_EMULATOR_HOST ??= "127.0.0.1:8080"; // refuse to touch production
const require = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
initializeApp({ projectId: "demo-student-task" });
await getFirestore().doc("config/security").set({ requireEmailVerification: arg === "on" });
console.log(`Email verification is now ${arg === "on" ? "REQUIRED" : "NOT required"} (local emulator).`);
console.log("Users may need to log out and in again (or reload) to see the change.");
