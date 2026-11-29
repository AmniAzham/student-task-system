// Firebase initialisation. Which backend we talk to is decided by the Vite
// "mode": `npm run dev` uses .env.emulator (local emulators only);
// `npm run build` uses .env.production.local (your real project).
import { initializeApp } from "firebase/app";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import { getFirestore, connectFirestoreEmulator } from "firebase/firestore";
import { getFunctions, connectFunctionsEmulator } from "firebase/functions";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";

const env = import.meta.env;
// Read directly from import.meta.env so the build removes emulator code from production bundles.
export const USING_EMULATORS = import.meta.env.VITE_USE_EMULATORS === "true";

// The web config is public by design. It identifies the project; it does not
// grant any access by itself. Never put service-account / Admin SDK keys here.
const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};

const app = initializeApp(firebaseConfig);

// App Check proves requests come from THIS web app (via reCAPTCHA Enterprise).
// It must be initialised before other services are used.
if (!USING_EMULATORS && env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY) {
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY),
    isTokenAutoRefreshEnabled: true,
  });
}

export const auth = getAuth(app);
export const db = getFirestore(app);
// Region must match the region the functions are deployed to.
export const functions = getFunctions(app, env.VITE_FUNCTIONS_REGION || "asia-southeast1");

if (USING_EMULATORS) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
}
