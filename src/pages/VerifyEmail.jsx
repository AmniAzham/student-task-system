import { useEffect, useState } from "react";
import { sendEmailVerification } from "firebase/auth";
import { auth } from "../firebase";
import { authErrorMessage } from "../lib/errors";
import { logout } from "../components/Layout.jsx";
import { MailIcon } from "../components/Icons.jsx";

const RESEND_COOLDOWN = 60;

export default function VerifyEmail({ user, onVerified }) {
  const [msg, setMsg] = useState({ type: "", text: "" });
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(RESEND_COOLDOWN); // an email was just sent at registration

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const checkVerified = async () => {
    setBusy(true);
    setMsg({ type: "", text: "" });
    try {
      await user.reload();
      if (auth.currentUser?.emailVerified) {
        // Refresh the ID token so Firestore rules see email_verified = true.
        await auth.currentUser.getIdToken(true);
        onVerified();
      } else {
        setMsg({ type: "error", text: "Your email is not verified yet. Click the link in the email first." });
      }
    } catch (err) {
      setMsg({ type: "error", text: authErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setBusy(true);
    try {
      await sendEmailVerification(user);
      setCooldown(RESEND_COOLDOWN);
      setMsg({ type: "info", text: "Verification email sent." });
    } catch (err) {
      setMsg({ type: "error", text: authErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page auth-page-single">
      <main className="auth-card">
        <MailIcon width={40} height={40} className="accent" />
        <h2>Verify your email</h2>
        <p>
          We sent a verification link to <strong>{user.email}</strong>. Open it, then come back and press
          {" "}<em>I&apos;ve verified my email</em>.
        </p>
        {msg.text && (
          <div className={`alert ${msg.type === "error" ? "alert-error" : "alert-info"}`} role="status">{msg.text}</div>
        )}
        <button className="btn btn-primary btn-block" onClick={checkVerified} disabled={busy}>
          I&apos;ve verified my email
        </button>
        <button className="btn btn-ghost btn-block" onClick={resend} disabled={busy || cooldown > 0}>
          {cooldown > 0 ? `Resend email (${cooldown}s)` : "Resend email"}
        </button>
        <button className="link-btn" onClick={logout}>Use a different account (logout)</button>
      </main>
    </div>
  );
}
