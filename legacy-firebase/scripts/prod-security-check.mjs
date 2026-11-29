// Production security check: run this AFTER deploying, against YOUR OWN project.
// It proves the things that the local emulator cannot prove (real token
// signature checks, real App Check enforcement, real hosting headers).
//
// Usage (PowerShell):
//   $env:PROJECT_ID="your-project-id"; $env:API_KEY="your-web-api-key"
//   $env:A_EMAIL="studenta@..."; $env:A_PASSWORD="..."
//   $env:B_EMAIL="studentb@..."; $env:B_PASSWORD="..."
//   node scripts/prod-security-check.mjs
//
// Use two VERIFIED demo accounts. Nothing is modified; every attack must fail.
const { PROJECT_ID, API_KEY, A_EMAIL, A_PASSWORD, B_EMAIL, B_PASSWORD } = process.env;
const HOSTING_URL = process.env.HOSTING_URL || `https://${PROJECT_ID}.web.app`;
const REGION = "asia-southeast1";
const FN = (name) => `https://${REGION}-${PROJECT_ID}.cloudfunctions.net/${name}`;
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

if (!PROJECT_ID || !API_KEY || !A_EMAIL || !A_PASSWORD || !B_EMAIL || !B_PASSWORD) {
  console.error("Set PROJECT_ID, API_KEY, A_EMAIL, A_PASSWORD, B_EMAIL, B_PASSWORD first (see top of file).");
  process.exit(2);
}

const results = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push(true);
    console.log(`PASS  ${name}${detail ? `  (${detail})` : ""}`);
  } catch (e) {
    results.push(false);
    console.log(`FAIL  ${name}\n      ${e.message}`);
  }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

async function signIn(email, password) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`, {
    method: "POST",
    headers: { "content-type": "application/json", referer: HOSTING_URL + "/" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`sign-in failed for ${email}: ${j.error?.message}`);
  return { token: j.idToken, uid: j.localId };
}

async function callFn(name, data, headers = {}) {
  const r = await fetch(FN(name), {
    method: "POST",
    headers: { "content-type": "application/json", origin: HOSTING_URL, ...headers },
    body: JSON.stringify({ data }),
  });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, error: body.error?.status };
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const forgeJwt = (payload) => `${b64({ alg: "RS256", kid: "fake", typ: "JWT" })}.${b64(payload)}.ZmFrZXNpZ25hdHVyZQ`;

console.log(`\nProduction security check for ${PROJECT_ID}\n`);
const A = await signIn(A_EMAIL, A_PASSWORD);
const B = await signIn(B_EMAIL, B_PASSWORD);
const fakeTaskId = "0".repeat(32);

await check("Hosting sends security headers (CSP, HSTS, X-Frame-Options, nosniff)", async () => {
  const r = await fetch(HOSTING_URL);
  for (const h of ["content-security-policy", "strict-transport-security", "x-frame-options", "x-content-type-options"]) {
    expect(r.headers.get(h), `missing header ${h}`);
  }
});

await check("HTTP is redirected to HTTPS", async () => {
  const r = await fetch(HOSTING_URL.replace("https://", "http://"), { redirect: "manual" });
  expect([301, 302, 307, 308].includes(r.status), `status ${r.status}`);
});

await check("Unauthenticated function call is rejected", async () => {
  const r = await callFn("deleteTask", { taskId: fakeTaskId });
  expect(r.status === 401 || r.status === 400, `status ${r.status} ${r.error}`);
  return `${r.status} ${r.error}`;
});

await check("FORGED ID token (fake signature, claims to be Account A) is rejected", async () => {
  const now = Math.floor(Date.now() / 1000);
  const forged = forgeJwt({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, sub: A.uid,
    user_id: A.uid, email_verified: true, iat: now, exp: now + 3600, auth_time: now });
  const r = await callFn("deleteTask", { taskId: fakeTaskId }, { authorization: `Bearer ${forged}` });
  expect(r.status === 401, `status ${r.status} ${r.error}`);
});

await check("Real login token WITHOUT App Check is rejected (script/curl cannot use the API)", async () => {
  const r = await callFn("createTask", { title: "should not exist", requestId: crypto.randomUUID() },
    { authorization: `Bearer ${A.token}` });
  expect(r.status >= 400 && r.error !== undefined, `status ${r.status}`);
  return `${r.status} ${r.error}`;
});

await check("Real login token + FORGED App Check token is rejected", async () => {
  const now = Math.floor(Date.now() / 1000);
  const forgedAppCheck = forgeJwt({ sub: "1:123:web:fake", aud: [`projects/${PROJECT_ID}`], iat: now, exp: now + 3600 });
  const r = await callFn("createTask", { title: "should not exist", requestId: crypto.randomUUID() },
    { authorization: `Bearer ${A.token}`, "x-firebase-appcheck": forgedAppCheck });
  expect(r.status >= 400, `status ${r.status}`);
  return `${r.status} ${r.error}`;
});

await check("Account A cannot write to Firestore directly (REST)", async () => {
  const r = await fetch(`${FS}/tasks`, {
    method: "POST",
    headers: { authorization: `Bearer ${A.token}`, "content-type": "application/json" },
    body: JSON.stringify({ fields: { uid: { stringValue: A.uid }, title: { stringValue: "direct" } } }),
  });
  expect(r.status === 403 || r.status === 401, `status ${r.status}`);
  return `${r.status}`;
});

await check("Account B cannot list or query Account A's tasks (REST)", async () => {
  const r = await fetch(`${FS}:runQuery`, {
    method: "POST",
    headers: { authorization: `Bearer ${B.token}`, "content-type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "tasks" }],
      where: { fieldFilter: { field: { fieldPath: "uid" }, op: "EQUAL", value: { stringValue: A.uid } } } } }),
  });
  expect(r.status === 403 || r.status === 401, `status ${r.status}`);
  return `${r.status}`;
});

await check("Account B cannot change the security config (REST)", async () => {
  const r = await fetch(`${FS}/config/security?updateMask.fieldPaths=requireEmailVerification`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${B.token}`, "content-type": "application/json" },
    body: JSON.stringify({ fields: { requireEmailVerification: { booleanValue: false } } }),
  });
  expect(r.status === 403 || r.status === 401, `status ${r.status}`);
});

await check("Malformed JSON returns an error without a stack trace", async () => {
  const r = await fetch(FN("createTask"), { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
  const text = await r.text();
  expect(r.status >= 400 && r.status < 500, `status ${r.status}`);
  expect(!/at JSON\.parse|node_modules|\.js:\d+/.test(text), "response leaks a stack trace / file paths");
  return `${r.status}`;
});

await check("Untrusted website origin is not allowed by CORS", async () => {
  const r = await fetch(FN("createTask"), { method: "OPTIONS", headers: { origin: "https://evil.example.com",
    "access-control-request-method": "POST" } });
  const allowed = r.headers.get("access-control-allow-origin");
  expect(allowed !== "https://evil.example.com" && allowed !== "*", `allowed ${allowed}`);
});

await check("Login does not reveal whether an email exists (enumeration protection)", async () => {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`, {
    method: "POST", headers: { "content-type": "application/json", referer: HOSTING_URL + "/" },
    body: JSON.stringify({ email: `nobody-${Date.now()}@example.com`, password: "x1234567", returnSecureToken: true }),
  });
  const msg = (await r.json()).error?.message || "";
  expect(!/EMAIL_NOT_FOUND/.test(msg), `got ${msg}: turn on Email Enumeration Protection`);
  return msg;
});

const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
