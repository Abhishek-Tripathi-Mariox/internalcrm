import { useCallback, useEffect, useState } from 'react';
import type {
  BroadcastSeverity,
  PendingBroadcastDto,
} from '../../../types/src/index';
import { formatRelativeDateTime } from '../../../utils/src/index';
import { ApiError, api } from '../api';
import { announcementChime } from '../chime';
import { Icon, type IconName } from '../icons';

/** Fallback only — the SSE stream is what makes it feel immediate. */
const POLL_MS = 30_000;

/** How often the chime repeats while an announcement is still unacknowledged. */
const REPEAT_MS = 4_000;

const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';

const SEVERITY: Record<BroadcastSeverity, { icon: IconName; label: string }> = {
  INFO: { icon: 'bell', label: 'Announcement' },
  WARNING: { icon: 'warning', label: 'Important' },
  CRITICAL: { icon: 'warning', label: 'Urgent' },
};

/**
 * A company announcement that stops the portal until it is acknowledged.
 *
 * Deliberately not a toast or a bell item: those are made to be scrolled past.
 * The page behind is blurred and inert, Escape does nothing, and the only way
 * out is the acknowledge button — which is what makes the read receipt on the
 * other side worth anything.
 *
 * Several pending announcements are cleared one at a time, oldest first.
 */
export function BroadcastOverlay() {
  const [queue, setQueue] = useState<PendingBroadcastDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await api.get<{ items: PendingBroadcastDto[] }>('/broadcasts/pending');
      setQueue(res.items);
    } catch {
      // Not signed in, or the API is briefly unreachable — nothing to block on.
      setQueue([]);
    }
  }, []);

  useEffect(() => {
    void load();

    // Push: the server says "re-read" the moment something is addressed here.
    const source = new EventSource(`${API_URL}/api/broadcasts/stream`, {
      withCredentials: true,
    });
    source.addEventListener('broadcast', () => void load());

    // Poll stays as the safety net for a dropped stream, and a tab coming back
    // to life re-checks straight away rather than waiting out the interval.
    const id = setInterval(() => void load(), POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      source.close();
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const current = queue[0];

  /**
   * Keeps ringing until it is acknowledged.
   *
   * A single chime is missed by anyone who stepped away, which defeats an
   * alert that is meant to stop work. It repeats on the announcement's id, so
   * clearing one and moving to the next restarts the sound rather than letting
   * it run on from the previous one.
   */
  useEffect(() => {
    if (!current) return;
    const urgent = current.severity === 'CRITICAL';
    announcementChime(urgent);
    const id = setInterval(() => announcementChime(urgent), REPEAT_MS);
    return () => clearInterval(id);
  }, [current?.id, current?.severity]);

  // While one is up, the page behind must not be reachable by keyboard either.
  useEffect(() => {
    if (!current) return;
    const trap = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') e.preventDefault();
    };
    document.addEventListener('keydown', trap, true);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', trap, true);
      document.body.style.overflow = '';
    };
  }, [current]);

  if (!current) return null;

  const acknowledge = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/broadcasts/${current.id}/ack`);
      setQueue((q) => q.slice(1));
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Could not record that. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  const tone = SEVERITY[current.severity];

  return (
    <div className="bc-overlay" role="alertdialog" aria-modal="true" aria-labelledby="bc-title">
      <div className={`bc-card sev-${current.severity.toLowerCase()}`}>
        <div className="bc-head">
          <span className="bc-icon">
            <Icon name={tone.icon} size={20} />
          </span>
          <span className="bc-kicker">{tone.label}</span>
          {queue.length > 1 && (
            <span className="bc-count">1 of {queue.length}</span>
          )}
        </div>

        <h2 id="bc-title">{current.title}</h2>
        <p className="bc-body">{current.body}</p>

        <div className="bc-from">
          {current.from.name}
          {current.from.title ? ` · ${current.from.title}` : ''} ·{' '}
          {formatRelativeDateTime(current.createdAt)}
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <button
          type="button"
          className="btn btn-primary btn-block"
          onClick={acknowledge}
          disabled={busy}
          autoFocus
        >
          {busy ? 'Saving…' : 'I have read this'}
        </button>
        <span className="bc-note">
          {/* Say plainly what the button does — it is a recorded receipt. */}
          Your name and the time are recorded against this announcement.
        </span>
      </div>
    </div>
  );
}
