// Client-side password rules for instant feedback. Configure the same rules in
// Supabase Dashboard -> Authentication -> Providers/Policies (minimum length 8,
// require lower, upper and digits) so they are also enforced server-side.
export function passwordProblem(pw) {
  if (pw.length < 8) return "Password must be at least 8 characters.";
  if (pw.length > 72) return "Password must be 72 characters or fewer.";
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw))
    return "Password must include upper-case, lower-case letters and a number.";
  return null;
}
