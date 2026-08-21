import { useEffect, useState, type FormEvent } from 'react';
import type { ActivityType, LeadActivityDto, LeadDto } from '../../../types/src/index';
import { api, ApiError } from '../api';
import { AttachmentField } from '../components/AttachmentField';
import { Drawer } from '../components/Drawer';
import { useToast } from '../components/Toast';

export const ACTIVITY_TYPE_LABEL: Record<ActivityType, string> = {
  CALL: 'Call',
  MEETING: 'Meeting',
  EMAIL: 'Email',
  WHATSAPP: 'WhatsApp',
  NOTE: 'Note',
  OTHER: 'Other',
  SYSTEM: 'System',
};

const STATUS_OPTIONS: Record<string, Array<[string, string]>> = {
  CALL: [
    ['CONNECTED', 'Connected'],
    ['NO_ANSWER', 'No Answer'],
    ['BUSY', 'Busy'],
    ['WRONG_NUMBER', 'Wrong Number'],
  ],
  MEETING: [
    ['SCHEDULED', 'Scheduled'],
    ['COMPLETED', 'Completed'],
    ['CANCELLED', 'Cancelled'],
    ['NO_SHOW', 'No Show'],
  ],
  EMAIL: [
    ['SENT', 'Sent'],
    ['REPLIED', 'Replied'],
    ['NO_RESPONSE', 'No Response'],
  ],
  WHATSAPP: [
    ['SENT', 'Sent'],
    ['REPLIED', 'Replied'],
    ['NO_RESPONSE', 'No Response'],
  ],
};

const OUTCOME_OPTIONS: Array<[string, string]> = [
  ['INTERESTED', 'Interested'],
  ['NOT_INTERESTED', 'Not Interested'],
  ['NEEDS_FOLLOW_UP', 'Needs Follow-up'],
  ['NO_DECISION', 'No Decision'],
];

const label = (options: Array<[string, string]>, key: string | null) =>
  options.find(([k]) => k === key)?.[1] ?? key ?? '';

/** "Call — Connected · Interested · 15 min" style summary, null for plain notes. */
export function activitySummary(a: LeadActivityDto): string | null {
  if (a.type === 'NOTE' || a.type === 'SYSTEM' || a.type === 'OTHER') return null;
  const parts = [ACTIVITY_TYPE_LABEL[a.type]];
  if (a.status) parts.push(label(STATUS_OPTIONS[a.type] ?? [], a.status));
  if (a.outcome) parts.push(label(OUTCOME_OPTIONS, a.outcome));
  if (a.durationMins != null && a.durationMins > 0) parts.push(`${a.durationMins} min`);
  return parts.join(' · ');
}

/**
 * Typed activity logging per the sales flow: Call (status + outcome +
 * duration), Meeting (status + duration), Email/WhatsApp (status), Note /
 * Other (free note). Logging an activity never changes the lead's stage.
 */
export function LogActivityDrawer({
  lead,
  open,
  onClose,
  onLogged,
}: {
  lead: LeadDto | null;
  open: boolean;
  onClose: () => void;
  onLogged: (item: LeadDto) => void;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    type: 'CALL' as Exclude<ActivityType, 'SYSTEM'>,
    status: '',
    outcome: '',
    durationMins: '',
    date: '',
    time: '',
    note: '',
    attachmentName: '',
    attachmentUrl: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    setForm({
      type: 'CALL',
      status: '',
      outcome: '',
      durationMins: '',
      date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
      time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
      note: '',
      attachmentName: '',
      attachmentUrl: '',
    });
    setError(null);
  }, [open]);

  if (!lead) return null;

  const statusOptions = STATUS_OPTIONS[form.type] ?? [];
  const isNoteType = form.type === 'NOTE' || form.type === 'OTHER';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await api.post<{ item: LeadDto }>(`/leads/${lead.id}/activities`, {
        type: form.type,
        status: form.status || undefined,
        durationMins:
          form.type === 'CALL' || form.type === 'MEETING'
            ? parseInt(form.durationMins, 10) || undefined
            : undefined,
        occurredAt:
          form.date && form.time
            ? new Date(`${form.date}T${form.time}`).toISOString()
            : undefined,
        note: form.note || undefined,
        attachmentName: form.attachmentName || undefined,
        attachmentUrl: form.attachmentUrl || undefined,
      });
      toast('success', `${ACTIVITY_TYPE_LABEL[form.type]} logged for ${lead.company ?? lead.name}.`);
      onLogged(res.item);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not log the activity.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      title={`Log Activity — ${lead.company ?? lead.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="activity-form" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Log Activity'}
          </button>
        </>
      }
    >
      <form id="activity-form" onSubmit={submit}>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <div className="field">
          <label htmlFor="act-type">Activity type *</label>
          <select
            id="act-type"
            className="select"
            value={form.type}
            onChange={(e) =>
              setForm({
                ...form,
                type: e.target.value as Exclude<ActivityType, 'SYSTEM'>,
                status: '',
                outcome: '',
                durationMins: '',
              })
            }
          >
            {(['CALL', 'MEETING', 'EMAIL', 'WHATSAPP', 'NOTE', 'OTHER'] as const).map((t) => (
              <option key={t} value={t}>
                {ACTIVITY_TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </div>

        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="act-date">Date *</label>
            <input
              id="act-date"
              className="input"
              type="date"
              required
              value={form.date}
              onChange={(e) => setForm({ ...form, date: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="act-time">Time *</label>
            <input
              id="act-time"
              className="input"
              type="time"
              required
              value={form.time}
              onChange={(e) => setForm({ ...form, time: e.target.value })}
            />
          </div>
        </div>

        {statusOptions.length > 0 && (
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="act-status">
                {form.type === 'MEETING' ? 'Meeting status *' : form.type === 'CALL' ? 'Call status *' : 'Status *'}
              </label>
              <select
                id="act-status"
                className="select"
                required
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
              >
                <option value="" disabled>
                  Select…
                </option>
                {statusOptions.map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            {form.type === 'CALL' || form.type === 'MEETING' ? (
              <div className="field">
                <label htmlFor="act-duration">Duration (mins)</label>
                <input
                  id="act-duration"
                  className="input"
                  type="number"
                  min={0}
                  placeholder="Optional — e.g. 30"
                  value={form.durationMins}
                  onChange={(e) => setForm({ ...form, durationMins: e.target.value })}
                />
              </div>
            ) : (
              <div />
            )}
          </div>
        )}

        <div className="field">
          <label htmlFor="act-note">Description{isNoteType ? ' *' : ''}</label>
          <textarea
            id="act-note"
            className="textarea"
            rows={4}
            required={isNoteType}
            placeholder="What happened? Outcome, next steps…"
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
          />
          <span className="hint">Logging an activity never changes the lead's stage.</span>
        </div>
        <AttachmentField
          name={form.attachmentName}
          url={form.attachmentUrl}
          onChange={(name, url) => setForm({ ...form, attachmentName: name, attachmentUrl: url })}
          hint="Doc, PDF, mail, image — any type, max 10 MB"
        />
      </form>
    </Drawer>
  );
}
