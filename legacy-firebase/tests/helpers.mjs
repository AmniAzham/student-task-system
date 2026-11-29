// Shared helpers for the emulator test suites.
//
// IMPORTANT: these tests call the Cloud Functions as RAW HTTP requests (the
// same thing an attacker with curl/Postman would do). They do not go through
// the React app, so frontend checks cannot hide a backend weakness.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

export const PROJECT = process.env.GCLOUD_PROJECT || "demo-test";
export const AUTH_URL = "http://127.0.0.1:9099";
export const FS_URL = "http://127.0.0.1:8080";
export const FN_URL = `http://127.0.0.1:5001/${PROJECT}/asia-southeast1`;
export const ALLOWED_ORIGIN = "http://localhost:5173";

// Admin SDK (from the functions folder) is used ONLY to inspect/prepare the
// database in tests. It is the "god view" used to check what really happened.
const require = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
if (!getApps().length) initializeApp({ projectId: PROJECT });
export const adminDb = getFirestore();

// ---------- Auth emulator ----------
async function authPost(path, body, headers = {}) {
  const res = await fetch(`${AUTH_URL}/identitytoolkit.googleapis.com/v1/${path}?key=fake-api-key`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`auth ${path} failed: ${JSON.stringify(json)}`);
  return json;
}

let userCounter = 0;
/** Registers a new user. verified=true marks the email as verified. */
export async function createUser({ verified = true, label = "user" } = {}) {
  userCounter += 1;
  const email = `${label}${userCounter}-${randomUUID().slice(0, 6)}@example.com`;
  const password = "Str0ngPassw0rd!";
  const signUp = await authPost("accounts:signUp", { email, password, returnSecureToken: true });
  if (verified) {
    await authPost(`projects/${PROJECT}/accounts:update`, { localId: signUp.localId, emailVerified: true },
      { authorization: "Bearer owner" });
  }
  const signIn = await authPost("accounts:signInWithPassword", { email, password, returnSecureToken: true });
  return { uid: signIn.localId, email, password, idToken: signIn.idToken };
}

export async function clearAuth() {
  await fetch(`${AUTH_URL}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });
}

export async function clearFirestore() {
  await fetch(`${FS_URL}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
}

// ---------- App Check ----------
// The Functions EMULATOR decodes App Check tokens without checking their
// signature (production verifies the signature with Google). So in the
// emulator we can prove "no token => rejected", but forged-token rejection can
// only be proven against the deployed project (see scripts/prod-security-check.mjs).
export function fakeAppCheckToken() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ sub: "1:000000000000:web:test", iat: now, exp: now + 3600 })}.c2ln`;
}

// ---------- Callable functions over raw HTTP ----------
/**
 * Calls a callable function exactly like an attacker would: raw POST.
 * opts.idToken    -> Authorization: Bearer <token>   (omit to be anonymous)
 * opts.appCheck   -> X-Firebase-AppCheck header       (default: a token; false to omit)
 * opts.rawBody    -> send this exact body instead of {data}
 */
export async function callFn(name, data, opts = {}) {
  const headers = { "content-type": "application/json", origin: opts.origin ?? ALLOWED_ORIGIN };
  if (opts.idToken) headers.authorization = `Bearer ${opts.idToken}`;
  if (opts.authorization) headers.authorization = opts.authorization;
  if (opts.appCheck !== false) headers["x-firebase-appcheck"] = opts.appCheck || fakeAppCheckToken();
  const res = await fetch(`${FN_URL}/${name}`, {
    method: "POST",
    headers,
    body: opts.rawBody !== undefined ? opts.rawBody : JSON.stringify({ data }),
  });
  let body = null;
  const text = await res.text();
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  return { status: res.status, body, result: body?.result, error: body?.error, headers: res.headers };
}

/** Convenience: call as a signed-in user with App Check. */
export const as = (user) => (name, data, extra = {}) => callFn(name, data, { idToken: user.idToken, ...extra });

export const newRequestId = () => randomUUID();

export async function createTaskAs(user, title = "My task") {
  const r = await callFn("createTask", { title, requestId: newRequestId() }, { idToken: user.idToken });
  if (!r.result?.taskId) throw new Error(`createTask failed: ${JSON.stringify(r.body)}`);
  return r.result.taskId;
}

// ---------- Security config & state ----------
export async function setEmailVerificationRequired(value) {
  if (value === undefined) {
    await adminDb.doc("config/security").delete();
  } else {
    await adminDb.doc("config/security").set({ requireEmailVerification: value });
  }
}

/** Simulates "a minute has passed" for the user's rate-limit window. */
export async function resetRateWindow(uid) {
  await adminDb.doc(`userStats/${uid}`).set({ windowStart: 0, windowCount: 0 }, { merge: true });
}

export async function tasksOf(uid) {
  const snap = await adminDb.collection("tasks").where("uid", "==", uid).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function statsOf(uid) {
  return (await adminDb.doc(`userStats/${uid}`).get()).data() || {};
}

// ---------- Firestore REST as a normal client (Security Rules apply) ----------
export async function firestoreRest(method, path, idToken, body) {
  const headers = { "content-type": "application/json" };
  if (idToken) headers.authorization = `Bearer ${idToken}`;
  const res = await fetch(`${FS_URL}/v1/projects/${PROJECT}/databases/(default)/documents${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
