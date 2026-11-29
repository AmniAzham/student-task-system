import { useState } from "react";
import { supabase } from "../supabase";
import { authErrorMessage } from "../lib/errors";
import { passwordProblem } from "../lib/password";
import { logout } from "../components/Layout.jsx";
import { ShieldIcon } from "../components/Icons.jsx";
import { useToast } from "../components/Toast.jsx";

/** Shown after the user opens a password-reset link from their email. */
export default function ResetPassword({ user, onDone }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const problem = passwordProblem(password) || (password !== confirm ? "Passwords do not match." : null);
    if (problem) return setError(problem);
    setBusy(true);
    setError("");
    try {
      const { error: err } = await supabase.auth.updateUser({ password });
      if (err) throw err;
      toast("Password updated.");
      onDone();
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page auth-page-single">
      <main className="auth-card">
        <ShieldIcon width={40} height={40} className="accent" />
        <h2>Choose a new password</h2>
        <p className="muted">for <strong>{user.email}</strong></p>
        <form onSubmit={submit} noValidate className="form">
          <div className="field">
            <label htmlFor="new-password">New password</label>
            <input id="new-password" className="input" type="password" value={password}
              onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required maxLength={72} />
            <small className="field-hint">At least 8 characters with upper-case, lower-case and a number.</small>
          </div>
          <div className="field">
            <label htmlFor="confirm-password">Confirm new password</label>
            <input id="confirm-password" className="input" type="password" value={confirm}
              onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required maxLength={72} />
          </div>
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
            {busy ? "Please wait..." : "Update password"}
          </button>
        </form>
        <button className="link-btn" onClick={logout}>Cancel (logout)</button>
      </main>
    </div>
  );
}
