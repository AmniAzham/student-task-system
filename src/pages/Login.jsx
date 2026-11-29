import { useState } from "react";
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  updateProfile,
} from "firebase/auth";
import { auth } from "../firebase";
import { authErrorMessage } from "../lib/errors";
import { passwordProblem } from "../lib/password";
import { LogoIcon } from "../components/Icons.jsx";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function Login() {
  const [mode, setMode] = useState("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  const switchMode = (m) => {
    setMode(m);
    setError("");
    setInfo("");
    setPassword("");
    setConfirm("");
  };

  const validate = () => {
    if (!EMAIL_RE.test(email.trim()))
      return "Please enter a valid email address.";
    if (mode === "reset") return null;
    if (mode === "login")
      return password ? null : "Please enter your password.";
    if (name.trim().length > 50)
      return "Name must be 50 characters or fewer.";
    const problem = passwordProblem(password);
    if (problem) return problem;
    if (password !== confirm) return "Passwords do not match.";
    return null;
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;

    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }

    setBusy(true);
    setError("");
    setInfo("");

    try {
      if (mode === "login") {
        // Unverified users are sent to the "Verify your email" page by App.
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } else if (mode === "register") {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        if (name.trim()) await updateProfile(cred.user, { displayName: name.trim() });
        await sendEmailVerification(cred.user);
        // App now shows the "Verify your email" page for this signed-in user.
      } else {
        try {
          await sendPasswordResetEmail(auth, email.trim());
        } catch (err) {
          // Never reveal whether an account exists for this email.
          if (err?.code !== "auth/user-not-found") throw err;
        }
        setInfo("If an account exists for that email, a password reset link has been sent.");
      }
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const titles = {
    login: "Welcome back",
    register: "Create your account",
    reset: "Reset password",
  };

  const buttons = {
    login: "Login",
    register: "Register",
    reset: "Send reset link",
  };

  return (
    <div className="auth-page">
      <div className="auth-hero" aria-hidden="true">
        <LogoIcon width={56} height={56} />
        <h1>Student Task Web App</h1>
        <p>Manage, track and complete your tasks - securely.</p>
      </div>

      <main className="auth-card">
        <h2>{titles[mode]}</h2>

        {mode !== "reset" && (
          <div className="tabs" role="tablist" aria-label="Login or register">
            <button
              role="tab"
              aria-selected={mode === "login"}
              className={mode === "login" ? "tab active" : "tab"}
              onClick={() => switchMode("login")}
              type="button"
            >
              Login
            </button>
            <button
              role="tab"
              aria-selected={mode === "register"}
              className={mode === "register" ? "tab active" : "tab"}
              onClick={() => switchMode("register")}
              type="button"
            >
              Register
            </button>
          </div>
        )}

        <form onSubmit={submit} noValidate className="form">
          {mode === "register" && (
            <div className="field">
              <label htmlFor="name">
                Name <span className="muted">(optional)</span>
              </label>
              <input
                id="name"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                maxLength={50}
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              maxLength={254}
            />
          </div>

          {mode !== "reset" && (
            <div className="field">
              <label htmlFor="password">Password</label>
              <input
                id="password"
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={
                  mode === "login" ? "current-password" : "new-password"
                }
                required
                maxLength={72}
              />
              {mode === "register" && (
                <small className="field-hint">
                  At least 8 characters with upper-case, lower-case and a number.
                </small>
              )}
            </div>
          )}

          {mode === "register" && (
            <div className="field">
              <label htmlFor="confirm">Confirm password</label>
              <input
                id="confirm"
                className="input"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                required
                maxLength={72}
              />
            </div>
          )}

          {error && (
            <div className="alert alert-error" role="alert">{error}</div>
          )}
          {info && (
            <div className="alert alert-info" role="status">{info}</div>
          )}

          <button
            className="btn btn-primary btn-block"
            type="submit"
            disabled={busy}
          >
            {busy ? "Please wait..." : buttons[mode]}
          </button>
        </form>

        <div className="auth-links">
          {mode === "login" && (
            <button
              className="link-btn"
              type="button"
              onClick={() => switchMode("reset")}
            >
              Forgot password?
            </button>
          )}
          {mode === "reset" && (
            <button
              className="link-btn"
              type="button"
              onClick={() => switchMode("login")}
            >
              Back to login
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
