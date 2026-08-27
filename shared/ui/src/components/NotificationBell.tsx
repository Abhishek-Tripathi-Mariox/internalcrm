import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type {
  NotificationDto,
  NotificationFeedDto,
  NotificationKind,
} from '../../../types/src/index';
import { formatRelativeDateTime } from '../../../utils/src/index';
import { api } from '../api';
import { usePortal } from '../auth';
import { Icon, type IconName } from '../icons';
import { PasswordResetDrawer, type ResetTarget } from './PasswordResetDrawer';
import { useToast } from './Toast';

const POLL_MS = 60_000;

const KIND_ICON: Record<NotificationKind, IconName> = {
  TASK_ASSIGNED: 'tasks',
  TASK_MOVED: 'board',
  CR_RAISED: 'edit',
  PROJECT_ASSIGNED: 'briefcase',
  TEAM_CHANGED: 'users',
  WORKDAY_AUTO_ENDED: 'clock',
  FOLLOW_UP_DUE: 'clock',
  DEADLINE_NEAR: 'warning',
  PASSWORD_REQUEST: 'lock',
};

/**
 * The topbar bell: one feed of everything waiting on this person.
 *
 * It mixes two things on purpose — stored events (work assigned, scope
 * changed) which can be marked read, and live alerts (a follow-up due, a
 * deadline close, somebody locked out) which clear themselves when the
 * condition does. The distinction is visible: only events get a read state.
 */
export function NotificationBell() {
  const { toast } = useToast();
  const { basePath } = usePortal();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [feed, setFeed] = useState<NotificationFeedDto | null>(null);
  const [target, setTarget] = useState<ResetTarget | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      setFeed(await api.get<NotificationFeedDto>('/notifications'));
    } catch {
      // A failed poll is not worth interrupting anyone over; the next retries.
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!panelRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const markRead = async (id?: string) => {
    try {
      await api.post('/notifications/read', id ? { id } : {});
      await load();
    } catch {
      toast('error', 'Could not update notifications.');
    }
  };

  const dismissRequest = async (item: NotificationDto) => {
    try {
      await api.post(`/password-requests/${item.id.replace('pw-', '')}/dismiss`);
      await load();
      toast('success', `Dismissed ${item.subject?.name}'s request.`);
    } catch {
      toast('error', 'Could not dismiss that request.');
    }
  };

  const openItem = (item: NotificationDto) => {
    if (item.source === 'EVENT' && !item.readAt) void markRead(item.id);
    if (item.link) {
      setOpen(false);
      navigate(`${basePath}${item.link}`);
    }
  };

  const items = feed?.items ?? [];
  const count = feed?.unread ?? 0;
  const unreadEvents = items.filter((i) => i.source === 'EVENT' && !i.readAt).length;

  return (
    <div className="notif-wrap" ref={panelRef}>
      <button
        type="button"
        className="icon-btn"
        aria-label={count > 0 ? `Notifications (${count})` : 'Notifications'}
        aria-expanded={open}
        title="Notifications"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void load();
        }}
      >
        <Icon name="bell" />
        {count > 0 && <span className="notif-badge">{count > 9 ? '9+' : count}</span>}
      </button>

      {open && (
        <div className="notif-panel" role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <span>Notifications</span>
            {unreadEvents > 0 && (
              <button
                type="button"
                className="link-btn"
                style={{ marginLeft: 'auto', fontSize: 11 }}
                onClick={() => void markRead()}
              >
                Mark all read
              </button>
            )}
          </div>

          {items.length === 0 && (
            <div className="notif-empty">
              {feed ? "You're all caught up." : 'Checking…'}
            </div>
          )}

          {items.map((item) => (
            <div
              key={item.id}
              className={`notif-item${item.source === 'EVENT' && !item.readAt ? ' unread' : ''}${
                item.link ? ' clickable' : ''
              }`}
              onClick={item.link ? () => openItem(item) : undefined}
              role={item.link ? 'button' : undefined}
              tabIndex={item.link ? 0 : undefined}
              onKeyDown={
                item.link
                  ? (e) => {
                      if (e.key === 'Enter') openItem(item);
                    }
                  : undefined
              }
            >
              <span className={`notif-icon k-${item.kind.toLowerCase()}`}>
                <Icon name={KIND_ICON[item.kind]} size={14} />
              </span>
              <div className="notif-body">
                <div className="notif-title">{item.title}</div>
                {item.body && <div className="notif-note">{item.body}</div>}
                <div className="notif-meta">
                  {item.actorName ? `${item.actorName} · ` : ''}
                  {formatRelativeDateTime(item.createdAt)}
                </div>

                {/* The one kind that is acted on from here rather than followed. */}
                {item.kind === 'PASSWORD_REQUEST' && item.subject && (
                  <div className="notif-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={(e) => {
                        e.stopPropagation();
                        setTarget({
                          id: item.subject!.id,
                          name: item.subject!.name,
                          email: item.subject!.email,
                        });
                        setOpen(false);
                      }}
                    >
                      <Icon name="lock" size={13} /> Set password
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        void dismissRequest(item);
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <PasswordResetDrawer target={target} onClose={() => setTarget(null)} onDone={load} />
    </div>
  );
}
