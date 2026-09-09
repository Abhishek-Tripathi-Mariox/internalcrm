import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { crApprovedHours, type ProjectDto, type UserDto } from '../../../types/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { Drawer } from '../components/Drawer';
import { useToast } from '../components/Toast';
import { Icon } from '../icons';
import { groupByLeadTeam, memberOptionLabel } from '../components/memberOption';

interface TeamRow {
  key: number;
  userId: string;
  hours: string;
}

interface MsEditRow {
  name: string;
  hours: string;
  team: TeamRow[];
}

interface NewMilestoneRow {
  key: number;
  name: string;
  hours: string;
  team: TeamRow[];
}

const int = (v: string) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const teamSumOf = (team: TeamRow[]) => team.reduce((s, t) => s + int(t.hours), 0);

/**
 * Edit Project drawer — everything set at creation is editable here: project
 * details, timeline/scope, and the full milestone plan (names, hours, team
 * allocations, plus brand-new milestones), all within the project budget
 * (base + CR hours). This is where unallocated hours get routed.
 */
export function EditProjectDrawer({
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
  const isCeo = user?.role === 'SUPER_ADMIN';
  const nextKey = useRef(1);

  /**
   * Document work saves the moment it is done, not with the form.
   *
   * Files are megabytes: carrying them in the project's own save would make
   * every "Save changes" a huge request, and a cancelled form that had already
   * uploaded would leave the bytes behind anyway. The section says so plainly
   * rather than pretending they are staged.
   */
  const [docBusy, setDocBusy] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const docInput = useRef<HTMLInputElement>(null);

  const [managers, setManagers] = useState<UserDto[]>([]);
  const [members, setMembers] = useState<UserDto[]>([]);
  const teamLeads = useMemo(
    () => members.filter((m) => m.role === 'TEAM_LEAD'),
    [members],
  );
  const [form, setForm] = useState({
    name: '',
    clientName: '',
    techStack: '',
    description: '',
    managerId: '',
    teamLeadId: '',
    totalHours: '',
    value: '',
    startDate: '',
    deadline: '',
  });
  // Existing milestones (by id) and brand-new milestone blocks.
  const [msEdit, setMsEdit] = useState<Record<string, MsEditRow>>({});
  const [newMs, setNewMs] = useState<NewMilestoneRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  /** Reads a picked file as the data URL every attachment in this app uses. */
  const readFile = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('unreadable'));
      reader.readAsDataURL(file);
    });

  const addDocument = async (file: File | undefined) => {
    if (!file) return;
    setDocError(null);
    if (file.size > 10 * 1024 * 1024) {
      setDocError(`"${file.name}" is over 10 MB.`);
      return;
    }
    setDocBusy('new');
    try {
      const res = await api.post<{ item: ProjectDto }>(
        `/projects/${project.id}/documents`,
        {
          name: file.name,
          // A heading is required, and one is not typed yet — the filename
          // stands in until it is edited, which the row invites straight away.
          label: file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'Document',
          url: await readFile(file),
          size: file.size,
        },
      );
      onUpdated(res.item);
      toast('success', `"${file.name}" added.`);
    } catch (err) {
      setDocError(err instanceof ApiError ? err.message : 'Could not attach that file.');
    } finally {
      setDocBusy(null);
      if (docInput.current) docInput.current.value = '';
    }
  };

  const renameDocument = async (docId: string) => {
    const label = (labels[docId] ?? '').trim();
    if (label.length < 2) {
      setDocError('A heading needs at least two characters.');
      return;
    }
    setDocBusy(docId);
    setDocError(null);
    try {
      const res = await api.patch<{ item: ProjectDto }>(
        `/projects/${project.id}/documents/${docId}`,
        { label },
      );
      onUpdated(res.item);
      toast('success', 'Heading updated.');
    } catch (err) {
      setDocError(err instanceof ApiError ? err.message : 'Could not rename that document.');
    } finally {
      setDocBusy(null);
    }
  };

  const removeDocument = async (docId: string, name: string) => {
    setDocBusy(docId);
    setDocError(null);
    try {
      await api.delete(`/projects/${project.id}/documents/${docId}`);
      const fresh = await api.get<{ item: ProjectDto }>(`/projects/${project.id}`);
      onUpdated(fresh.item);
      toast('success', `"${name}" removed.`);
    } catch (err) {
      setDocError(err instanceof ApiError ? err.message : 'Could not remove that document.');
    } finally {
      setDocBusy(null);
    }
  };
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({
      name: project.name,
      clientName: project.clientName ?? '',
      techStack: project.techStack ?? '',
      description: project.description ?? '',
      managerId: project.manager?.id ?? '',
      teamLeadId: project.teamLead?.id ?? '',
      totalHours: String(project.totalHours),
      value: project.value != null ? String(project.value) : '',
      startDate: project.startDate ? project.startDate.slice(0, 10) : '',
      deadline: project.deadline ? project.deadline.slice(0, 10) : '',
    });
    setMsEdit(
      Object.fromEntries(
        project.milestones.map((m) => [
          m.id,
          {
            name: m.name,
            hours: String(m.hours),
            team: m.allocations.map((a) => ({
              key: nextKey.current++,
              userId: a.userId,
              hours: String(a.hours),
            })),
          },
        ]),
      ),
    );
    setNewMs([]);
    setError(null);
    setDocError(null);
    setLabels(
      Object.fromEntries(project.documents.map((d) => [d.id, d.label ?? ''])),
    );
    if (docInput.current) docInput.current.value = '';
    // One list, from the project itself. The staff directory is a manager's
    // door: a team lead running this project got a 403 there and an empty
    // milestone team picker. Managers are just the managers in it.
    api
      .get<{ items: UserDto[] }>(`/projects/${project.id}/members`)
      .then((r) => {
        setMembers(r.items);
        setManagers(r.items.filter((m) => m.role === 'MANAGER'));
      })
      .catch(() => {
        setMembers([]);
        setManagers([]);
      });
  }, [open, project]);

  const patchMs = (id: string, patch: Partial<MsEditRow>) =>
    setMsEdit((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));

  // Live budget: base estimate (as typed) + CR hours vs. milestone allocation.
  const crHours = crApprovedHours(project);
  const budget = (int(form.totalHours) || project.totalHours) + crHours;
  const allocated = useMemo(
    () =>
      project.milestones.reduce((s, m) => s + (int(msEdit[m.id]?.hours ?? '') || 0), 0) +
      newMs.reduce((s, m) => s + int(m.hours), 0),
    [project.milestones, msEdit, newMs],
  );
  const unallocated = budget - allocated;
  const overBudget = allocated > budget;

  const anyTeamOver =
    project.milestones.some((m) => {
      const ed = msEdit[m.id];
      return ed && teamSumOf(ed.team) > int(ed.hours);
    }) || newMs.some((m) => teamSumOf(m.team) > int(m.hours));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (overBudget || anyTeamOver) return;
    setError(null);
    setSaving(true);
    try {
      /**
       * Order matters, and it depends on which way the estimate is moving.
       *
       * Every step has to leave a valid project behind it: the budget must
       * always cover the milestones, and a milestone must always cover its
       * team. Raising the estimate first opens room for bigger milestones;
       * lowering it first would be refused, because at that instant the old
       * milestones still add up to more than the new budget. Shrinking the
       * milestones first clears the way for the smaller estimate.
       */
      const nextTotal = parseInt(form.totalHours, 10) || project.totalHours;
      const shrinking = nextTotal < project.totalHours;
      const saveProject = () =>
        api.patch<{ item: ProjectDto }>(`/projects/${project.id}`, {
          name: form.name.trim(),
          clientName: form.clientName.trim() || null,
          techStack: form.techStack.trim() || null,
          description: form.description.trim() || null,
          managerId: isCeo ? form.managerId || null : undefined,
          teamLeadId: form.teamLeadId || null,
          totalHours: nextTotal,
          value: form.value ? parseInt(form.value, 10) : null,
          startDate: form.startDate ? new Date(form.startDate).toISOString() : null,
          deadline: form.deadline ? new Date(form.deadline).toISOString() : null,
        });

      const saveMilestones = async () => {
        // Changed existing milestones (name / hours / team).
        for (const m of project.milestones) {
          const ed = msEdit[m.id];
          if (!ed) continue;
          const payload: {
            name?: string;
            hours?: number;
            team?: Array<{ userId: string; hours: number }>;
          } = {};
          const name = ed.name.trim();
          if (name && name !== m.name) payload.name = name;
          const hours = int(ed.hours);
          if (hours > 0 && hours !== m.hours) payload.hours = hours;
          const team = ed.team
            .filter((t) => t.userId && int(t.hours) > 0)
            .map((t) => ({ userId: t.userId, hours: int(t.hours) }));
          const origTeam = m.allocations.map((a) => ({ userId: a.userId, hours: a.hours }));
          const key = (arr: Array<{ userId: string; hours: number }>) =>
            arr
              .map((t) => `${t.userId}:${t.hours}`)
              .sort()
              .join('|');
          if (key(team) !== key(origTeam)) payload.team = team;
          if (Object.keys(payload).length > 0) {
            await api.patch(`/projects/${project.id}/milestones/${m.id}`, payload);
          }
        }
      };

      // New milestones only ever add hours, so they always follow the
      // estimate that has to hold them.
      const addMilestones = async () => {
        for (const m of newMs) {
          if (!m.name.trim() || int(m.hours) === 0) continue;
          await api.post(`/projects/${project.id}/milestones`, {
            name: m.name.trim(),
            hours: int(m.hours),
            team: m.team
              .filter((t) => t.userId && int(t.hours) > 0)
              .map((t) => ({ userId: t.userId, hours: int(t.hours) })),
          });
        }
      };

      if (shrinking) {
        await saveMilestones();
        await saveProject();
      } else {
        await saveProject();
        await saveMilestones();
      }
      await addMilestones();

      const fresh = await api.get<{ item: ProjectDto }>(`/projects/${project.id}`);
      toast('success', `${fresh.item.name} updated.`);
      onUpdated(fresh.item);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the project.');
    } finally {
      setSaving(false);
    }
  };

  /**
   * The whole department can hold milestone hours; a lead only sorts their own
   * people to the top. Projects regularly borrow from another team, so
   * filtering the rest out would block a real case.
   */
  const memberGroups = useMemo(
    () => groupByLeadTeam(members, form.teamLeadId),
    [members, form.teamLeadId],
  );

  const teamRows = (
    team: TeamRow[],
    setTeam: (updater: (rows: TeamRow[]) => TeamRow[]) => void,
  ) => (
    <>
      {team.map((t) => (
        <div key={t.key} className="row" style={{ gap: 8, marginBottom: 6, paddingLeft: 8 }}>
          <select
            className="select"
            style={{ flex: 1 }}
            value={t.userId}
            onChange={(e) =>
              setTeam((rows) =>
                rows.map((x) => (x.key === t.key ? { ...x, userId: e.target.value } : x)),
              )
            }
          >
            <option value="" disabled>
              Select member…
            </option>
            {memberGroups.map((g) =>
              g.label ? (
                <optgroup key={g.label} label={g.label}>
                  {g.members.map((u) => (
                    <option key={u.id} value={u.id}>
                      {memberOptionLabel(u, form.teamLeadId)}
                    </option>
                  ))}
                </optgroup>
              ) : (
                g.members.map((u) => (
                  <option key={u.id} value={u.id}>
                    {memberOptionLabel(u, form.teamLeadId)}
                  </option>
                ))
              ),
            )}
          </select>
          <input
            className="input"
            type="number"
            min={1}
            style={{ width: 90 }}
            placeholder="Hours"
            value={t.hours}
            onChange={(e) =>
              setTeam((rows) =>
                rows.map((x) => (x.key === t.key ? { ...x, hours: e.target.value } : x)),
              )
            }
          />
          <button
            type="button"
            className="icon-btn"
            aria-label="Remove member"
            onClick={() => setTeam((rows) => rows.filter((x) => x.key !== t.key))}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      ))}
    </>
  );

  return (
    <Drawer
      open={open}
      title="Edit Project"
      onClose={onClose}
      wide
      footer={
        <>
          <div style={{ marginRight: 'auto', alignSelf: 'center' }}>
            <div className="muted" style={{ fontSize: 12 }}>
              Budget {budget.toLocaleString()}h · Allocated {allocated.toLocaleString()}h
            </div>
            <strong style={overBudget ? { color: 'var(--bad)' } : undefined}>
              {overBudget
                ? `${(allocated - budget).toLocaleString()}h over budget`
                : `${unallocated.toLocaleString()}h unallocated`}
            </strong>
          </div>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="submit"
            form="edit-project-form"
            className="btn btn-primary"
            disabled={saving || overBudget || anyTeamOver}
          >
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </>
      }
    >
      <form id="edit-project-form" onSubmit={submit}>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <h3 className="drawer-section-title">
          <Icon name="briefcase" size={17} /> Project Details
        </h3>
        <div className="field">
          <label htmlFor="ep-name">Project name</label>
          <input
            id="ep-name"
            className="input"
            required
            minLength={2}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="ep-stack">Tech stack (optional, comma separated)</label>
          <input
            id="ep-stack"
            className="input"
            placeholder="e.g. React, Node.js, PostgreSQL"
            value={form.techStack}
            onChange={(e) => setForm({ ...form, techStack: e.target.value })}
          />
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="ep-client">Client</label>
            <input
              id="ep-client"
              className="input"
              value={form.clientName}
              onChange={(e) => setForm({ ...form, clientName: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="ep-pm">Project manager</label>
            {isCeo ? (
              <select
                id="ep-pm"
                className="select"
                value={form.managerId}
                onChange={(e) => setForm({ ...form, managerId: e.target.value })}
              >
                <option value="">No manager assigned</option>
                {managers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            ) : (
              // Never the viewer's own name as a fallback: a sales manager can
              // reach the project they filed, and they are not its manager —
              // the delivery team's is, or nobody's yet.
              <input
                className="input"
                value={project.manager?.name ?? 'Not assigned'}
                disabled
              />
            )}
          </div>
          <div className="field">
            <label htmlFor="ep-tl">Team lead</label>
            <select
              id="ep-tl"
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
              {form.teamLeadId
                ? 'Their team is listed first — anyone else in the department can still be allocated hours.'
                : 'Anyone in the department can be allocated hours.'}
            </span>
          </div>
        </div>
        <div className="field">
          <label htmlFor="ep-desc">Description</label>
          <textarea
            id="ep-desc"
            className="textarea"
            rows={3}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </div>

        <div className="divider" />

        <h3 className="drawer-section-title">
          <Icon name="calendar" size={17} /> Timeline &amp; Scope
        </h3>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="ep-hours">Total hours estimated</label>
            <input
              id="ep-hours"
              className="input"
              type="number"
              min={1}
              required
              value={form.totalHours}
              onChange={(e) => setForm({ ...form, totalHours: e.target.value })}
            />
            <span className="hint">Change-request hours add on top of this.</span>
          </div>
          <div className="field">
            <label htmlFor="ep-value">Project value (₹)</label>
            <input
              id="ep-value"
              className="input"
              type="number"
              min={0}
              value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })}
            />
          </div>
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="ep-start">Start date</label>
            <input
              id="ep-start"
              className="input"
              type="date"
              value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="ep-deadline">Target deadline</label>
            <input
              id="ep-deadline"
              className="input"
              type="date"
              value={form.deadline}
              onChange={(e) => setForm({ ...form, deadline: e.target.value })}
            />
          </div>
        </div>

        <div className="divider" />

        <h3 className="drawer-section-title">
          <Icon name="flag" size={17} /> Milestones
        </h3>
        <span className="hint" style={{ marginBottom: 10 }}>
          Everything from project creation is editable here — names, hours and team
          allocations. Hours can&apos;t drop below what a milestone&apos;s tasks already use,
          and members with tasks can&apos;t be removed.
        </span>

        {project.milestones.map((m) => {
          const ed = msEdit[m.id];
          if (!ed) return null;
          const sum = teamSumOf(ed.team);
          const over = sum > int(ed.hours);
          return (
            <div key={m.id} className="milestone-card" style={{ marginTop: 10 }}>
              <div className="row" style={{ gap: 10, marginBottom: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  required
                  value={ed.name}
                  onChange={(e) => patchMs(m.id, { name: e.target.value })}
                  aria-label="Milestone name"
                />
                <input
                  className="input"
                  type="number"
                  min={1}
                  style={{ width: 110 }}
                  value={ed.hours}
                  onChange={(e) => patchMs(m.id, { hours: e.target.value })}
                  aria-label={`Hours for ${ed.name}`}
                />
              </div>
              {teamRows(ed.team, (updater) => patchMs(m.id, { team: updater(ed.team) }))}
              {over && (
                <div className="limit-msg" role="alert" style={{ marginBottom: 6 }}>
                  <Icon name="warning" size={14} /> Hours limit exceeded — the team allocates{' '}
                  {sum}h of {int(ed.hours)}h.
                </div>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() =>
                  patchMs(m.id, {
                    team: [...ed.team, { key: nextKey.current++, userId: '', hours: '' }],
                  })
                }
                disabled={members.length === 0}
              >
                <Icon name="plus" size={15} /> Add team member
              </button>
            </div>
          );
        })}

        {newMs.map((m, idx) => {
          const sum = teamSumOf(m.team);
          const over = sum > int(m.hours);
          return (
            <div key={m.key} className="milestone-card" style={{ marginTop: 10 }}>
              <div className="row" style={{ gap: 10, marginBottom: 8 }}>
                <span className="alloc-chip">M{project.milestones.length + idx + 1}</span>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="Milestone name"
                  value={m.name}
                  onChange={(e) =>
                    setNewMs((rows) =>
                      rows.map((r) => (r.key === m.key ? { ...r, name: e.target.value } : r)),
                    )
                  }
                />
                <input
                  className="input"
                  type="number"
                  min={1}
                  style={{ width: 110 }}
                  placeholder="Hours"
                  value={m.hours}
                  onChange={(e) =>
                    setNewMs((rows) =>
                      rows.map((r) => (r.key === m.key ? { ...r, hours: e.target.value } : r)),
                    )
                  }
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Remove milestone"
                  onClick={() => setNewMs((rows) => rows.filter((r) => r.key !== m.key))}
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
              {teamRows(m.team, (updater) =>
                setNewMs((rows) =>
                  rows.map((r) => (r.key === m.key ? { ...r, team: updater(r.team) } : r)),
                ),
              )}
              {over && (
                <div className="limit-msg" role="alert" style={{ marginBottom: 6 }}>
                  <Icon name="warning" size={14} /> Hours limit exceeded — the team allocates{' '}
                  {sum}h of {int(m.hours)}h.
                </div>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() =>
                  setNewMs((rows) =>
                    rows.map((r) =>
                      r.key === m.key
                        ? {
                            ...r,
                            team: [...r.team, { key: nextKey.current++, userId: '', hours: '' }],
                          }
                        : r,
                    ),
                  )
                }
                disabled={members.length === 0}
              >
                <Icon name="plus" size={15} /> Add team member
              </button>
            </div>
          );
        })}

        <button
          type="button"
          className="btn"
          style={{ marginTop: 10 }}
          onClick={() =>
            setNewMs((rows) => [
              ...rows,
              { key: nextKey.current++, name: '', hours: '', team: [] },
            ])
          }
        >
          <Icon name="plus" size={15} /> Add Milestone
        </button>

        {overBudget && (
          <div className="limit-msg" role="alert" style={{ marginTop: 10 }}>
            <Icon name="warning" size={14} /> Hours limit exceeded — milestones allocate{' '}
            {allocated.toLocaleString()}h but the budget (base + CR) is {budget.toLocaleString()}
            h.
          </div>
        )}

        <div className="divider" />

        <h3 className="drawer-section-title">
          <Icon name="file" size={17} /> Documents
        </h3>
        <p className="cell-sub" style={{ margin: '0 0 10px' }}>
          Files save as soon as you add, rename or remove them — they are not part
          of "Save changes". Anything that came with the lead lives on the lead and
          is not editable here.
        </p>

        {docError && (
          <div className="form-error" role="alert">
            {docError}
          </div>
        )}

        {project.documents.length === 0 && (
          <p className="muted" style={{ fontSize: 13, margin: '0 0 10px' }}>
            Nothing uploaded yet.
          </p>
        )}

        {project.documents.map((d) => {
          const label = labels[d.id] ?? '';
          const changed = label.trim() !== (d.label ?? '');
          return (
            <div key={d.id} className="list-row">
              <Icon name="file" size={16} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <input
                  className="input"
                  maxLength={80}
                  placeholder="What is this? e.g. Signed SOW"
                  value={label}
                  onChange={(e) =>
                    setLabels((prev) => ({ ...prev, [d.id]: e.target.value }))
                  }
                />
                <span className="hint">{d.name}</span>
              </div>
              {/* Save only appears once the heading actually differs, so the
                  row is not a permanent invitation to press something. */}
              {changed && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={docBusy === d.id}
                  onClick={() => void renameDocument(d.id)}
                >
                  {docBusy === d.id ? 'Saving…' : 'Save'}
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove ${d.name}`}
                title="Remove"
                disabled={docBusy === d.id}
                onClick={() => void removeDocument(d.id, d.name)}
              >
                <Icon name="trash" size={16} />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          className="add-dashed"
          style={{ marginTop: 10 }}
          disabled={docBusy === 'new'}
          onClick={() => docInput.current?.click()}
        >
          <Icon name="plus" size={15} />{' '}
          {docBusy === 'new' ? 'Uploading…' : 'Attach a document'}
        </button>
        <input
          ref={docInput}
          type="file"
          style={{ display: 'none' }}
          onChange={(e) => void addDocument(e.target.files?.[0])}
        />

        <p className="hint" style={{ color: 'var(--ink-3)', fontSize: 12.5, marginTop: 12 }}>
          Status is changed from the page header. New milestones get their M-number
          automatically.
        </p>
      </form>
    </Drawer>
  );
}
