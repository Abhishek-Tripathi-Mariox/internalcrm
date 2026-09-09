import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  crApprovedHours,
  type ChangeType,
  type CrPriority,
  type CreateChangeRequestInput,
  type ProjectDto,
  type UserDto,
} from '../../../types/src/index';
import { roleLabel } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { Drawer } from '../components/Drawer';
import { useToast } from '../components/Toast';
import { Icon } from '../icons';

const MAX_ATTACHMENT = 10 * 1024 * 1024;
const ATTACH_EXTS = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.png', '.jpg', '.jpeg'];

interface AssigneeRow {
  key: number;
  userId: string;
  hours: string;
}

/**
 * New Change Request drawer (per the CR sample UI): title, description,
 * attachment, requested-by, change type, additional hours/price, milestone,
 * priority — plus optional extra team members who join the project when the
 * request is approved.
 */
export function ChangeRequestDrawer({
  project,
  open,
  onClose,
  onUpdated,
}: {
  project: ProjectDto;
  open: boolean;
  onClose: () => void;
  onUpdated: (project: ProjectDto) => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const nextKey = useRef(1);

  const [members, setMembers] = useState<UserDto[]>([]);
  const [form, setForm] = useState({
    title: '',
    description: '',
    changeType: 'SCOPE' as ChangeType,
    priority: 'MEDIUM' as CrPriority,
    additionalHours: '',
    additionalPrice: '',
    milestoneId: '',
    attachmentName: '',
    attachmentUrl: '',
  });
  const [assignees, setAssignees] = useState<AssigneeRow[]>([]);
  // "Create new milestone…" option — sized from CR hours + unallocated pool.
  const [newMs, setNewMs] = useState({ name: '', hours: '' });
  const [newMsTeam, setNewMsTeam] = useState<
    Array<{ key: number; userId: string; hours: string }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({
      title: '',
      description: '',
      changeType: 'SCOPE',
      priority: 'MEDIUM',
      additionalHours: '',
      additionalPrice: '',
      milestoneId: '',
      attachmentName: '',
      attachmentUrl: '',
    });
    setAssignees([]);
    setNewMs({ name: '', hours: '' });
    setNewMsTeam([]);
    setError(null);
    // From the project, not the staff directory: that door answers 403 for a
    // team lead, which left the assignee picker empty for the person most
    // likely to be raising the change request.
    api
      .get<{ items: UserDto[] }>(`/projects/${project.id}/members`)
      .then((r) => setMembers(r.items))
      .catch(() => setMembers([]));
  }, [open, project]);

  const onFilePick = (file: File | undefined) => {
    if (!file) return;
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (!ATTACH_EXTS.includes(ext)) {
      setError('Attachment must be PDF, DOC, DOCX, XLS, XLSX, PNG or JPG.');
      return;
    }
    if (file.size > MAX_ATTACHMENT) {
      setError('Attachment must be smaller than 10 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setForm((f) => ({
        ...f,
        attachmentName: file.name,
        attachmentUrl: String(reader.result ?? ''),
      }));
      setError(null);
    };
    reader.onerror = () => setError('Could not read the file.');
    reader.readAsDataURL(file);
  };

  const isNewMs = form.milestoneId === '__new__';
  const isExistingMs = !!form.milestoneId && !isNewMs;
  const unallocated =
    project.totalHours +
    crApprovedHours(project) -
    project.milestones.reduce((s, m) => s + m.hours, 0);
  const crHoursInt = parseInt(form.additionalHours, 10) || 0;
  const msAvailable = Math.max(0, unallocated) + crHoursInt;
  const newMsHours = parseInt(newMs.hours, 10) || 0;
  const newMsTeamSum = newMsTeam.reduce((s, t) => s + (parseInt(t.hours, 10) || 0), 0);
  const newMsOverBudget = isNewMs && newMsHours > msAvailable;
  const newMsTeamOver = isNewMs && newMsTeamSum > newMsHours;
  // Existing milestone: members get explicit hours from CR + unallocated pool.
  const assignSum = assignees.reduce((s, a) => s + (parseInt(a.hours, 10) || 0), 0);
  const assignOver = isExistingMs && assignSum > msAvailable;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (newMsOverBudget || newMsTeamOver || assignOver) return;
    setError(null);
    setSaving(true);
    try {
      const payload: CreateChangeRequestInput = {
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        changeType: form.changeType,
        priority: form.priority,
        additionalHours: parseInt(form.additionalHours, 10) || 0,
        additionalPrice: form.additionalPrice
          ? parseInt(form.additionalPrice, 10)
          : undefined,
        milestoneId: isNewMs ? undefined : form.milestoneId || undefined,
        newMilestone: isNewMs
          ? {
              name: newMs.name.trim(),
              hours: newMsHours,
              team: newMsTeam
                .filter((t) => t.userId && (parseInt(t.hours, 10) || 0) > 0)
                .map((t) => ({ userId: t.userId, hours: parseInt(t.hours, 10) })),
            }
          : undefined,
        // Existing milestone: explicit per-member hours from CR + unallocated.
        team: isExistingMs
          ? assignees
              .filter((a) => a.userId && (parseInt(a.hours, 10) || 0) > 0)
              .map((a) => ({ userId: a.userId, hours: parseInt(a.hours, 10) }))
          : undefined,
        // With a milestone (new or existing), its team IS the extra resourcing.
        assigneeIds:
          isNewMs || isExistingMs ? [] : assignees.map((a) => a.userId).filter(Boolean),
        attachmentName: form.attachmentName || undefined,
        attachmentUrl: form.attachmentUrl || undefined,
      };
      const res = await api.post<{ item: ProjectDto }>(
        `/projects/${project.id}/change-requests`,
        payload,
      );
      toast('success', 'Change request created.');
      onUpdated(res.item);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the change request.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      title="New Change Request"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="submit"
            form="cr-form"
            className="btn btn-primary"
            disabled={saving || newMsOverBudget || newMsTeamOver || assignOver}
          >
            {saving ? 'Creating…' : 'Create Change Request'}
          </button>
        </>
      }
    >
      <form id="cr-form" onSubmit={submit}>
        <p className="muted" style={{ margin: '0 0 18px', fontSize: 13.5 }}>
          Add a pricing, scope or requirement change to this project.
        </p>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <div className="field">
          <label htmlFor="cr-title">Title</label>
          <input
            id="cr-title"
            className="input"
            required
            minLength={2}
            placeholder="e.g. Additional SSO Login Integration"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="cr-desc">Description</label>
          <textarea
            id="cr-desc"
            className="textarea"
            rows={4}
            placeholder="Describe the change requirements…"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </div>

        <div className="field">
          <label>Attachment</label>
          {form.attachmentName ? (
            <div className="row spread" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '9px 12px' }}>
              <span className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'nowrap' }}>
                <Icon name="inbox" size={16} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {form.attachmentName}
                </span>
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove attachment"
                onClick={() => setForm({ ...form, attachmentName: '', attachmentUrl: '' })}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          ) : (
            <button type="button" className="add-dashed" onClick={() => fileInput.current?.click()}>
              <Icon name="plus" size={16} /> Attach File
            </button>
          )}
          <span className="hint">PDF, DOC, DOCX, XLS, XLSX, PNG, JPG — max 10 MB</span>
          <input
            ref={fileInput}
            type="file"
            accept={ATTACH_EXTS.join(',')}
            style={{ display: 'none' }}
            onChange={(e) => {
              onFilePick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>

        <div className="form-grid-2">
          <div className="field">
            <label>Requested by</label>
            <input
              className="input"
              disabled
              value={user ? `${user.name} (${roleLabel(user.role)})` : ''}
            />
          </div>
          <div className="field">
            <label htmlFor="cr-type">Change type</label>
            <select
              id="cr-type"
              className="select"
              value={form.changeType}
              onChange={(e) => setForm({ ...form, changeType: e.target.value as ChangeType })}
            >
              <option value="SCOPE">Scope Change</option>
              <option value="PRICING">Pricing Change</option>
              <option value="REQUIREMENT">Requirement Change</option>
              <option value="OTHER">Other</option>
            </select>
          </div>
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="cr-hours">Additional hours</label>
            <input
              id="cr-hours"
              className="input"
              type="number"
              min={0}
              required
              placeholder="e.g. 40"
              value={form.additionalHours}
              onChange={(e) => setForm({ ...form, additionalHours: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="cr-price">Additional price (₹)</label>
            <input
              id="cr-price"
              className="input"
              type="number"
              min={0}
              placeholder="e.g. 2500"
              value={form.additionalPrice}
              onChange={(e) => setForm({ ...form, additionalPrice: e.target.value })}
            />
          </div>
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="cr-milestone">Milestone</label>
            <select
              id="cr-milestone"
              className="select"
              value={form.milestoneId}
              onChange={(e) => setForm({ ...form, milestoneId: e.target.value })}
            >
              <option value="">No specific milestone</option>
              {project.milestones.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
              <option value="__new__">+ Create new milestone…</option>
            </select>
            <span className="hint">
              {isNewMs
                ? `Up to ${msAvailable}h available (${Math.max(0, unallocated)}h unallocated + ${crHoursInt}h from this CR).`
                : form.milestoneId
                  ? 'The CR hours are added to this milestone, ready for tasks.'
                  : "Without a milestone, the hours stay in the project's Unallocated pool."}
            </span>
          </div>
          <div className="field">
            <label htmlFor="cr-priority">Priority</label>
            <select
              id="cr-priority"
              className="select"
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value as CrPriority })}
            >
              <option value="LOW">Low</option>
              <option value="MEDIUM">Medium</option>
              <option value="HIGH">High</option>
              <option value="CRITICAL">Critical</option>
            </select>
          </div>
        </div>

        {isNewMs && (
          <div className="milestone-card" style={{ marginBottom: 14 }}>
            <div className="row" style={{ gap: 10, marginBottom: 8 }}>
              <span className="alloc-chip">M{project.milestones.length + 1}</span>
              <input
                className="input"
                style={{ flex: 1 }}
                required
                placeholder="Milestone name"
                value={newMs.name}
                onChange={(e) => setNewMs({ ...newMs, name: e.target.value })}
              />
              <input
                className="input"
                type="number"
                min={1}
                max={msAvailable}
                required
                style={{ width: 110 }}
                placeholder="Hours"
                value={newMs.hours}
                onChange={(e) => setNewMs({ ...newMs, hours: e.target.value })}
              />
            </div>
            {newMsTeam.map((t) => (
              <div key={t.key} className="row" style={{ gap: 8, marginBottom: 6 }}>
                <select
                  className="select"
                  style={{ flex: 1 }}
                  value={t.userId}
                  onChange={(e) =>
                    setNewMsTeam((rows) =>
                      rows.map((r) => (r.key === t.key ? { ...r, userId: e.target.value } : r)),
                    )
                  }
                >
                  <option value="" disabled>
                    Select member…
                  </option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                      {m.title ? ` — ${m.title}` : ''}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  type="number"
                  min={1}
                  style={{ width: 90 }}
                  placeholder="Hours"
                  value={t.hours}
                  onChange={(e) =>
                    setNewMsTeam((rows) =>
                      rows.map((r) => (r.key === t.key ? { ...r, hours: e.target.value } : r)),
                    )
                  }
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Remove member"
                  onClick={() => setNewMsTeam((rows) => rows.filter((r) => r.key !== t.key))}
                >
                  <Icon name="close" size={15} />
                </button>
              </div>
            ))}
            {newMsTeamOver && (
              <div className="limit-msg" role="alert" style={{ marginBottom: 6 }}>
                <Icon name="warning" size={14} /> Hours limit exceeded — the team allocates{' '}
                {newMsTeamSum}h of {newMsHours}h.
              </div>
            )}
            {newMsOverBudget && (
              <div className="limit-msg" role="alert" style={{ marginBottom: 6 }}>
                <Icon name="warning" size={14} /> Hours limit exceeded — only {msAvailable}h
                available for this milestone.
              </div>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() =>
                setNewMsTeam((rows) => [
                  ...rows,
                  { key: nextKey.current++, userId: '', hours: '' },
                ])
              }
              disabled={members.length === 0}
            >
              <Icon name="plus" size={15} /> Add team member
            </button>
          </div>
        )}

        {!isNewMs && (
        <div className="field">
          <label>
            {isExistingMs
              ? 'Allocate team members (optional)'
              : 'Additional team members (optional)'}
          </label>
          <span className="hint" style={{ marginBottom: 6 }}>
            {isExistingMs
              ? `Up to ${msAvailable}h assignable (${Math.max(0, unallocated)}h unallocated + ${crHoursInt}h from this CR) — they join the milestone team with these hours.`
              : 'They join the project team immediately.'}
          </span>
          {assignees.map((a) => (
            <div key={a.key} className="row" style={{ marginBottom: 8 }}>
              <select
                className="select"
                style={{ flex: 1 }}
                value={a.userId}
                onChange={(e) =>
                  setAssignees((rows) =>
                    rows.map((r) => (r.key === a.key ? { ...r, userId: e.target.value } : r)),
                  )
                }
              >
                <option value="" disabled>
                  Select member…
                </option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.title ? ` — ${m.title}` : ''}
                  </option>
                ))}
              </select>
              {isExistingMs && (
                <input
                  className="input"
                  type="number"
                  min={1}
                  required
                  style={{ width: 90 }}
                  placeholder="Hours"
                  value={a.hours}
                  onChange={(e) =>
                    setAssignees((rows) =>
                      rows.map((r) => (r.key === a.key ? { ...r, hours: e.target.value } : r)),
                    )
                  }
                  aria-label="Allocated hours"
                />
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove member"
                onClick={() => setAssignees((rows) => rows.filter((r) => r.key !== a.key))}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          ))}
          {assignOver && (
            <div className="limit-msg" role="alert" style={{ marginBottom: 6 }}>
              <Icon name="warning" size={14} /> Hours limit exceeded — {assignSum}h allocated but
              only {msAvailable}h assignable ({Math.max(0, unallocated)}h unallocated +{' '}
              {crHoursInt}h from this CR).
            </div>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() =>
              setAssignees((rows) => [
                ...rows,
                { key: nextKey.current++, userId: '', hours: '' },
              ])
            }
            disabled={members.length === 0}
          >
            <Icon name="plus" size={15} /> Add team member
          </button>
        </div>
        )}
      </form>
    </Drawer>
  );
}
