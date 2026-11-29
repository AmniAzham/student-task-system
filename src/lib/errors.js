// Turns Firebase / Edge Function errors into short, friendly messages. Raw
// error text is never shown to users (it can leak implementation details).

const AUTH_MESSAGES = {
  // Deliberately identical for "no such user" and "wrong password" so the UI
  // never reveals which email addresses have accounts.
  "auth/invalid-credential": "Incorrect email or password.",
  "auth/user-not-found": "Incorrect email or password.",
  "auth/wrong-password": "Incorrect email or password.",
  "auth/invalid-login-credentials": "Incorrect email or password.",
  "auth/invalid-email": "Please enter a valid email address.",
  "auth/missing-password": "Please enter your password.",
  "auth/weak-password": "Password is too weak. Use at least 8 characters with letters and numbers.",
  "auth/password-does-not-meet-requirements":
    "Password does not meet the requirements (at least 8 characters, including upper-case, lower-case and a number).",
  "auth/email-already-in-use": "Could not create the account. If you already have one, please log in instead.",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
  "auth/network-request-failed": "Network error. Check your connection and try again.",
  "auth/user-disabled": "This account has been disabled.",
  "auth/operation-not-allowed": "This sign-in method is not enabled.",
  "auth/requires-recent-login": "Please log out and log in again, then retry.",
};

export function authErrorMessage(error) {
  return AUTH_MESSAGES[error?.code] || "Something went wrong. Please try again.";
}

// Messages for these codes are written by us in the Edge Functions
// (supabase/functions/_shared) and are safe to display. Anything else gets a
// generic message.
const SAFE_FUNCTION_CODES = new Set([
  "invalid-argument",
  "not-found",
  "resource-exhausted",
  "permission-denied",
  "unauthenticated",
  "failed-precondition",
  "aborted",
]);

export function functionErrorMessage(error) {
  if (SAFE_FUNCTION_CODES.has(error?.code) && error.message) return error.message;
  if (error?.code === "unavailable") return "Service unavailable. Check your connection and try again.";
  return "Something went wrong. Please try again.";
}
