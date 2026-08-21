import { useEffect, useRef } from 'react';
import type { LeadDto } from '../../../types/src/index';
import { isSalesDepartment } from '../../../utils/src/index';
import { api } from '../api';
import { useAuth } from '../auth';
import { useToast } from './Toast';

const TYPE_PHRASE: Record<string, string> = {
  CALL: 'Follow-up call',
  MEETING: 'Follow-up meeting',
  EMAIL: 'Follow-up email',
  WHATSAPP: 'WhatsApp follow-up',
  SMS: 'SMS follow-up',
  OTHER: 'Follow-up',
};

const POLL_MS = 60_000;
const STORE_KEY = 'mariox-fu-reminded';

/** Reminders already shown, so a reload/second tab never repeats one. */
function loadFired(): Record<string, number> {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const data = JSON.parse(raw) as Record<string, number>;
    const cutoff = Date.now() - 24 * 3600 * 1000;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(data)) {
      if (typeof v === 'number' && v > cutoff) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveFired(map: Record<string, number>) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(map));
  } catch {
    /* storage full/blocked — reminders just repeat, nothing breaks */
  }
}

/**
 * Desktop reminders for the signed-in user's upcoming follow-ups: once at
 * T-10 minutes and again at T-5 (system notification + in-app toast). Runs
 * only for users who can see the Sales module; renders nothing.
 */
export function FollowUpReminders() {
  const { user } = useAuth();
  const { toast } = useToast();
  const salesUser = !!user && (user.role === 'SUPER_ADMIN' || isSalesDepartment(user));
  const userId = user?.id;
  const toastRef = useRef(toast);
  toastRef.current = toast;

  useEffect(() => {
    if (!salesUser || !userId) return;
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => undefined);
    }
    let cancelled = false;

    const check = async () => {
      let items: LeadDto[];
      try {
        items = (await api.get<{ items: LeadDto[] }>('/leads')).items;
      } catch {
        return; // transient — next poll retries
      }
      if (cancelled) return;

      const now = Date.now();
      const fired = loadFired();
      let changed = false;

      for (const lead of items) {
        for (const f of lead.followUps) {
          if (f.status !== 'PENDING') continue;
          const owner = f.assignee ?? lead.assignee;
          if (owner?.id !== userId) continue;

          const minsLeft = (new Date(f.scheduledAt).getTime() - now) / 60000;
          if (minsLeft <= 0) continue;
          const threshold = minsLeft <= 5 ? 5 : minsLeft <= 10 ? 10 : null;
          if (!threshold) continue;

          const key = `${f.id}:${threshold}`;
          if (fired[key]) continue;
          fired[key] = now;
          changed = true;

          const phrase = TYPE_PHRASE[f.type] ?? 'Follow-up';
          const mins = Math.ceil(minsLeft);
          const time = new Date(f.scheduledAt).toLocaleTimeString(undefined, {
            hour: '2-digit',
            minute: '2-digit',
          });
          const who = lead.company ?? lead.name;
          const title = `${phrase} in ${mins} min`;

          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              const n = new Notification(title, {
                body: `${who} at ${time}${f.note ? ` — ${f.note}` : ''}`,
                tag: key,
              });
              n.onclick = () => window.focus();
            } catch {
              /* Notification constructor unsupported (e.g. some mobile browsers) */
            }
          }
          toastRef.current('info', `${title} — ${who} (${time})`);
        }
      }
      if (changed) saveFired(fired);
    };

    check();
    const id = window.setInterval(check, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [salesUser, userId]);

  return null;
}
