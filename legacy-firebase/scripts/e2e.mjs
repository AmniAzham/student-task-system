// End-to-end browser test (real Chrome) against the local emulators.
// Run with: npm run test:e2e   (needs Google Chrome installed; set CHROME_PATH if not found)
//
// Covers: register + email verification, add/toggle/edit/delete, XSS rendering,
// the browser trying to WRITE to Firestore directly, two-account isolation,
// responsive screenshots, and security headers + CSP on the Hosting emulator.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";
import assert from "node:assert/strict";

const PROJECT = "demo-student-task";
const APP = "http://127.0.0.1:4173";
const HOSTING = "http://127.0.0.1:5050";
const OUT = "test-results";
mkdirSync(OUT, { recursive: true });

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✔ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err: err.message });
    console.log(`  ✖ ${name}\n      ${err.message.split("\n")[0]}`);
  }
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p));
}

async function waitFor(url, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timeout waiting for ${url}`);
}

async function verifyEmailViaEmulator(email) {
  const res = await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJECT}/oobCodes`);
  const { oobCodes } = await res.json();
  const code = oobCodes.reverse().find((c) => c.email === email && c.requestType === "VERIFY_EMAIL");
  assert.ok(code, "verification email was 'sent' by the app");
  const r = await fetch(code.oobLink);
  assert.ok(r.ok, "verification link works");
}

async function register(page, name, email, password) {
  await page.goto(APP);
  await page.getByRole("tab", { name: "Register" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Register" }).click();
}

async function idTokenFromBrowser(page) {
  // Read the signed-in user's token from the Firebase SDK's IndexedDB storage
  // (exactly what an attacker could do in DevTools on their own session).
  return page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open("firebaseLocalStorageDb");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction("firebaseLocalStorage", "readonly");
      const all = tx.objectStore("firebaseLocalStorage").getAll();
      all.onsuccess = () => {
        const u = all.result.find((r) => r.fbase_key.startsWith("firebase:authUser"));
        resolve(u && { token: u.value.stsTokenManager.accessToken, uid: u.value.uid });
      };
    };
  }));
}

const preview = spawn("npx", ["vite", "preview", "--mode", "emulator", "--host", "127.0.0.1"], {
  stdio: "ignore", shell: process.platform === "win32",
});
let browser;
try {
  await waitFor(APP);
  const chromePath = findChrome();
  assert.ok(chromePath, "Chrome not found; set CHROME_PATH");
  browser = await chromium.launch({ executablePath: chromePath, args: ["--no-sandbox"] });
  const ctxA = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await ctxA.newPage();
  const dialogs = [];
  page.on("dialog", async (d) => { dialogs.push(d.message()); await d.dismiss(); });
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(`${m.text()} <- ${m.location()?.url || ""}`));

  const stamp = Date.now();
  const emailA = `studenta${stamp}@example.com`;
  const emailB = `studentb${stamp}@example.com`;
  const PW = "Passw0rdDemo!";

  console.log("\nE2E: Account A");
  await step("client-side validation blocks weak password", async () => {
    await page.goto(APP);
    await page.getByRole("tab", { name: "Register" }).click();
    await page.getByLabel("Email").fill(emailA);
    await page.getByLabel("Password", { exact: true }).fill("short");
    await page.getByLabel("Confirm password").fill("short");
    await page.getByRole("button", { name: "Register" }).click();
    await page.getByText("at least 8 characters").first().waitFor({ timeout: 3000 });
    await page.screenshot({ path: `${OUT}/register-validation.png` });
  });

  await step("register shows 'Verify your email' (verification required by default)", async () => {
    await register(page, "Student A", emailA, PW);
    await page.getByRole("heading", { name: "Verify your email" }).waitFor({ timeout: 10000 });
  });

  await step("unverified: 'I've verified' without verifying is refused", async () => {
    await page.getByRole("button", { name: "I've verified my email" }).click();
    await page.getByText("not verified yet").waitFor({ timeout: 5000 });
    await page.screenshot({ path: `${OUT}/verify-email.png` });
  });

  await step("after clicking the emailed link, dashboard opens", async () => {
    await verifyEmailViaEmulator(emailA);
    await page.getByRole("button", { name: "I've verified my email" }).click();
    await page.getByRole("heading", { name: /Hi, Student A/ }).waitFor({ timeout: 10000 });
  });

  const addTask = async (title) => {
    await page.getByLabel("New task title").fill(title);
    await page.getByRole("button", { name: "Add Task" }).click();
    await page.locator(".task-title", { hasText: title }).first().waitFor({ timeout: 10000 });
  };

  await step("add 3 tasks; real-time list + stats update", async () => {
    await addTask("Complete lab report");
    await addTask("Deploy Cloud Functions");
    await addTask("Test user-to-user isolation");
    assert.equal(await page.getByTestId("stat-stat-total").innerText(), "3");
    assert.equal(await page.getByTestId("stat-stat-pending").innerText(), "3");
  });

  await step("empty title shows validation error, nothing created", async () => {
    await page.getByLabel("New task title").fill("   ");
    await page.getByRole("button", { name: "Add Task" }).click();
    await page.getByText("Please enter a task title.").waitFor({ timeout: 3000 });
    assert.equal(await page.getByTestId("stat-stat-total").innerText(), "3");
  });

  await step("toggle marks complete (stats: 1 completed)", async () => {
    await page.getByRole("checkbox", { name: /Complete lab report/ }).click(); // state flips after the server confirms (real-time listener)
    await page.waitForFunction(() => document.querySelector('[data-testid="stat-stat-done"]')?.textContent === "1");
  });

  await step("edit renames a task", async () => {
    await page.getByRole("button", { name: 'Edit "Deploy Cloud Functions"' }).click();
    await page.getByLabel("Edit task title").fill("Deploy Cloud Functions to Singapore");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.locator(".task-title", { hasText: "Deploy Cloud Functions to Singapore" }).waitFor({ timeout: 10000 });
  });

  await step("XSS payload in a title is displayed as text and never executes", async () => {
    const payload = `<img src=x onerror="alert('xss')"><script>alert(1)</script>`;
    await addTask(payload);
    await page.waitForTimeout(800);
    assert.equal(dialogs.length, 0, "no alert() ran");
    assert.equal(await page.locator(".task-list img").count(), 0, "no <img> element injected");
  });

  await step("delete asks for confirmation, then removes the task", async () => {
    await page.getByRole("button", { name: /^Delete "<img/ }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="stat-stat-total"]')?.textContent === "3");
  });

  await step("Tasks page filters work", async () => {
    await page.getByRole("link", { name: "Tasks" }).click();
    await page.getByRole("button", { name: /Completed/ }).click();
    assert.equal(await page.getByTestId("task-item").count(), 1);
    await page.getByRole("button", { name: /Pending/ }).click();
    assert.equal(await page.getByTestId("task-item").count(), 2);
  });

  await step("Profile page shows account details", async () => {
    await page.getByRole("link", { name: "Profile" }).click();
    await page.getByText(emailA).first().waitFor();
    await page.getByText("Email verified").waitFor();
  });

  await step("normal use produced ZERO browser console errors", async () => {
    assert.deepEqual(consoleErrors, []);
  });

  let aTaskIds = [];
  await step("browser CANNOT write to Firestore directly (using the user's own token)", async () => {
    const { token, uid } = await idTokenFromBrowser(page);
    const out = await page.evaluate(async ({ token, uid, project }) => {
      const base = `http://127.0.0.1:8080/v1/projects/${project}/databases/(default)/documents`;
      const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const create = await fetch(`${base}/tasks`, { method: "POST", headers: h,
        body: JSON.stringify({ fields: { uid: { stringValue: uid }, title: { stringValue: "direct write" }, completed: { booleanValue: false } } }) });
      const list = await fetch(`${base}:runQuery`, { method: "POST", headers: h, body: JSON.stringify({ structuredQuery: {
        from: [{ collectionId: "tasks" }], where: { fieldFilter: { field: { fieldPath: "uid" }, op: "EQUAL", value: { stringValue: uid } } } } }) });
      const docs = (await list.json()).filter((x) => x.document).map((x) => x.document.name.split("/").pop());
      const patch = await fetch(`${base}/tasks/${docs[0]}?updateMask.fieldPaths=title`, { method: "PATCH", headers: h,
        body: JSON.stringify({ fields: { title: { stringValue: "patched directly" } } }) });
      const del = await fetch(`${base}/tasks/${docs[0]}`, { method: "DELETE", headers: h });
      const stats = await fetch(`${base}/userStats/${uid}`, { method: "PATCH", headers: h,
        body: JSON.stringify({ fields: { windowCount: { integerValue: "0" } } }) });
      const cfg = await fetch(`${base}/config/security`, { method: "PATCH", headers: h,
        body: JSON.stringify({ fields: { requireEmailVerification: { booleanValue: false } } }) });
      return { create: create.status, patch: patch.status, del: del.status, stats: stats.status, cfg: cfg.status, docs };
    }, { token, uid, project: PROJECT });
    aTaskIds = out.docs;
    assert.deepEqual({ create: out.create, patch: out.patch, del: out.del, stats: out.stats, cfg: out.cfg },
      { create: 403, patch: 403, del: 403, stats: 403, cfg: 403 });
    assert.equal(aTaskIds.length, 3, "still exactly 3 tasks");
  });

  await step("responsive screenshots (desktop / tablet / mobile)", async () => {
    await page.getByRole("link", { name: "Dashboard" }).click();
    await page.screenshot({ path: `${OUT}/desktop.png`, fullPage: true });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.screenshot({ path: `${OUT}/tablet.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("navigation", { name: "Mobile navigation" }).waitFor();
    await page.screenshot({ path: `${OUT}/mobile.png`, fullPage: true });
    await page.setViewportSize({ width: 1366, height: 860 });
  });

  await step("logout returns to login", async () => {
    await page.getByRole("button", { name: "Logout" }).first().click();
    await page.getByRole("heading", { name: "Welcome back" }).waitFor({ timeout: 5000 });
  });

  await step("wrong password shows a generic message (no account enumeration)", async () => {
    await page.getByLabel("Email").fill(emailA);
    await page.getByLabel("Password", { exact: true }).fill("WrongPass123");
    await page.getByRole("button", { name: "Login" }).click();
    await page.getByText("Incorrect email or password.").waitFor({ timeout: 5000 });
    await page.getByLabel("Email").fill(`nobody${stamp}@example.com`);
    await page.getByRole("button", { name: "Login" }).click();
    await page.getByText("Incorrect email or password.").waitFor({ timeout: 5000 });
  });

  console.log("\nE2E: Account B (isolation)");
  const ctxB = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const pageB = await ctxB.newPage();
  await step("Account B registers, verifies and sees ZERO tasks", async () => {
    await register(pageB, "Student B", emailB, PW);
    await pageB.getByRole("heading", { name: "Verify your email" }).waitFor({ timeout: 10000 });
    await verifyEmailViaEmulator(emailB);
    await pageB.getByRole("button", { name: "I've verified my email" }).click();
    await pageB.getByRole("heading", { name: /Hi, Student B/ }).waitFor({ timeout: 10000 });
    await pageB.getByText("No tasks yet").waitFor({ timeout: 5000 });
    assert.equal(await pageB.getByTestId("stat-stat-total").innerText(), "0");
  });

  await step("Account B, from DevTools, cannot read/modify A's tasks directly or via functions", async () => {
    const { token } = await idTokenFromBrowser(pageB);
    const out = await pageB.evaluate(async ({ token, ids, project }) => {
      const base = `http://127.0.0.1:8080/v1/projects/${project}/databases/(default)/documents`;
      const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const get = await fetch(`${base}/tasks/${ids[0]}`, { headers: h });
      const del = await fetch(`${base}/tasks/${ids[0]}`, { method: "DELETE", headers: h });
      const fn = await fetch(`http://127.0.0.1:5001/${project}/asia-southeast1/deleteTask`, {
        method: "POST", headers: h, body: JSON.stringify({ data: { taskId: ids[0] } }) });
      return { get: get.status, del: del.status, fn: (await fn.json()).error?.status };
    }, { token, ids: aTaskIds, project: PROJECT });
    assert.deepEqual(out, { get: 403, del: 403, fn: "NOT_FOUND" });
  });

  await step("A's 3 tasks still exist after B's attacks", async () => {
    const page2 = await ctxA.newPage();
    await page2.goto(APP);
    await page2.getByLabel("Email").fill(emailA);
    await page2.getByLabel("Password", { exact: true }).fill(PW);
    await page2.getByRole("button", { name: "Login" }).click();
    await page2.getByRole("heading", { name: /Hi, Student A/ }).waitFor({ timeout: 10000 });
    await page2.waitForFunction(() => document.querySelector('[data-testid="stat-stat-total"]')?.textContent === "3");
  });

  console.log("\nE2E: Hosting security headers & CSP");
  await step("Hosting serves all security headers", async () => {
    const res = await fetch(`${HOSTING}/`);
    const h = Object.fromEntries(res.headers);
    for (const k of ["content-security-policy", "x-frame-options", "x-content-type-options", "referrer-policy",
      "strict-transport-security", "permissions-policy", "cross-origin-opener-policy"]) {
      assert.ok(h[k], `missing ${k}`);
    }
    assert.match(h["content-security-policy"], /frame-ancestors 'none'/);
    assert.doesNotMatch(h["content-security-policy"], /script-src[^;]*'unsafe-inline'/);
  });

  await step("CSP blocks injected inline scripts in the browser", async () => {
    const ctxC = await browser.newContext();
    const p = await ctxC.newPage();
    await p.goto(`${HOSTING}/`);
    const ran = await p.evaluate(async () => {
      window.__pwned = false;
      const s = document.createElement("script");
      s.textContent = "window.__pwned = true";
      document.body.appendChild(s);
      await new Promise((r) => setTimeout(r, 200));
      return window.__pwned;
    });
    assert.equal(ran, false, "inline script executed despite CSP");
    await ctxC.close();
  });

  if (consoleErrors.length) {
    console.log(`\n  Console errors AFTER the deliberate attack steps (expected: blocked requests):`);
    consoleErrors.forEach((e) => console.log(`    - ${e}`));
  }
} finally {
  await browser?.close();
  preview.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nE2E result: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
