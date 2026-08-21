import { useCallback, useEffect, useRef, useState } from "react";
import type { PasswordResetRequestDto } from "../../../types/src/index";
import { formatRelativeDateTime, roleLabel } from "../../../utils/src/index";
import { api } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";
import { Avatar } from "./Avatar";
import { PasswordResetDrawer, type ResetTarget } from "./PasswordResetDrawer";
import { useToast } from "./Toast";

const POLL_MS = 60_000;

/**
 * The topbar bell. Today it carries one kind of notification: people down the
 * chain who are locked out and need a password set. Employees have nobody
 * below them, so nothing is ever fetched for them.
 */
export function NotificationBell() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PasswordResetRequestDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState<ResetTarget | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const canApprove =
    !!user &&
    (user.role === "SUPER_ADMIN" ||
      user.role === "MANAGER" ||
      user.role === "TEAM_LEAD");

  const load = useCallback(async () => {
    if (!canApprove) return;
    setLoading(true);
    try {
      const res = await api.get<{ items: PasswordResetRequestDto[] }>(
        "/password-requests",
      );
      setItems(res.items);
    } catch {
      // A failed poll is not worth interrupting anyone over; the next one retries.
    } finally {
      setLoading(false);
    }
  }, [canApprove]);

  useEffect(() => {
    if (!canApprove) return;
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(id);
  }, [canApprove, load]);

  // Click-outside and Escape close the panel.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!panelRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const dismiss = async (req: PasswordResetRequestDto) => {
    try {
      await api.post(`/password-requests/${req.id}/dismiss`);
      setItems((list) => list.filter((i) => i.id !== req.id));
      toast("success", `Dismissed ${req.user.name}'s request.`);
    } catch {
      toast("error", "Could not dismiss that request.");
    }
  };

  const count = items.length;

  return (
    <div className="notif-wrap" ref={panelRef}>
      <button
        type="button"
        className={`icon-btn${count > 0 ? " has-dot" : ""}`}
        aria-label={count > 0 ? `Notifications (${count})` : "Notifications"}
        aria-expanded={open}
        title="Notifications"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void load();
        }}
      >
        <Icon name="bell" />
        {count > 0 && (
          <span className="notif-badge">{count > 9 ? "9+" : count}</span>
        )}
      </button>

      {open && (
        <div className="notif-panel" role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <span>Notifications</span>
            {count > 0 && <span className="count">{count}</span>}
          </div>

          {!canApprove && (
            <div className="notif-empty">
              Nothing needs you right now. Password help requests appear here
              for team leads and managers.
            </div>
          )}
          {canApprove && count === 0 && (
            <div className="notif-empty">
              {loading ? "Checking…" : "You're all caught up."}
            </div>
          )}

          {items.map((req) => (
            <div key={req.id} className="notif-item">
              <Avatar name={req.user.name} src={req.user.avatarUrl} size={34} />
              <div className="notif-body">
                <div className="notif-title">
                  <strong>{req.user.name}</strong> cannot sign in
                </div>
                <div className="notif-meta">
                  {roleLabel(req.user.role)}
                  {req.user.department
                    ? ` · ${req.user.department.name}`
                    : ""}{" "}
                  · {formatRelativeDateTime(req.updatedAt)}
                </div>
                {req.note && <div className="notif-note">“{req.note}”</div>}
                <div className="notif-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      setTarget({
                        id: req.user.id,
                        name: req.user.name,
                        email: req.user.email,
                        role: req.user.role,
                        requestId: req.id,
                      });
                      setOpen(false);
                    }}
                  >
                    <Icon name="lock" size={13} /> Set password
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void dismiss(req)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <PasswordResetDrawer
        target={target}
        onClose={() => setTarget(null)}
        onDone={load}
      />
    </div>
  );
}
