// Checks that run at the start of EVERY callable function, before any
// business logic: who is calling, from which app, and is their email verified.
const { HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { getFirestore } = require("firebase-admin/firestore");
const { REQUIRE_APP_CHECK, CONFIG_CACHE_SECONDS } = require("./config");

let cachedSecurityConfig = null;
let cachedAt = 0;

/**
 * Reads config/security from Firestore (cached briefly per instance).
 * If the document is missing or unreadable, we fall back to the SECURE
 * default: email verification required.
 */
async function getSecurityConfig() {
  const ttlMs = CONFIG_CACHE_SECONDS.value() * 1000;
  if (cachedSecurityConfig && Date.now() - cachedAt < ttlMs) {
    return cachedSecurityConfig;
  }
  let requireEmailVerification = true;
  try {
    const snap = await getFirestore().doc("config/security").get();
    if (snap.exists && snap.get("requireEmailVerification") === false) {
      requireEmailVerification = false;
    }
  } catch (err) {
    logger.error("config.read_failed", { error: err.message });
  }
  cachedSecurityConfig = { requireEmailVerification };
  cachedAt = Date.now();
  return cachedSecurityConfig;
}

/** Small helper so every security event is logged in the same shape. */
function securityEvent(event, request, extra = {}) {
  logger.warn(`security.${event}`, {
    event,
    uid: request.auth?.uid ?? null,
    ip: request.rawRequest?.ip ?? null,
    ...extra,
  });
}

/**
 * Returns the VERIFIED uid of the caller. The uid always comes from the
 * signed ID token (request.auth), never from request.data.
 */
async function requireCaller(request, fnName) {
  if (REQUIRE_APP_CHECK.value() && !request.app) {
    securityEvent("appcheck_missing", request, { fn: fnName });
    throw new HttpsError("failed-precondition", "This request did not come from the verified app.");
  }
  if (!request.auth || !request.auth.uid) {
    securityEvent("unauthenticated", request, { fn: fnName });
    throw new HttpsError("unauthenticated", "Please login first.");
  }
  const { requireEmailVerification } = await getSecurityConfig();
  if (requireEmailVerification && request.auth.token.email_verified !== true) {
    securityEvent("email_unverified", request, { fn: fnName });
    throw new HttpsError("permission-denied", "Please verify your email address first.");
  }
  return request.auth.uid;
}

module.exports = { requireCaller, securityEvent, getSecurityConfig };
