import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  ConvertibleLeadDto,
  CreateProjectInput,
  LeadDto,
  ProjectDto,
  UserDto,
} from '../../../types/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { Drawer } from '../components/Drawer';
import { SearchSelect } from '../components/SearchSelect';
import { useToast } from '../components/Toast';
import { Icon } from '../icons';
import { groupByLeadTeam, memberOptionLabel } from '../components/memberOption';

interface TeamRow {
  key: number;
  userId: string;
  hours: string;
}

interface MilestoneRow {
  key: number;
  name: string;
  hours: string;
  team: TeamRow[];
}

/** Files that will be attached the moment the project exists. */
interface DocRow {
  key: number;
  name: string;
  /** What the file is — "Signed SOW". A filename usually does not say. */
  label: string;
  url: string;
  size: number;
}

/** Ten megabytes, the same ceiling the documents tab enforces. */
const MAX_DOC_BYTES = 10 * 1024 * 1024;

/** At most five: the whole form travels in one request body. */
const MAX_DOCS = 5;

const fmtBytes = (n: number) =>
  n >= 1024 * 1024
    ? `${(n / (1024 * 1024)).toFixed(1)} MB`
    : n >= 1024
      ? `${Math.round(n / 1024)} KB`
      : `${n} B`;

const int = (v: string) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * "New Project" drawer (Projecthome reference): project details, timeline &
 * scope, then milestone blocks with per-milestone team allocation. Over-
 * allocation (milestones > estimate, or team > milestone) blocks creation —
 * the backend re-validates all of it.
 */
export function NewProjectDrawer({
  open,
  onClose,
  onCreated,
  /**
   * Converting a won deal. The client's name and contact then come from the
   * lead rather than being retyped — retyped names are how two records of one
   * client start — and saving marks the lead won.
   */
  lead,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (project: ProjectDto) => void;
  lead?: LeadDto | null;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const nextKey = useRef(1);

  // Where the project will be delivered, and who is on that team. Both come
  // from the server in one answer: whoever fills this form has to be able to
  // staff it, and a sales manager cannot list another department's people.
  const [delivery, setDelivery] = useState<{ id: string; name: string } | null>(null);
  // Leads still available to convert. A project usually comes from one; the
  // internal ones (an HR portal, a rebrand) do not, hence the explicit
  // "no lead" choice rather than a blank that could mean either.
  const [convertible, setConvertible] = useState<ConvertibleLeadDto[]>([]);
  const [pickedLeadId, setPickedLeadId] = useState('');
  const [members, setMembers] = useState<UserDto[]>([]);
  const [form, setForm] = useState({
    name: '',
    clientName: '',
    techStack: '',
    message: '',
    managerId: '',
    teamLeadId: '',
    totalHours: '',
    value: '',
    startDate: '',
    deadline: '',
  });
  const [milestones, setMilestones] = useState<MilestoneRow[]>([]);
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [docError, setDocError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({
      name: '',
      clientName: '',
      techStack: '',
      message: '',
      managerId: '',
      teamLeadId: '',
      totalHours: '',
      value: '',
      startDate: '',
      deadline: '',
    });
    // Every project starts with one milestone block ready to fill in.
    setMilestones([{ key: nextKey.current++, name: '', hours: '', team: [] }]);
    setDocs([]);
    setDocError(null);
    if (fileRef.current) fileRef.current.value = '';
    if (lead) {
      // A starting point, not a decision: every field stays editable.
      setForm((f) => ({
        ...f,
        name: lead.dealTitle ?? `${lead.company ?? lead.name} project`,
        clientName: lead.company ?? lead.name,
        value: lead.value ? String(lead.value) : '',
      }));
    }
    setError(null);
    setPickedLeadId(lead?.id ?? '');
    api
      .get<{ item: { id: string; name: string; members: UserDto[] } }>(
        '/projects/delivery-context',
      )
      .then((r) => {
        setDelivery({ id: r.item.id, name: r.item.name });
        setMembers(r.item.members);
      })
      .catch(() => {
        setDelivery(null);
        setMembers([]);
      });
    if (lead) {
      // Opened from the pipeline: the lead is already decided.
      setConvertible([]);
    } else {
      api
        .get<{ items: ConvertibleLeadDto[] }>('/leads/convertible')
        .then((r) => setConvertible(r.items))
        .catch(() => setConvertible([]));
    }
  }, [open, lead?.id]);

  const picked = convertible.find((l) => l.id === pickedLeadId) ?? null;

  // Picking a lead fills the obvious fields — a starting point, not a
  // decision: every one of them stays editable.
  useEffect(() => {
    if (!picked) return;
    setForm((f) => ({
      ...f,
      name: f.name || picked.dealTitle || `${picked.company ?? picked.name} project`,
      value: f.value || (picked.value ? String(picked.value) : ''),
    }));
  }, [picked]);

  const managers = useMemo(() => members.filter((m) => m.role === 'MANAGER'), [members]);

  /**
   * Whether the person filling this in is the project manager by definition.
   *
   * A manager of the delivery department runs what they file, and the server
   * sets that itself. Anybody else — the CEO, a sales manager converting a
   * deal, a team lead — is not, so they pick one of the delivery managers
   * instead of being shown their own name for a job that is not theirs.
   */
  const isDeliveryManager =
    user?.role === 'MANAGER' && !!delivery && user.department?.id === delivery.id;
  const teamLeads = useMemo(() => members.filter((m) => m.role === 'TEAM_LEAD'), [members]);

  /**
   * Everyone on the delivery team can hold hours — a project often needs
   * someone from outside the lead's own team. Picking a lead only sorts their
   * people to the top, it never takes anyone away.
   */
  const memberGroups = useMemo(
    () => groupByLeadTeam(members, form.teamLeadId),
    [members, form.teamLeadId],
  );

  const totalHours = int(form.totalHours);
  const allocated = milestones.reduce((s, m) => s + int(m.hours), 0);
  const overAllocated = totalHours > 0 && allocated > totalHours;
  const fullyAllocated = totalHours > 0 && allocated === totalHours;

  const milestoneTeamTotals = milestones.map((m) =>
    m.team.reduce((s, t) => s + int(t.hours), 0),
  );
  const anyMilestoneOver = milestones.some((m, i) => milestoneTeamTotals[i] > int(m.hours));

  const addMilestone = () => {
    setMilestones((ms) => [
      ...ms,
      { key: nextKey.current++, name: '', hours: '', team: [] },
    ]);
  };

  const updateMilestone = (key: number, patch: Partial<MilestoneRow>) => {
    setMilestones((ms) => ms.map((m) => (m.key === key ? { ...m, ...patch } : m)));
  };

  const addTeamRow = (mKey: number) => {
    setMilestones((ms) =>
      ms.map((m) =>
        m.key === mKey
          ? { ...m, team: [...m.team, { key: nextKey.current++, userId: '', hours: '' }] }
          : m,
      ),
    );
  };

  const updateTeamRow = (mKey: number, tKey: number, patch: Partial<TeamRow>) => {
    setMilestones((ms) =>
      ms.map((m) =>
        m.key === mKey
          ? { ...m, team: m.team.map((t) => (t.key === tKey ? { ...t, ...patch } : t)) }
          : m,
      ),
    );
  };

  const addDoc = async (file: File | undefined) => {
    if (!file) return;
    setDocError(null);
    if (docs.length >= MAX_DOCS) {
      setDocError(`Up to ${MAX_DOCS} files here — the rest can be added once the project exists.`);
      return;
    }
    if (file.size > MAX_DOC_BYTES) {
      setDocError(`"${file.name}" is over 10 MB.`);
      return;
    }
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error('unreadable'));
        reader.readAsDataURL(file);
      });
      setDocs((rows) => [
        ...rows,
        { key: nextKey.current++, name: file.name, label: '', url, size: file.size },
      ]);
    } catch {
      setDocError(`Could not read "${file.name}".`);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  // Every attached file needs its heading before the project can be saved —
  // the same rule the documents tab applies one upload at a time.
  const docsLabelled = docs.every((d) => d.label.trim().length >= 2);

  /**
   * What is still stopping the save.
   *
   * A greyed-out button with no reason is the worst version of a form: people
   * hunt for the missing field, and "Total hours" lives three sections down
   * under Timeline & Scope where nobody looks for it. The list is spelled out
   * next to the button instead.
   */
  const missing: string[] = [];
  if (form.name.trim().length < 2) missing.push('a project name');
  if (totalHours <= 0) missing.push('the total hours estimate');
  if (!delivery) missing.push('the delivery team (still loading)');
  if (overAllocated) missing.push('milestone hours within the estimate');
  if (anyMilestoneOver) missing.push('team hours within each milestone');
  if (!docsLabelled) missing.push('a heading on every attached file');

  const canSubmit = !saving && missing.length === 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setSaving(true);
    try {
      const payload: CreateProjectInput = {
        name: form.name.trim(),
        clientName: form.clientName.trim() || undefined,
        techStack: form.techStack.trim() || undefined,
        description: form.message.trim() || undefined,
        leadId: lead?.id ?? (pickedLeadId || undefined),
        // Left out when the server decides it — a delivery manager files
        // their own project and is its manager.
        managerId: isDeliveryManager ? undefined : form.managerId || undefined,
        teamLeadId: form.teamLeadId || undefined,
        totalHours,
        value: form.value ? int(form.value) : undefined,
        startDate: form.startDate ? new Date(form.startDate).toISOString() : undefined,
        deadline: form.deadline ? new Date(form.deadline).toISOString() : undefined,
        // Milestone names carry an automatic M1-, M2-, … prefix by position.
        milestones: milestones
          .filter((m) => m.name.trim() && int(m.hours) > 0)
          .map((m, i) => ({
            name: `M${i + 1}-${m.name.trim()}`,
            hours: int(m.hours),
            team: m.team
              .filter((t) => t.userId && int(t.hours) > 0)
              .map((t) => ({ userId: t.userId, hours: int(t.hours) })),
          })),
        documents: docs.length
          ? docs.map((d) => ({
              name: d.name,
              label: d.label.trim(),
              url: d.url,
              size: d.size,
            }))
          : undefined,
      };
      const res = await api.post<{ item: ProjectDto }>('/projects', payload);
      toast('success', `Project ${res.item.code ?? res.item.name} created.`);
      onCreated(res.item);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the project.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      title={lead ? `Win ${lead.company ?? lead.name}` : 'New Project'}
      onClose={onClose}
      wide
      footer={
        <>
          <div style={{ marginRight: 'auto', alignSelf: 'center', minWidth: 0 }}>
            {missing.length > 0 ? (
              <span className="hint" style={{ color: 'var(--bad)' }}>
                Still needed: {missing.join(', ')}.
              </span>
            ) : (
              <>
                <div className="muted" style={{ fontSize: 12 }}>
                  Total allocation
                </div>
                <strong>{allocated.toLocaleString()}h</strong>
              </>
            )}
          </div>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="new-project-form" className="btn btn-primary" disabled={!canSubmit}>
            {saving
              ? 'Creating…'
              : lead
                ? 'Create project & mark won'
                : 'Create Project'}
          </button>
        </>
      }
    >
      <form id="new-project-form" onSubmit={submit}>
        {lead && (
          <div className="form-note" role="note">
            <Icon name="check" size={16} />
            <span>
              Saving this creates the project and marks {lead.code ?? 'the lead'} as
              won. A deal is not won until there is something to deliver.
            </span>
          </div>
        )}
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <h3 className="drawer-section-title">
          <Icon name="briefcase" size={17} /> Project Details
        </h3>
        <div className="field">
          <label htmlFor="np-name">Project name</label>
          <input
            id="np-name"
            className="input"
            required
            minLength={2}
            placeholder="e.g. Website Redesign Q4"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="np-client">Client</label>
            {lead ? (
              // Opened from the pipeline: the lead is already decided, and the
              // client comes from it. Retyping a client is how one client ends
              // up as two records.
              <>
                <input
                  id="np-client"
                  className="input"
                  value={lead.company ?? lead.name}
                  readOnly
                  disabled
                />
                <span className="hint">
                  From {lead.code ?? 'the lead'} — contact {lead.name}
                  {lead.phone ? ` · ${lead.phone}` : ''}
                </span>
              </>
            ) : (
              <>
                <SearchSelect
                  id="np-client"
                  value={pickedLeadId}
                  onChange={setPickedLeadId}
                  placeholder="Pick the lead this came from…"
                  searchPlaceholder="Search leads by company, contact or code…"
                  emptyText="No open lead matches that."
                  options={[
                    { value: '', label: 'No lead — internal project' },
                    ...convertible.map((l) => ({
                      value: l.id,
                      label: l.company ?? l.name,
                      hint: [l.code, l.name, l.ownerName].filter(Boolean).join(' · '),
                      keywords: [l.phone ?? '', l.email ?? '', l.dealTitle ?? ''].join(' '),
                    })),
                  ]}
                />
                {picked ? (
                  <span className="hint">
                    Saving marks {picked.code ?? 'this lead'} won. Contact{' '}
                    {picked.name}
                    {picked.phone ? ` · ${picked.phone}` : ''}
                  </span>
                ) : (
                  <input
                    className="input"
                    style={{ marginTop: 8 }}
                    placeholder="Client name (optional)"
                    value={form.clientName}
                    onChange={(e) => setForm({ ...form, clientName: e.target.value })}
                  />
                )}
              </>
            )}
          </div>
          {/* Not a question: a project is delivery work, and the server says
              which team delivers. Shown so nobody has to guess whose names
              the pickers below are offering. */}
          <div className="field">
            <label htmlFor="np-delivery">Delivered by</label>
            <input
              id="np-delivery"
              className="input"
              value={delivery?.name ?? '…'}
              disabled
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="np-stack">Tech stack (optional, comma separated)</label>
          <input
            id="np-stack"
            className="input"
            placeholder="e.g. React, Node.js, PostgreSQL"
            value={form.techStack}
            onChange={(e) => setForm({ ...form, techStack: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="np-message">Message for the delivery team</label>
          <textarea
            id="np-message"
            className="input"
            rows={3}
            maxLength={500}
            placeholder="What sales promised, what the client cares about, anything the team should know before they start."
            value={form.message}
            onChange={(e) => setForm({ ...form, message: e.target.value })}
          />
          <span className="hint">
            {/* Says where it goes, because it goes two places: the project
                keeps it, and the team lead is stopped by it. */}
            Saved on the project, and sent to the team lead with the assignment
            alert they have to acknowledge.
          </span>
        </div>
        <div className="field">
          <label htmlFor="np-pm">Project manager</label>
          {isDeliveryManager ? (
            <input className="input" value={user?.name ?? ''} disabled />
          ) : (
            <>
              <select
                id="np-pm"
                className="select"
                value={form.managerId}
                onChange={(e) => setForm({ ...form, managerId: e.target.value })}
              >
                <option value="">No manager assigned yet</option>
                {managers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.title ? ` — ${m.title}` : ''}
                  </option>
                ))}
              </select>
              <span className="hint">
                {managers.length === 0
                  ? `No manager in ${delivery?.name ?? 'the delivery team'} yet — it can be set later.`
                  : `${delivery?.name ?? 'The delivery team'} runs the project, so its manager comes from there.`}
              </span>
            </>
          )}
        </div>

        <div className="field">
          <label htmlFor="np-tl">Team lead</label>
          <select
            id="np-tl"
            className="select"
            value={form.teamLeadId}
            onChange={(e) => setForm({ ...form, teamLeadId: e.target.value })}
          >
            <option value="">No team lead — anyone in the department</option>
            {teamLeads.map((tl) => (
              <option key={tl.id} value={tl.id}>
                {tl.name}
                {tl.title ? ` — ${tl.title}` : ''}
              </option>
            ))}
          </select>
          <span className="hint">
            {teamLeads.length === 0
              ? `No team lead in ${delivery?.name ?? 'the delivery team'} yet.`
              : form.teamLeadId
                ? 'Their team is listed first below — anyone else can still be allocated hours.'
                : 'Pick one to sort their people to the top of the milestone team lists.'}
          </span>
        </div>

        <div className="divider" />

        <h3 className="drawer-section-title">
          <Icon name="calendar" size={17} /> Timeline &amp; Scope
        </h3>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="np-hours">Total hours estimated</label>
            <input
              id="np-hours"
              className="input"
              type="number"
              min={1}
              required
              placeholder="e.g. 240"
              value={form.totalHours}
              onChange={(e) => setForm({ ...form, totalHours: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="np-value">Project value (₹)</label>
            <input
              id="np-value"
              className="input"
              type="number"
              min={0}
              placeholder="Optional"
              value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })}
            />
          </div>
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="np-start">Start date</label>
            <input
              id="np-start"
              className="input"
              type="date"
              value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="np-deadline">Target deadline</label>
            <input
              id="np-deadline"
              className="input"
              type="date"
              value={form.deadline}
              onChange={(e) => setForm({ ...form, deadline: e.target.value })}
            />
          </div>
        </div>

        <div className="divider" />

        <div className="row spread" style={{ marginBottom: 14 }}>
          <h3 className="drawer-section-title" style={{ margin: 0 }}>
            <Icon name="flag" size={17} /> Milestones
          </h3>
          <span
            className={`alloc-chip${fullyAllocated ? ' ok' : ''}${overAllocated ? ' over' : ''}`}
          >
            {overAllocated
              ? `${allocated - totalHours}h over allocation`
              : fullyAllocated
                ? 'Fully allocated'
                : `${allocated}h / ${totalHours}h allocated`}
          </span>
        </div>

        {milestones.map((m, mi) => {
          const teamTotal = milestoneTeamTotals[mi];
          const mHours = int(m.hours);
          const mOver = teamTotal > mHours;
          return (
            <div key={m.key} className="milestone-card">
              <div className="row" style={{ marginBottom: 10 }}>
                <div className="prefix-input" style={{ flex: 2, minWidth: 140 }}>
                  <span className="prefix">M{mi + 1}-</span>
                  <input
                    placeholder="Milestone name"
                    value={m.name}
                    onChange={(e) => updateMilestone(m.key, { name: e.target.value })}
                    aria-label={`Milestone ${mi + 1} name`}
                  />
                </div>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 80 }}
                  type="number"
                  min={1}
                  placeholder="Hours"
                  value={m.hours}
                  onChange={(e) => updateMilestone(m.key, { hours: e.target.value })}
                  aria-label={`Milestone ${mi + 1} hours`}
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Remove milestone"
                  onClick={() =>
                    setMilestones((ms) => ms.filter((x) => x.key !== m.key))
                  }
                >
                  <Icon name="trash" size={16} />
                </button>
              </div>

              {/* A number box with only a placeholder is unlabelled the moment
                  something is typed into it — these rows repeat, so the label
                  has to say which milestone and which row. */}
              {m.team.map((t, ti) => (
                <div key={t.key} className="row" style={{ marginBottom: 8 }}>
                  <select
                    className="select"
                    style={{ flex: 2, minWidth: 140 }}
                    value={t.userId}
                    onChange={(e) => updateTeamRow(m.key, t.key, { userId: e.target.value })}
                    aria-label={`Milestone ${mi + 1} member ${ti + 1}`}
                  >
                    <option value="" disabled>
                      Select member…
                    </option>
                    {memberGroups.map((g) =>
                      g.label ? (
                        <optgroup key={g.label} label={g.label}>
                          {g.members.map((emp) => (
                            <option key={emp.id} value={emp.id}>
                              {memberOptionLabel(emp, form.teamLeadId)}
                            </option>
                          ))}
                        </optgroup>
                      ) : (
                        g.members.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {memberOptionLabel(emp, form.teamLeadId)}
                          </option>
                        ))
                      ),
                    )}
                  </select>
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 80 }}
                    type="number"
                    min={1}
                    placeholder="Hours"
                    value={t.hours}
                    onChange={(e) => updateTeamRow(m.key, t.key, { hours: e.target.value })}
                    aria-label={`Milestone ${mi + 1} member ${ti + 1} hours`}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Remove member"
                    onClick={() =>
                      updateMilestone(m.key, { team: m.team.filter((x) => x.key !== t.key) })
                    }
                  >
                    <Icon name="close" size={15} />
                  </button>
                </div>
              ))}

              <div className="row spread">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => addTeamRow(m.key)}
                  disabled={members.length === 0}
                >
                  <Icon name="plus" size={15} /> Add team member
                </button>
                <span className={`alloc-chip${mOver ? ' over' : teamTotal === mHours && mHours > 0 ? ' ok' : ''}`}>
                  {teamTotal}h / {mHours}h
                </span>
              </div>
              {mOver && (
                <div className="limit-msg" role="alert">
                  <Icon name="warning" size={14} />
                  Hours limit exceeded — the team is allocated {teamTotal}h but this milestone
                  only has {mHours}h.
                </div>
              )}
            </div>
          );
        })}

        <button type="button" className="add-dashed" onClick={addMilestone}>
          <Icon name="plus" size={16} /> Add Milestone Block
        </button>

        {overAllocated && (
          <div className="limit-msg" role="alert">
            <Icon name="warning" size={14} />
            Hours limit exceeded — milestones allocate {allocated}h but the project estimate is{' '}
            {totalHours}h. Reduce milestone hours or increase the estimate.
          </div>
        )}

        <div className="divider" />

        <h3 className="drawer-section-title">
          <Icon name="file" size={17} /> Documents
        </h3>
        <p className="cell-sub" style={{ margin: '0 0 10px' }}>
          The contract, the signed SOW, the scope document — whatever arrives with
          the project. More can be added later from the project's Documents tab.
        </p>

        {docError && (
          <div className="form-error" role="alert">
            {docError}
          </div>
        )}

        {docs.map((d) => (
          <div key={d.key} className="list-row">
            <Icon name="file" size={16} />
            <div style={{ flex: 1, minWidth: 0 }}>
              {/* The heading is asked for here, not after the fact: a file
                  called "scan_002.pdf" names nothing, and nobody goes back to
                  label it once the project is open. */}
              <input
                className="input"
                required
                minLength={2}
                maxLength={80}
                placeholder="What is this? e.g. Signed SOW"
                value={d.label}
                onChange={(e) =>
                  setDocs((rows) =>
                    rows.map((r) => (r.key === d.key ? { ...r, label: e.target.value } : r)),
                  )
                }
              />
              <span className="hint">
                {d.name} · {fmtBytes(d.size)}
              </span>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Remove ${d.name}`}
              title="Remove"
              onClick={() => setDocs((rows) => rows.filter((r) => r.key !== d.key))}
            >
              <Icon name="trash" size={16} />
            </button>
          </div>
        ))}

        {docs.length < MAX_DOCS && (
          <button
            type="button"
            className="add-dashed"
            onClick={() => fileRef.current?.click()}
          >
            <Icon name="plus" size={16} /> Attach a document
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          style={{ display: 'none' }}
          onChange={(e) => void addDoc(e.target.files?.[0])}
        />
        {docs.length > 0 && !docsLabelled && (
          <div className="limit-msg" role="alert">
            <Icon name="warning" size={14} />
            Give every file a heading before saving.
          </div>
        )}
      </form>
    </Drawer>
  );
}
