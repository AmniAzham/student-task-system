// Runtime configuration for the Cloud Functions.
//
// Values come from functions/.env.<projectId> (see functions/.env.example).
// Every default below is the SECURE choice, so forgetting to set a value
// never weakens production.
const { defineBoolean, defineInt, defineList } = require("firebase-functions/params");

module.exports = {
  REGION: "asia-southeast1",

  // Reject calls that do not carry an App Check token (proves the request
  // came from your real web app, not from a script). Turn off ONLY for local
  // emulator development, where real App Check tokens cannot be issued.
  REQUIRE_APP_CHECK: defineBoolean("REQUIRE_APP_CHECK", { default: true }),

  // Maximum write operations (create/edit/toggle/delete combined) one user can
  // perform per 60-second window.
  RATE_LIMIT_PER_MINUTE: defineInt("RATE_LIMIT_PER_MINUTE", { default: 30 }),

  // Maximum number of tasks a single user may own (stops database flooding).
  MAX_TASKS_PER_USER: defineInt("MAX_TASKS_PER_USER", { default: 100 }),

  // How long a function instance caches config/security before re-reading it.
  CONFIG_CACHE_SECONDS: defineInt("CONFIG_CACHE_SECONDS", { default: 60 }),

  // Browser origins allowed to call the functions (CORS). Must be a JSON list,
  // e.g. ["https://my-app.web.app"]. If it cannot be read, NO origin is allowed.
  ALLOWED_ORIGINS: defineList("ALLOWED_ORIGINS"),

  // Hard limits on the input we accept.
  TITLE_MAX_CHARS: 100,
};
