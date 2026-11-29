import { useState } from "react";
import { supabase, authRedirectUrl } from "../supabase";
import { authErrorMessage } from "../lib/errors";
import { taskStats } from "../components/StatCards.jsx";
import { displayName, logout } from "../components/Layout.jsx";
import { ShieldIcon, LogoutIcon } from "../components/Icons.jsx";
import { useToast } from "../components/Toast.jsx";

function fmt(dateString) {
  return dateString ? new Date(dateString).toLocaleString() : "-";
}

export default function Profile({ user, taskState }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const s = taskStats(taskState.tasks);

  const reset = async () => {
    setBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(user.email, { redirectTo: authRedirectUrl() });
      if (error) throw error;
      toast("Password reset email sent.");
    } catch (err) {
      toast(authErrorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Profile</h1>
          <p className="muted">Your account details</p>
        </div>
      </div>
      <section className="panel profile">
        <div className="profile-head">
          <span className="avatar avatar-lg" aria-hidden="true">{displayName(user).charAt(0).toUpperCase()}</span>
          <div>
            <h2>{displayName(user)}</h2>
            <p className="muted">{user.email}</p>
          </div>
        </div>
        <dl className="details">
          <div><dt>Email verified</dt><dd>{user.email_confirmed_at ? "Yes" : "No"}</dd></div>
          <div><dt>Account created</dt><dd>{fmt(user.created_at)}</dd></div>
          <div><dt>Last sign-in</dt><dd>{fmt(user.last_sign_in_at)}</dd></div>
          <div><dt>Tasks</dt><dd>{s.total} total · {s.completed} completed · {s.pending} pending</dd></div>
        </dl>
        <div className="note">
          <ShieldIcon /> <span>Your tasks are private. Only you can see or change them; this is enforced on the server.</span>
        </div>
        <div className="profile-actions">
          <button className="btn btn-ghost" onClick={reset} disabled={busy}>Send password reset email</button>
          <button className="btn btn-danger" onClick={logout}><LogoutIcon width={18} height={18} /> Logout</button>
        </div>
      </section>
    </>
  );
}
