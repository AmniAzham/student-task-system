// Firebase initialisation (Authentication + Cloud Firestore).
//
// The Firebase web config is PUBLIC by design: it identifies the project and
// grants no access by itself. Security comes from Firebase Auth, Firestore
// Security Rules (browser can only READ its own tasks) and the Supabase Edge
// Functions (all writes). NEVER put service-account keys in VITE_* variables;
// vite.config.js refuses to build if you do.
import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

// Reference each variable explicitly: using the whole `import.meta.env` object
// would make Vite embed EVERY VITE_* variable in the bundle, even unused ones.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};
const functionsUrl = import.meta.env.VITE_FUNCTIONS_URL;

if (!firebaseConfig.apiKey || !firebaseConfig.projectId || !functionsUrl) {
  throw new Error(
    "Missing VITE_FIREBASE_* or VITE_FUNCTIONS_URL. Copy .env.example to .env.local and fill it in.",
  );
}

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

/** Base URL of the Supabase Edge Functions, e.g. https://<ref>.supabase.co/functions/v1 */
export const FUNCTIONS_URL = functionsUrl.replace(/\/+$/, "");
