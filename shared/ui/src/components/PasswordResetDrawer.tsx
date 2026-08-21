import { useEffect, useState, type FormEvent } from "react";
import type { Role } from "../../../types/src/index";
import { roleLabel } from "../../../utils/src/index";
import { ApiError, api } from "../api";
import { Icon } from "../icons";
import { Drawer } from "./Drawer";
import { useToast } from "./Toast";

export interface ResetTarget {
  id: string;
  name: string;
  email: string;
  role?: Role;
  /** The request this reset closes, when it came from the inbox. */
  requestId?: string;
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** A readable one-off password: no look-alike characters to dictate over a call. */
function suggestPassword(): string {
  const bytes = new Uint32Array(12);
  crypto.getRandomValues(bytes);
  const body = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
  return `${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
}

/**
 * Sets someone else's password. Used from the notification inbox and from a
 * team member's row — the server re-checks that the target is really in the
 * actor's scope either way.
 */
export function PasswordResetDrawer({
  target,
  onClose,
  onDone,
}: {
  target: ResetTarget | null;
  onClose: () => void;
  onDone?: () => void;
}) {
  const { toast } = useToast();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (target) {
      setPassword("");
      setConfirm("");
      setShown(false);
      setError(null);
    }
  }, [target]);

  if (!target) return null;

  const generate = () => {
    const next = suggestPassword();
    setPassword(next);
    setConfirm(next);
    setShown(true);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      toast("success", "Password copied.");
    } catch {
      toast("error", "Could not copy — select the field and copy manually.");
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("The new password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setSaving(true);
    try {
      await api.post("/password-requests/reset", {
        userId: target.id,
        newPassword: password,
      });
      toast("success", `${target.name} can sign in with the new password.`);
      onDone?.();
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not reset the password.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open
      title="Set a new password"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="reset-password-form"
            className="btn btn-primary"
            disabled={saving}
          >
            {saving ? "Saving…" : "Set password"}
          </button>
        </>
      }
    >
      <div className="reset-target">
        <div className="name">{target.name}</div>
        <div className="muted">
          {target.email}
          {target.role ? ` · ${roleLabel(target.role)}` : ""}
        </div>
      </div>

      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}

      <form id="reset-password-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="reset-pw">New password</label>
          <div className="input-with-action">
            <input
              id="reset-pw"
              className="input"
              type={shown ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
            />
            <button
              type="button"
              className="input-action"
              onClick={() => setShown((v) => !v)}
              aria-label={shown ? "Hide password" : "Show password"}
              aria-pressed={shown}
              tabIndex={-1}
            >
              <Icon name={shown ? "eye-off" : "eye"} size={18} />
            </button>
          </div>
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <button type="button" className="btn btn-sm" onClick={generate}>
              Suggest one
            </button>
            {password && (
              <button type="button" className="btn btn-sm" onClick={copy}>
                <Icon name="file" size={14} /> Copy
              </button>
            )}
          </div>
        </div>

        <div className="field">
          <label htmlFor="reset-pw2">Confirm new password</label>
          <input
            id="reset-pw2"
            className="input"
            type={shown ? "text" : "password"}
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Type it again"
          />
        </div>

        <p className="muted" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
          This signs {target.name.split(" ")[0]} out of every device straight
          away. Pass the new password to them directly and ask them to change it
          from their profile once they are back in — you will be able to see it
          here, so it should not stay in use.
        </p>
      </form>
    </Drawer>
  );
}
