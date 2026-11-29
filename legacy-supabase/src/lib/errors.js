// Turns Supabase errors into short, friendly messages. Raw error text is never
// shown to users (it can leak implementation details).

const AUTH_MESSAGES = {
  // Deliberately identical for "no such user" and "wrong password" so the UI
  // never reveals which email addresses have accounts.
  invalid_credentials: "Incorrect email or password.",
  user_not_found: "Incorrect email or password.",
  email_not_confirmed: "Please verify your email address first. Check your inbox for the link.",
  email_address_invalid: "Please enter a valid email address.",
  validation_failed: "Please check the details you entered.",
  weak_password:
    "Password does not meet the requirements (at least 8 characters, including upper-case, lower-case and a number).",
  same_password: "Your new password must be different from the old one.",
  user_already_exists: "Could not create the account. If you already have one, please log in instead.",
  email_exists: "Could not create the account. If you already have one, please log in instead.",
  over_request_rate_limit: "Too many attempts. Please wait a few minutes and try again.",
  over_email_send_rate_limit: "Too many emails sent. Please wait a few minutes and try again.",
  user_banned: "This account has been disabled.",
  signup_disabled: "Registration is currently disabled.",
  email_provider_disabled: "This sign-in method is not enabled.",
  session_not_found: "Your session has expired. Please log in again.",
  session_expired: "Your session has expired. Please log in again.",
  otp_expired: "This link is invalid or has expired. Please request a new one.",
};

export function authErrorMessage(error) {
  if (error?.code && AUTH_MESSAGES[error.code]) return AUTH_MESSAGES[error.code];
  if (error?.name === "AuthRetryableFetchError" || error?.status === 0) {
    return "Network error. Check your connection and try again.";
  }
  if (error?.status === 429) return AUTH_MESSAGES.over_request_rate_limit;
  return "Something went wrong. Please try again.";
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
