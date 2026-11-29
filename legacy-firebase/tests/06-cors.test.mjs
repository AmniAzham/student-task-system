// Suite 6: CORS on the callable functions.
//
// Why this suite does NOT use the Functions emulator: the emulator deliberately
// overrides CORS to "allow every origin" (firebase-functions debug feature
// "enableCors"). So here we load the REAL function code in-process with
// emulator mode OFF and the production-style ALLOWED_ORIGINS, wrap it in an
// HTTP server, and send real preflight requests to it.
// (scripts/prod-security-check.mjs repeats this against the deployed project.)
//
// NOTE: CORS only stops OTHER WEBSITES from calling the API from a victim's
// browser. It does NOT stop curl/Postman; that is what auth, App Check and the
// server-side checks (suites 2-5) are for.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../functions/package.json", import.meta.url));
let server;
let base;

before(async () => {
  delete process.env.FUNCTIONS_EMULATOR;
  delete process.env.FIREBASE_DEBUG_FEATURES;
  delete process.env.FIREBASE_DEBUG_MODE;
  process.env.GCLOUD_PROJECT = "demo-cors";
  process.env.ALLOWED_ORIGINS = '["https://my-app.web.app","https://my-app.firebaseapp.com"]';
  const fns = require("./src/index.js");
  const express = require("express");
  const app = express();
  app.all("/createTask", (req, res) => fns.createTask(req, res));
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

async function preflight(origin) {
  return fetch(`${base}/createTask`, {
    method: "OPTIONS",
    headers: {
      origin,
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,content-type,x-firebase-appcheck",
    },
  });
}

describe("CORS (production configuration, real function code)", () => {
  for (const good of ["https://my-app.web.app", "https://my-app.firebaseapp.com"]) {
    test(`allowed origin ${good} receives Access-Control-Allow-Origin`, async () => {
      const res = await preflight(good);
      assert.equal(res.headers.get("access-control-allow-origin"), good);
    });
  }
  for (const evil of [
    "https://evil.example.com",
    "https://my-app.web.app.evil.com",
    "http://my-app.web.app", // plain http is not the same origin
    "null",
    "http://localhost:5173", // dev origin is NOT allowed in production config
  ]) {
    test(`untrusted origin ${evil} is NOT allowed`, async () => {
      const res = await preflight(evil);
      const allowed = res.headers.get("access-control-allow-origin");
      assert.ok(allowed !== evil && allowed !== "*", `got ${allowed}`);
    });
  }
});
