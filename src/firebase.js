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

const env = import.meta.env;

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};

if (!firebaseConfig.apiKey || !firebaseConfig.projectId || !env.VITE_FUNCTIONS_URL) {
  throw new Error(
    "Missing VITE_FIREBASE_* or VITE_FUNCTIONS_URL. Copy .env.example to .env.local and fill it in.",
  );
}

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

/** Base URL of the Supabase Edge Functions, e.g. https://<ref>.supabase.co/functions/v1 */
export const FUNCTIONS_URL = env.VITE_FUNCTIONS_URL.replace(/\/+$/, "");
