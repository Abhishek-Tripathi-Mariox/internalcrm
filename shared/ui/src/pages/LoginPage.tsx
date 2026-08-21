import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { ApiError, api } from "../api";
import { useAuth, usePortal } from "../auth";
import { Icon } from "../icons";

export function LoginPage() {
  const { user, loading, login } = useAuth();
  const { basePath, label, tagline, devCredential, requiredRoles } =
    usePortal();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  // "I forgot my password" — no reset link is emailed; the request lands in the
  // inbox of the people already allowed to set this account's password.
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpNote, setHelpNote] = useState("");
  const [helpBusy, setHelpBusy] = useState(false);
  const [helpDone, setHelpDone] = useState<string | null>(null);
  const [helpError, setHelpError] = useState<string | null>(null);

  // Admins sit at the top of the chain, so this portal has nobody to notify.
  const canAskForHelp = !requiredRoles.every((r) => r === "SUPER_ADMIN");

  if (!loading && user) return <Navigate to={basePath} replace />;

  const openHelp = () => {
    setHelpError(null);
    setHelpDone(null);
    setHelpNote("");
    setHelpOpen(true);
  };

  const onRequestHelp = async (e: FormEvent) => {
    e.preventDefault();
    setHelpError(null);
    setHelpBusy(true);
    try {
      const res = await api.post<{ message: string }>("/auth/password-help", {
        email: email.trim(),
        note: helpNote.trim() || undefined,
      });
      setHelpDone(res.message);
    } catch (err) {
      setHelpError(
        err instanceof ApiError
          ? err.message
          : "Could not send the request. Please try again.",
      );
    } finally {
      setHelpBusy(false);
    }
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email.trim(), password);
      navigate(basePath, { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Login failed. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <div className="brand-mark">
            <Icon name="cube" size={20} />
          </div>
          <span className="brand-name">MarioX OS</span>
        </div>
        {helpOpen ? (
          <>
            <h1>Forgot your password?</h1>
            <p className="login-sub">
              Enter your work email. Your team lead, your manager and the admins
              get a notification, and one of them will set a new password for
              you.
            </p>

            {helpDone ? (
              <>
                <div className="form-note" role="status">
                  <Icon name="check" size={16} />
                  <span>{helpDone}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-block"
                  onClick={() => setHelpOpen(false)}
                >
                  Back to sign in
                </button>
              </>
            ) : (
              <>
                {helpError && (
                  <div className="form-error" role="alert">
                    {helpError}
                  </div>
                )}
                <form onSubmit={onRequestHelp}>
                  <div className="field">
                    <label htmlFor="help-email">Email</label>
                    <input
                      id="help-email"
                      className="input"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="help-note">Message (optional)</label>
                    <textarea
                      id="help-note"
                      className="input"
                      rows={3}
                      maxLength={300}
                      value={helpNote}
                      onChange={(e) => setHelpNote(e.target.value)}
                      placeholder="Anything they should know — e.g. when you need it by."
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary btn-block"
                    disabled={helpBusy}
                  >
                    {helpBusy ? "Sending…" : "Notify my team lead"}
                  </button>
                </form>
                <button
                  type="button"
                  className="link-btn login-link"
                  onClick={() => setHelpOpen(false)}
                >
                  Back to sign in
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <h1>{label}</h1>
            <p className="login-sub">{tagline}</p>

            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}

            <form onSubmit={onSubmit}>
              <div className="field">
                <label htmlFor="email">Email</label>
                <input
                  id="email"
                  className="input"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                />
              </div>
              <div className="field">
                <label htmlFor="password">Password</label>
                <div className="input-with-action">
                  <input
                    id="password"
                    className="input"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                  />
                  {/* type="button" so hitting Enter in the field still submits. */}
                  <button
                    type="button"
                    className="input-action"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={
                      showPassword ? "Hide password" : "Show password"
                    }
                    aria-pressed={showPassword}
                    title={showPassword ? "Hide password" : "Show password"}
                    tabIndex={-1}
                  >
                    <Icon name={showPassword ? "eye-off" : "eye"} size={18} />
                  </button>
                </div>
              </div>
              <button
                type="submit"
                className="btn btn-primary btn-block"
                disabled={busy}
              >
                {busy ? "Signing in…" : "Sign in"}
              </button>
            </form>

            {canAskForHelp && (
              <button
                type="button"
                className="link-btn login-link"
                onClick={openHelp}
              >
                Forgot password?
              </button>
            )}
          </>
        )}

        <div className="dev-hint">
          Development login: <code>{devCredential}</code> /{" "}
          <code>Password123!</code>
        </div>
      </div>
    </div>
  );
}
