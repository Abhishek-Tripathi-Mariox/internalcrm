import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  FollowUpType,
  LeadDto,
  LeadOptionsDto,
  UserDto,
} from '../../../types/src/index';
import { formatINR, formatRelativeDateTime } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { loadAssignableMembers } from '../components/assignableMembers';
import { CopyButton } from '../components/CopyButton';
import { Drawer } from '../components/Drawer';
import { LeadStageChip, leadStageChip } from '../components/chips';
import { useToast } from '../components/Toast';
import { Icon, type IconName } from '../icons';
import { ACTIVITY_TYPE_LABEL, LogActivityDrawer } from './LogActivityDrawer';

const FU_TYPE_LABEL: Record<FollowUpType, string> = {
  CALL: 'Call',
  SMS: 'SMS',
  EMAIL: 'Email',
  WHATSAPP: 'WhatsApp',
  MEETING: 'Meeting',
  OTHER: 'Other',
};

const TL_ICON: Record<string, IconName> = {
  CALL: 'phone',
  EMAIL: 'mail',
  WHATSAPP: 'chat',
  SMS: 'chat',
  MEETING: 'calendar',
  NOTE: 'edit',
  OTHER: 'edit',
  SYSTEM: 'settings',
  FOLLOWUP: 'clock',
};

/** What a timeline row is, for filtering. Email and WhatsApp read as one
 *  thing to a salesperson, so they share a bucket. */
type TimelineKind = 'CALL' | 'MEETING' | 'MESSAGE' | 'NOTE' | 'FOLLOWUP' | 'UPDATE';

const KIND_LABEL: Record<TimelineKind, string> = {
  CALL: 'Calls',
  FOLLOWUP: 'Follow-ups',
  NOTE: 'Notes',
  MEETING: 'Meetings',
  MESSAGE: 'Messages',
  UPDATE: 'Updates',
};

/** Chip order — the ones a salesperson reaches for first. */
const KIND_ORDER: TimelineKind[] = [
  'CALL',
  'FOLLOWUP',
  'NOTE',
  'MEETING',
  'MESSAGE',
  'UPDATE',
];

function kindOfActivity(type: string): TimelineKind {
  switch (type) {
    case 'CALL':
      return 'CALL';
    case 'MEETING':
      return 'MEETING';
    case 'EMAIL':
    case 'WHATSAPP':
      return 'MESSAGE';
    case 'SYSTEM':
      return 'UPDATE';
    default:
      return 'NOTE';
  }
}

interface TimelineEntry {
  key: string;
  kind: TimelineKind;
  ts: string;
  icon: IconName;
  title: string;
  chip?: { cls: string; label: string };
  body?: string | null;
  meta: string;
  attachmentName?: string | null;
  attachmentUrl?: string | null;
}

const nowDate = () => {
  const n = new Date();
  const pad = (x: number) => String(x).padStart(2, '0');
  return {
    date: `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`,
    time: `${pad(n.getHours())}:${pad(n.getMinutes())}`,
  };
};

/**
 * Full lead details in a drawer: contact info, current status, call summary,
 * one merged activity timeline, and quick actions — Log Activity, Add
 * Follow-up (with assignee + date + time), Add Note and Edit Lead.
 */
export function LeadDetailDrawer({
  /**
   * Winning a deal creates the project it becomes, so the drawer hands that
   * back to the page rather than moving the stage on its own. Pages that
   * cannot host the project form leave it out, and the option is then not
   * offered at all — better than offering it and refusing.
   */
  onWin,
  lead,
  onClose,
  onUpdated,
  onEdit,
}: {
  lead: LeadDto | null;
  onClose: () => void;
  onUpdated: (item: LeadDto) => void;
  onEdit?: (lead: LeadDto) => void;
  onWin?: (lead: LeadDto) => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const isEmployee = user?.role === 'EMPLOYEE';

  const [options, setOptions] = useState<LeadOptionsDto | null>(null);
  const [members, setMembers] = useState<UserDto[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [fuOpen, setFuOpen] = useState(false);
  const [fuForm, setFuForm] = useState({
    type: 'CALL' as FollowUpType,
    assigneeId: '',
    date: '',
    time: '',
    note: '',
  });
  const [fuBusy, setFuBusy] = useState(false);
  const [fuError, setFuError] = useState<string | null>(null);
  const [stageBusy, setStageBusy] = useState(false);
  const [assignBusy, setAssignBusy] = useState(false);
  const [pendingLost, setPendingLost] = useState(false);
  const [lostReasonText, setLostReasonText] = useState('');

  useEffect(() => {
    if (!lead) return;
    setPendingLost(false);
    api
      .get<LeadOptionsDto>('/leads/options')
      .then(setOptions)
      .catch(() => setOptions(null));
    // Whoever this person may hand work to, from the door their role can
    // open — plus the lead's current owner, so the pre-selected name is
    // always actually in the list.
    void loadAssignableMembers(user, [lead.assignee]).then((people) =>
      setMembers(
        people.filter((m) => !m.department || m.department.id === lead.departmentId),
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead?.id]);

  // Managers/CEO reassign the lead right here; the backend re-validates that
  // the member belongs to the lead's department.
  const changeAssignee = async (assigneeId: string) => {
    if (!lead) return;
    setAssignBusy(true);
    try {
      const res = await api.patch<{ item: LeadDto }>(`/leads/${lead.id}`, {
        assigneeId: assigneeId || null,
      });
      onUpdated(res.item);
      toast(
        'success',
        res.item.assignee
          ? `Lead assigned to ${res.item.assignee.name}.`
          : 'Lead unassigned.',
      );
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not assign the lead.');
    } finally {
      setAssignBusy(false);
    }
  };

  // One kind at a time: "show me just the calls" is the actual question.
  const [kindFilter, setKindFilter] = useState<TimelineKind | null>(null);

  const summary = useMemo(() => {
    const calls = (lead?.activities ?? []).filter((a) => a.type === 'CALL');
    return {
      totalCalls: calls.length,
      connected: calls.filter((a) => a.status === 'CONNECTED').length,
      callTime: calls.reduce((s, a) => s + (a.durationMins ?? 0), 0),
    };
  }, [lead]);

  const timeline = useMemo<TimelineEntry[]>(() => {
    if (!lead) return [];
    const entries: TimelineEntry[] = [];
    for (const a of lead.activities) {
      const chipForType =
        a.type === 'CALL' && a.status === 'CONNECTED'
          ? { cls: 'mc-good', label: 'Connected' }
          : a.type === 'CALL' && a.status
            ? { cls: 'mc-neutral', label: a.status.replace(/_/g, ' ') }
            : (a.type === 'EMAIL' || a.type === 'WHATSAPP') && a.status
              ? { cls: 'mc-accent', label: a.status.replace(/_/g, ' ') }
              : a.type === 'MEETING' && a.status
                ? { cls: 'mc-indigo', label: a.status.replace(/_/g, ' ') }
                : undefined;
      entries.push({
        key: `a-${a.id}`,
        kind: kindOfActivity(a.type),
        ts: a.occurredAt,
        icon: TL_ICON[a.type] ?? 'edit',
        title:
          a.type === 'SYSTEM'
            ? (a.note ?? 'System')
            : a.type === 'CALL' && a.durationMins
              ? `Call · ${a.durationMins} min`
              : ACTIVITY_TYPE_LABEL[a.type],
        chip: chipForType,
        body: a.type === 'SYSTEM' ? null : a.note,
        meta: `${formatRelativeDateTime(a.occurredAt)} · ${a.userName}`,
        attachmentName: a.attachmentName,
        attachmentUrl: a.attachmentUrl,
      });
    }
    for (const f of lead.followUps) {
      const ts = f.completedAt ?? f.scheduledAt;
      const chip =
        f.status === 'COMPLETED'
          ? { cls: 'mc-good', label: 'Completed' }
          : f.status === 'CANCELLED'
            ? { cls: 'mc-neutral', label: 'Cancelled' }
            : new Date(f.scheduledAt).getTime() < Date.now()
              ? { cls: 'mc-bad-solid', label: 'Overdue' }
              : { cls: 'mc-warn', label: 'Pending' };
      entries.push({
        key: `f-${f.id}`,
        kind: 'FOLLOWUP',
        ts,
        icon: 'clock',
        title: `Follow-up · ${FU_TYPE_LABEL[f.type]}`,
        chip,
        body: f.note,
        meta: `${formatRelativeDateTime(f.scheduledAt)} · ${
          f.assignee?.name ?? f.createdByName ?? 'Unknown'
        }`,
      });
    }
    return entries.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());
  }, [lead]);

  // Counts come from the whole timeline, so a chip never lies about how much
  // is behind it while a filter is on.
  const kindCounts = useMemo(() => {
    const counts = {} as Record<TimelineKind, number>;
    for (const e of timeline) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    return counts;
  }, [timeline]);

  const shown = useMemo(
    () => (kindFilter ? timeline.filter((e) => e.kind === kindFilter) : timeline),
    [timeline, kindFilter],
  );

  if (!lead) return null;

  const lastActivityAt = lead.activities[0]?.occurredAt ?? lead.lastContactedAt;
  const followUpOverdue =
    !!lead.nextFollowUp &&
    lead.stage !== 'WON' &&
    lead.stage !== 'LOST' &&
    new Date(lead.nextFollowUp).getTime() < Date.now();

  const changeStage = async (stage: string) => {
    if (stage === lead.stage) return;
    if (stage === 'LOST') {
      setLostReasonText('');
      setPendingLost(true);
      return;
    }
    // Won means there is a project to deliver. Hand it back so the page can
    // open the project form — the server refuses a bare stage change, and
    // being shown that refusal is no use to anybody.
    if (stage === 'WON' && !lead.project && onWin) {
      onWin(lead);
      return;
    }
    setStageBusy(true);
    try {
      const res = await api.patch<{ item: LeadDto }>(`/leads/${lead.id}`, { stage });
      onUpdated(res.item);
      toast('success', `Moved to ${leadStageChip(stage).label}.`);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not change the status.');
    } finally {
      setStageBusy(false);
    }
  };

  const confirmLost = async () => {
    if (lostReasonText.trim().length < 2) return;
    setStageBusy(true);
    try {
      const res = await api.patch<{ item: LeadDto }>(`/leads/${lead.id}`, {
        stage: 'LOST',
        lostReason: lostReasonText.trim(),
      });
      onUpdated(res.item);
      toast('success', 'Lead marked as Lost.');
      setPendingLost(false);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not mark as Lost.');
    } finally {
      setStageBusy(false);
    }
  };

  const openFollowUp = () => {
    const now = nowDate();
    setFuForm({
      type: 'CALL',
      assigneeId: lead.assignee?.id ?? '',
      date: now.date,
      time: now.time,
      note: '',
    });
    setFuError(null);
    setFuOpen(true);
  };

  const submitFollowUp = async (e: FormEvent) => {
    e.preventDefault();
    setFuError(null);
    setFuBusy(true);
    try {
      const res = await api.post<{ item: LeadDto }>(`/leads/${lead.id}/follow-ups`, {
        type: fuForm.type,
        scheduledAt: new Date(`${fuForm.date}T${fuForm.time}`).toISOString(),
        note: fuForm.note || undefined,
        assigneeId: fuForm.assigneeId || undefined,
      });
      onUpdated(res.item);
      toast('success', 'Follow-up added.');
      setFuOpen(false);
    } catch (err) {
      setFuError(err instanceof ApiError ? err.message : 'Could not add the follow-up.');
    } finally {
      setFuBusy(false);
    }
  };

  const submitNote = async (e: FormEvent) => {
    e.preventDefault();
    setNoteBusy(true);
    try {
      const res = await api.post<{ item: LeadDto }>(`/leads/${lead.id}/activities`, {
        type: 'NOTE',
        note: noteText,
      });
      onUpdated(res.item);
      toast('success', 'Note added.');
      setNoteOpen(false);
      setNoteText('');
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not add the note.');
    } finally {
      setNoteBusy(false);
    }
  };

  return (
    <>
      <Drawer
        open={!!lead}
        title={lead.company ?? lead.name}
        onClose={onClose}
        wide
        footer={
          <>
            <button type="button" className="btn btn-sm" onClick={() => setLogOpen(true)}>
              <Icon name="phone" size={14} /> Log Activity
            </button>
            <button type="button" className="btn btn-sm" onClick={openFollowUp}>
              <Icon name="clock" size={14} /> Add Follow-up
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setNoteOpen(true)}>
              <Icon name="plus" size={14} /> Add Note
            </button>
            {onEdit && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() => onEdit(lead)}
              >
                <Icon name="edit" size={14} /> Edit Lead
              </button>
            )}
          </>
        }
      >
        <div className="row" style={{ gap: 10, marginBottom: 2 }}>
          <LeadStageChip stage={lead.stage} />
          <span className="cell-sub">
            {lead.name}
            {lead.code && ` · ${lead.code}`}
            {lead.dealTitle && ` · ${lead.dealTitle}`}
          </span>
        </div>

        <div className="info-grid">
          <div>
            <div className="info-label">Phone</div>
            <div className="info-value row" style={{ gap: 4, flexWrap: 'nowrap' }}>
              <span>{lead.phone ?? '—'}</span>
              {lead.phone && <CopyButton value={lead.phone} label="phone number" />}
            </div>
          </div>
          <div>
            <div className="info-label">Email</div>
            <div className="info-value row" style={{ gap: 4, flexWrap: 'nowrap' }}>
              <span>{lead.email ?? '—'}</span>
              {lead.email && <CopyButton value={lead.email} label="email" />}
            </div>
          </div>
          {lead.link && (
            <div>
              <div className="info-label">Link</div>
              <div className="info-value">
                {/* noreferrer as well as noopener: an outside site should not
                    be told which lead was open when it was clicked. */}
                <a href={lead.link} target="_blank" rel="noopener noreferrer">
                  {lead.link.replace(/^https?:\/\//, '').slice(0, 40)}
                  {lead.link.replace(/^https?:\/\//, '').length > 40 ? '…' : ''}
                </a>
              </div>
            </div>
          )}
          <div>
            <div className="info-label">Assigned to</div>
            <div className="info-value">
              {isEmployee ? (
                (lead.assignee?.name ?? 'Unassigned')
              ) : (
                <select
                  className="select"
                  style={{ width: '100%', padding: '5px 8px', fontSize: 13 }}
                  value={lead.assignee?.id ?? ''}
                  disabled={assignBusy}
                  onChange={(e) => changeAssignee(e.target.value)}
                  aria-label="Assign lead to team member"
                >
                  <option value="">Unassigned</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
          <div>
            <div className="info-label">Lead value</div>
            <div className="info-value" style={{ fontWeight: 700 }}>
              {formatINR(lead.value)}
            </div>
          </div>
        </div>

        {/* Only when there is one: an empty row tells nobody anything, and
            this drawer is already long. */}
        {lead.altContact && (
          <div className="info-grid">
            <div>
              <div className="info-label">Alternate contact</div>
              <div className="info-value row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                <span>{lead.altContact}</span>
                <CopyButton value={lead.altContact} label="alternate contact" />
              </div>
            </div>
          </div>
        )}

        <div className="field" style={{ maxWidth: 240 }}>
          <label htmlFor="ld-status">Current Status</label>
          <select
            id="ld-status"
            className="select"
            value={lead.stage}
            disabled={stageBusy}
            onChange={(e) => changeStage(e.target.value)}
          >
            {(options?.stages ?? [lead.stage])
              // Winning creates the project it becomes. Where this drawer has
              // nowhere to open that form, the option is left out rather than
              // offered and then refused.
              .filter((s) => s !== 'WON' || lead.stage === 'WON' || !!onWin)
              .map((s) => (
                <option key={s} value={s}>
                  {leadStageChip(s).label}
                </option>
              ))}
          </select>
          {pendingLost && (
            <div style={{ marginTop: 8 }}>
              <textarea
                className="textarea"
                rows={2}
                autoFocus
                placeholder="Lost reason (required)"
                value={lostReasonText}
                onChange={(e) => setLostReasonText(e.target.value)}
              />
              <div className="row" style={{ marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={stageBusy || lostReasonText.trim().length < 2}
                  onClick={confirmLost}
                >
                  Mark as Lost
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setPendingLost(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {lead.stage === 'LOST' && lead.lostReason && (
          <div className="limit-msg" style={{ marginBottom: 10 }}>
            <Icon name="warning" size={14} /> Lost reason: {lead.lostReason}
          </div>
        )}
        {lead.requirements && (
          <div className="field">
            <label>Requirements</label>
            <div className="muted" style={{ fontSize: 13.5 }}>
              {lead.requirements}
            </div>
          </div>
        )}
        {lead.attachmentUrl && (
          <a
            href={lead.attachmentUrl}
            download={lead.attachmentName ?? 'attachment'}
            style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6, marginBottom: 10 }}
          >
            <Icon name="inbox" size={14} /> {lead.attachmentName ?? 'Attachment'}
          </a>
        )}

        <div className="section-label" style={{ marginTop: 14 }}>
          Lead Summary
        </div>
        <div className="summary-boxes">
          <div className="summary-box">
            <div className="sb-value">{summary.totalCalls}</div>
            <div className="sb-label">Total Calls</div>
          </div>
          <div className="summary-box">
            <div className="sb-value">{summary.connected}</div>
            <div className="sb-label">Connected</div>
          </div>
          <div className="summary-box">
            <div className="sb-value">{summary.callTime} min</div>
            <div className="sb-label">Call Time</div>
          </div>
        </div>

        <div className="row" style={{ gap: 18, fontSize: 12.5, color: 'var(--ink-3)', marginBottom: 14 }}>
          <span>
            Last activity:{' '}
            {lastActivityAt ? formatRelativeDateTime(lastActivityAt) : 'No activity yet'}
          </span>
          <span>
            Next follow-up:{' '}
            {lead.nextFollowUp ? (
              <span style={followUpOverdue ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>
                {formatRelativeDateTime(lead.nextFollowUp)}
              </span>
            ) : (
              'Not scheduled'
            )}
          </span>
        </div>

        <div className="section-label">Activity Timeline</div>
        {timeline.length > 0 && (
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
            <button
              type="button"
              className={`status-chip chip-btn status-neutral${kindFilter === null ? ' on' : ''}`}
              aria-pressed={kindFilter === null}
              onClick={() => setKindFilter(null)}
            >
              All {timeline.length}
            </button>
            {KIND_ORDER.filter((k) => (kindCounts[k] ?? 0) > 0).map((k) => (
              <button
                key={k}
                type="button"
                className={`status-chip chip-btn status-neutral${kindFilter === k ? ' on' : ''}`}
                aria-pressed={kindFilter === k}
                title={kindFilter === k ? 'Show everything' : `Show only: ${KIND_LABEL[k]}`}
                onClick={() => setKindFilter(kindFilter === k ? null : k)}
              >
                {KIND_LABEL[k]} {kindCounts[k]}
              </button>
            ))}
          </div>
        )}
        {timeline.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            Nothing yet — log an activity or add a follow-up.
          </p>
        ) : shown.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            No {KIND_LABEL[kindFilter!].toLowerCase()} on this lead yet.
          </p>
        ) : (
          shown.map((entry) => (
            <div key={entry.key} className="list-row" style={{ alignItems: 'flex-start', gap: 12 }}>
              <div className="tl-icon">
                <Icon name={entry.icon} size={15} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row" style={{ gap: 8 }}>
                  <span style={{ fontSize: 13.5, fontWeight: 600 }}>{entry.title}</span>
                  {entry.chip && (
                    <span className={`mini-chip ${entry.chip.cls}`}>{entry.chip.label}</span>
                  )}
                </div>
                <div className="cell-sub" style={{ marginTop: 2 }}>
                  {entry.meta}
                </div>
                {entry.body && (
                  <div style={{ fontSize: 13, marginTop: 3 }}>{entry.body}</div>
                )}
                {entry.attachmentUrl && (
                  <a
                    href={entry.attachmentUrl}
                    download={entry.attachmentName ?? 'attachment'}
                    style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 3 }}
                  >
                    <Icon name="inbox" size={13} /> {entry.attachmentName ?? 'Attachment'}
                  </a>
                )}
              </div>
            </div>
          ))
        )}
      </Drawer>

      <LogActivityDrawer
        lead={logOpen ? lead : null}
        open={logOpen}
        onClose={() => setLogOpen(false)}
        onLogged={onUpdated}
      />

      {/* ---- Add follow-up ---- */}
      <Drawer
        open={fuOpen}
        title="Add Follow-up"
        onClose={() => setFuOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setFuOpen(false)} disabled={fuBusy}>
              Cancel
            </button>
            <button type="submit" form="detail-fu-form" className="btn btn-primary" disabled={fuBusy}>
              {fuBusy ? 'Saving…' : 'Add Follow-up'}
            </button>
          </>
        }
      >
        <form id="detail-fu-form" onSubmit={submitFollowUp}>
          {fuError && (
            <div className="form-error" role="alert">
              {fuError}
            </div>
          )}
          <div className="card" style={{ padding: 14, marginBottom: 16, background: 'var(--bg)' }}>
            <div className="row spread">
              <div>
                <div className="cell-main">{lead.company ?? lead.name}</div>
                <div className="cell-sub">
                  {lead.name} · Assigned to: {lead.assignee?.name ?? 'Unassigned'}
                </div>
              </div>
              <LeadStageChip stage={lead.stage} />
            </div>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="fu-type">Type *</label>
              <select
                id="fu-type"
                className="select"
                value={fuForm.type}
                onChange={(e) => setFuForm({ ...fuForm, type: e.target.value as FollowUpType })}
              >
                {Object.entries(FU_TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="fu-assignee">Assigned To *</label>
              {isEmployee ? (
                <input className="input" value={user?.name ?? ''} disabled />
              ) : (
                <select
                  id="fu-assignee"
                  className="select"
                  required
                  value={fuForm.assigneeId}
                  onChange={(e) => setFuForm({ ...fuForm, assigneeId: e.target.value })}
                >
                  <option value="" disabled>
                    Select…
                  </option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="fu-date">Date *</label>
              <input
                id="fu-date"
                className="input"
                type="date"
                required
                value={fuForm.date}
                onChange={(e) => setFuForm({ ...fuForm, date: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="fu-time">Time *</label>
              <input
                id="fu-time"
                className="input"
                type="time"
                required
                value={fuForm.time}
                onChange={(e) => setFuForm({ ...fuForm, time: e.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="fu-note">Description</label>
            <textarea
              id="fu-note"
              className="textarea"
              rows={4}
              placeholder="What is this follow-up about?"
              value={fuForm.note}
              onChange={(e) => setFuForm({ ...fuForm, note: e.target.value })}
            />
          </div>
        </form>
      </Drawer>

      {/* ---- Add note ---- */}
      <Drawer
        open={noteOpen}
        title="Add Note"
        onClose={() => setNoteOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setNoteOpen(false)} disabled={noteBusy}>
              Cancel
            </button>
            <button
              type="submit"
              form="detail-note-form"
              className="btn btn-primary"
              disabled={noteBusy || noteText.trim().length < 2}
            >
              {noteBusy ? 'Saving…' : 'Save Note'}
            </button>
          </>
        }
      >
        <form id="detail-note-form" onSubmit={submitNote}>
          <p className="muted" style={{ margin: '0 0 14px', fontSize: 13.5 }}>
            Attach a note to this lead's timeline.
          </p>
          <div className="field">
            <label htmlFor="dn-note">Note *</label>
            <textarea
              id="dn-note"
              className="textarea"
              rows={5}
              required
              autoFocus
              placeholder="Write your note…"
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
            />
            <span className="hint">
              Created by {user?.name ?? ''} · {formatRelativeDateTime(new Date().toISOString())}
            </span>
          </div>
        </form>
      </Drawer>

    </>
  );
}
