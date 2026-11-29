// Edge Function: create-task
// Verifies the caller's Firebase ID token, then performs the operation in a
// Cloud Firestore transaction. See ../_shared/handler.ts for the pipeline.
import { makeHandler, operations } from "../_shared/handler.ts";
import { serveOperation } from "../_shared/deps.ts";

serveOperation((deps) => makeHandler(operations.createTask, deps));
