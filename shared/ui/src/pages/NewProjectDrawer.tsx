import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  CreateProjectInput,
  DepartmentDto,
  ProjectDto,
  UserDto,
} from '../../../types/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { Drawer } from '../components/Drawer';
import { useToast } from '../components/Toast';
import { Icon } from '../icons';
import { memberOptionLabel } from '../components/memberOption';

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
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (project: ProjectDto) => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const isCeo = user?.role === 'SUPER_ADMIN';
  const nextKey = useRef(1);

  const [departments, setDepartments] = useState<DepartmentDto[]>([]);
  const [members, setMembers] = useState<UserDto[]>([]);
  const [form, setForm] = useState({
    name: '',
    clientName: '',
    techStack: '',
    departmentId: '',
    managerId: '',
    teamLeadId: '',
    totalHours: '',
    value: '',
    startDate: '',
    deadline: '',
  });
  const [milestones, setMilestones] = useState<MilestoneRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({
      name: '',
      clientName: '',
      techStack: '',
      departmentId: isCeo ? '' : (user?.department?.id ?? ''),
      managerId: '',
      teamLeadId: '',
      totalHours: '',
      value: '',
      startDate: '',
      deadline: '',
    });
    // Every project starts with one milestone block ready to fill in.
    setMilestones([{ key: nextKey.current++, name: '', hours: '', team: [] }]);
    setError(null);
    if (isCeo) {
      api
        .get<{ items: DepartmentDto[] }>('/departments')
        .then((r) => setDepartments(r.items))
        .catch(() => setDepartments([]));
      setMembers([]);
    } else {
      api
        .get<{ items: UserDto[] }>('/employees')
        .then((r) => setMembers(r.items))
        .catch(() => setMembers([]));
    }
  }, [open, isCeo, user?.department?.id]);

  // CEO: reload member options when the department changes.
  useEffect(() => {
    if (!open || !isCeo) return;
    if (!form.departmentId) {
      setMembers([]);
      return;
    }
    api
      .get<{ items: UserDto[] }>(`/employees?departmentId=${form.departmentId}`)
      .then((r) => setMembers(r.items))
      .catch(() => setMembers([]));
    // Clear selections that belonged to the previous department.
    setForm((f) => ({ ...f, managerId: '', teamLeadId: '' }));
    setMilestones((ms) => ms.map((m) => ({ ...m, team: [] })));
  }, [form.departmentId, open, isCeo]);

  const managers = useMemo(() => members.filter((m) => m.role === 'MANAGER'), [members]);
  const teamLeads = useMemo(() => members.filter((m) => m.role === 'TEAM_LEAD'), [members]);

  /**
   * Who may be allocated hours. With a lead picked, that is the lead plus the
   * people reporting to them — the point of assigning a lead is that the team
   * below follows. With none, the whole department stays available.
   */
  const allocatable = useMemo(() => {
    if (!form.teamLeadId) return members;
    return members.filter(
      (m) =>
        m.id === form.teamLeadId ||
        m.teamLeads.some((t) => t.id === form.teamLeadId),
    );
  }, [members, form.teamLeadId]);

  // Changing the lead drops allocations for anyone no longer on that team,
  // rather than leaving rows that would fail validation on save.
  useEffect(() => {
    if (!form.teamLeadId) return;
    const allowed = new Set(allocatable.map((m) => m.id));
    setMilestones((ms) =>
      ms.map((m) => ({
        ...m,
        team: m.team.filter((t) => !t.userId || allowed.has(t.userId)),
      })),
    );
  }, [form.teamLeadId, allocatable]);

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

  const canSubmit =
    !saving &&
    form.name.trim().length >= 2 &&
    totalHours > 0 &&
    (!isCeo || !!form.departmentId) &&
    !overAllocated &&
    !anyMilestoneOver;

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
        departmentId: isCeo ? form.departmentId : undefined,
        managerId: isCeo ? form.managerId || undefined : undefined,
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
      title="New Project"
      onClose={onClose}
      wide
      footer={
        <>
          <div style={{ marginRight: 'auto', alignSelf: 'center' }}>
            <div className="muted" style={{ fontSize: 12 }}>
              Total allocation
            </div>
            <strong>{allocated.toLocaleString()}h</strong>
          </div>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="new-project-form" className="btn btn-primary" disabled={!canSubmit}>
            {saving ? 'Creating…' : 'Create Project'}
          </button>
        </>
      }
    >
      <form id="new-project-form" onSubmit={submit}>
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
            <input
              id="np-client"
              className="input"
              placeholder="e.g. Nexus Corp"
              value={form.clientName}
              onChange={(e) => setForm({ ...form, clientName: e.target.value })}
            />
          </div>
          {isCeo ? (
            <div className="field">
              <label htmlFor="np-dept">Department</label>
              <select
                id="np-dept"
                className="select"
                required
                value={form.departmentId}
                onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
              >
                <option value="" disabled>
                  Select…
                </option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="field">
              <label>Department</label>
              <input className="input" value={user?.department?.name ?? ''} disabled />
            </div>
          )}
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
          <label htmlFor="np-pm">Project manager</label>
          {isCeo ? (
            <select
              id="np-pm"
              className="select"
              value={form.managerId}
              onChange={(e) => setForm({ ...form, managerId: e.target.value })}
              disabled={!form.departmentId}
            >
              <option value="">No manager assigned</option>
              {managers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          ) : (
            <input className="input" value={user?.name ?? ''} disabled />
          )}
        </div>

        <div className="field">
          <label htmlFor="np-tl">Team lead</label>
          <select
            id="np-tl"
            className="select"
            value={form.teamLeadId}
            onChange={(e) => setForm({ ...form, teamLeadId: e.target.value })}
            disabled={isCeo && !form.departmentId}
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
            {isCeo && !form.departmentId
              ? 'Pick a department first.'
              : teamLeads.length === 0
                ? 'No team lead in this department yet.'
                : form.teamLeadId
                  ? `Milestone hours can be allocated to this lead and their ${Math.max(0, allocatable.length - 1)} team member${allocatable.length - 1 === 1 ? '' : 's'}.`
                  : 'Pick one to narrow the milestone team to their people.'}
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

              {m.team.map((t) => (
                <div key={t.key} className="row" style={{ marginBottom: 8 }}>
                  <select
                    className="select"
                    style={{ flex: 2, minWidth: 140 }}
                    value={t.userId}
                    onChange={(e) => updateTeamRow(m.key, t.key, { userId: e.target.value })}
                  >
                    <option value="" disabled>
                      Select member…
                    </option>
                    {allocatable.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {memberOptionLabel(emp, form.teamLeadId)}
                      </option>
                    ))}
                  </select>
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 80 }}
                    type="number"
                    min={1}
                    placeholder="Hours"
                    value={t.hours}
                    onChange={(e) => updateTeamRow(m.key, t.key, { hours: e.target.value })}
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
                  disabled={allocatable.length === 0}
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
      </form>
    </Drawer>
  );
}
