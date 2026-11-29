// Entry point: four second-generation callable Cloud Functions.
//
// Request pipeline for every function:
//   1. Firebase verifies the ID token / App Check token signatures (platform).
//   2. requireCaller(): App Check present? signed in? email verified (if required)?
//   3. requireShape() + field validators: exact keys, types, lengths, formats.
//   4. Transaction: rate limit, ownership check, task cap, then the write.
//
// NOTE: These functions use the Admin SDK, which BYPASSES Firestore Security
// Rules. That is why steps 2-4 must be done here, in code.
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { initializeApp } = require("firebase-admin/app");
const { REGION, ALLOWED_ORIGINS } = require("./config");
const { requireCaller, securityEvent } = require("./guards");
const { requireShape, validateTitle, validateTaskId, validateRequestId, ValidationError } = require("./validation");
const tasks = require("./tasks");

initializeApp();

const callableOptions = {
  region: REGION,
  cors: ALLOWED_ORIGINS, // only these browser origins may call
  maxInstances: 5, // caps how far an attack can scale (and your bill)
  memory: "256MiB",
  timeoutSeconds: 15,
};

/** Wraps a handler with the shared guards and consistent error handling. */
function secureCallable(name, allowedKeys, parse, handler) {
  return onCall(callableOptions, async (request) => {
    try {
      const uid = await requireCaller(request, name);
      requireShape(request.data, allowedKeys);
      const input = parse(request.data);
      return await handler(request, uid, input);
    } catch (err) {
      if (err instanceof ValidationError) {
        securityEvent("validation_failed", request, { fn: name, reason: err.reason });
        throw new HttpsError("invalid-argument", err.message); // drop internal reason
      }
      if (err instanceof HttpsError) throw err;
      // Unknown error: log details server-side, return a generic message.
      logger.error("unhandled_error", { fn: name, error: err && err.message, stack: err && err.stack });
      throw new HttpsError("internal", "Something went wrong. Please try again.");
    }
  });
}

exports.createTask = secureCallable(
  "createTask",
  ["title", "requestId"],
  (d) => ({ title: validateTitle(d.title), requestId: validateRequestId(d.requestId) }),
  tasks.createTask,
);

exports.toggleTask = secureCallable(
  "toggleTask",
  ["taskId"],
  (d) => ({ taskId: validateTaskId(d.taskId) }),
  tasks.toggleTask,
);

exports.editTask = secureCallable(
  "editTask",
  ["taskId", "title"],
  (d) => ({ taskId: validateTaskId(d.taskId), title: validateTitle(d.title) }),
  tasks.editTask,
);

exports.deleteTask = secureCallable(
  "deleteTask",
  ["taskId"],
  (d) => ({ taskId: validateTaskId(d.taskId) }),
  tasks.deleteTask,
);
