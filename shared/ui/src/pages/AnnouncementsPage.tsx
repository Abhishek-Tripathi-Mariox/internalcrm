import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  BroadcastAudienceKind,
  BroadcastDetailDto,
  BroadcastDto,
  BroadcastSeverity,
  DepartmentDto,
  Role,
  UserDto,
} from '../../../types/src/index';
import { formatRelativeDateTime, roleLabel } from '../../../utils/src/index';
import { ApiError, api } from '../api';
import { Avatar } from '../components/Avatar';
import { Drawer } from '../components/Drawer';
import { PageHeader } from '../components/PageHeader';
import { Pagination, usePagination } from '../components/Pagination';
import { EmptyState, ErrorState, LoadingBlock } from '../components/States';
import { useToast } from '../components/Toast';
import { announcementChime } from '../chime';
import { Icon } from '../icons';

const AUDIENCES: Array<[BroadcastAudienceKind, string, string]> = [
  ['EVERYONE', 'Everyone', 'Every active account except you'],
  ['ROLE', 'By role', 'All managers, all team leads, …'],
  ['DEPARTMENT', 'By department', 'One or more departments'],
  ['PEOPLE', 'Specific people', 'Pick names — one or many'],
];

const SEVERITIES: Array<[BroadcastSeverity, string]> = [
  ['INFO', 'Announcement'],
  ['WARNING', 'Important'],
  ['CRITICAL', 'Urgent'],
];

const PICKABLE_ROLES: Role[] = ['MANAGER', 'TEAM_LEAD', 'EMPLOYEE'];

const toggle = <T,>(list: T[], value: T): T[] =>
  list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

/**
 * Company announcements: compose one, then watch who has read it.
 *
 * The point of the blocking overlay is the receipt at the other end, so the
 * listing leads with "read 4 of 9" and the detail puts the outstanding names
 * first — that is the list somebody actually chases.
 */
export function AnnouncementsPage() {
  const { toast } = useToast();
  const [items, setItems] = useState<BroadcastDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<BroadcastDetailDto | null>(null);

  const [open, setOpen] = useState(false);
  const [departments, setDepartments] = useState<DepartmentDto[]>([]);
  const [people, setPeople] = useState<UserDto[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [severity, setSeverity] = useState<BroadcastSeverity>('INFO');
  const [kind, setKind] = useState<BroadcastAudienceKind>('EVERYONE');
  const [roles, setRoles] = useState<Role[]>([]);
  const [deptIds, setDeptIds] = useState<string[]>([]);
  const [userIds, setUserIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');

  const load = async () => {
    setError(null);
    try {
      const res = await api.get<{ items: BroadcastDto[] }>('/broadcasts');
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load announcements.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openCompose = async () => {
    setTitle('');
    setBody('');
    setSeverity('INFO');
    setKind('EVERYONE');
    setRoles([]);
    setDeptIds([]);
    setUserIds([]);
    setSearch('');
    setFormError(null);
    setOpen(true);
    try {
      const [d, p] = await Promise.all([
        api.get<{ items: DepartmentDto[] }>('/departments'),
        api.get<{ items: UserDto[] }>('/employees?pageSize=500'),
      ]);
      setDepartments(d.items);
      setPeople(p.items);
    } catch {
      setDepartments([]);
      setPeople([]);
    }
  };

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return people;
    return people.filter((u) =>
      [u.name, u.title ?? '', u.department?.name ?? ''].join(' ').toLowerCase().includes(q),
    );
  }, [people, search]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      await api.post('/broadcasts', {
        title: title.trim(),
        body: body.trim(),
        severity,
        audience: {
          kind,
          roles: kind === 'ROLE' ? roles : undefined,
          departmentIds: kind === 'DEPARTMENT' ? deptIds : undefined,
          userIds: kind === 'PEOPLE' ? userIds : undefined,
        },
      });
      toast('success', 'Announcement sent.');
      setOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not send it.');
    } finally {
      setSaving(false);
    }
  };

  const openDetail = async (id: string) => {
    try {
      const res = await api.get<{ item: BroadcastDetailDto }>(`/broadcasts/${id}`);
      setDetail(res.item);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not load that.');
    }
  };

  const closeBroadcast = async (id: string) => {
    try {
      await api.post(`/broadcasts/${id}/close`);
      toast('success', 'Announcement closed — it no longer stops anyone.');
      setDetail(null);
      await load();
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not close it.');
    }
  };

  const listPage = usePagination(items ?? [], 10);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!items) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title="Announcements"
        subtitle="A message that stops the portal for the people you send it to, until each of them acknowledges it."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCompose}>
            <Icon name="plus" size={16} /> New announcement
          </button>
        }
      />

      {items.length === 0 ? (
        <div className="card">
          <EmptyState
            icon="bell"
            title="No announcements yet"
            message="Send one when something has to reach people before they carry on working."
          />
        </div>
      ) : (
        <div className="table-card">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Announcement</th>
                  <th>Audience</th>
                  <th>Read</th>
                  <th>Sent</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {listPage.pageItems.map((b) => {
                  const pct = b.recipientCount
                    ? Math.round((b.acknowledgedCount / b.recipientCount) * 100)
                    : 0;
                  return (
                    <tr key={b.id} style={{ cursor: 'pointer' }} onClick={() => openDetail(b.id)}>
                      <td>
                        <div className="cell-main">{b.title}</div>
                        <div className="cell-sub">{b.body.slice(0, 70)}</div>
                      </td>
                      <td>{b.audienceLabel}</td>
                      <td style={{ minWidth: 150 }}>
                        <div className="row spread" style={{ marginBottom: 4 }}>
                          <span style={{ fontSize: 12.5 }}>
                            {b.acknowledgedCount} of {b.recipientCount}
                          </span>
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            {pct}%
                          </span>
                        </div>
                        <div className="progress">
                          <span style={{ width: `${pct}%` }} />
                        </div>
                      </td>
                      <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                        {formatRelativeDateTime(b.createdAt)}
                      </td>
                      <td>
                        <span className={`status-chip ${b.active ? 'status-warn' : 'status-good'}`}>
                          {b.active ? 'Waiting' : b.closedAt ? 'Closed' : 'All read'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination
            page={listPage.page}
            pageSize={listPage.pageSize}
            total={listPage.total}
            onPage={listPage.setPage}
            noun="announcements"
          />
        </div>
      )}

      <Drawer
        open={open}
        title="New announcement"
        onClose={() => setOpen(false)}
        wide
        footer={
          <>
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              type="submit"
              form="broadcast-form"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? 'Sending…' : 'Send announcement'}
            </button>
          </>
        }
      >
        {formError && (
          <div className="form-error" role="alert">
            {formError}
          </div>
        )}
        <form id="broadcast-form" onSubmit={send}>
          <div className="field">
            <label htmlFor="bc-title">Title</label>
            <input
              id="bc-title"
              className="input"
              required
              minLength={3}
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Office closed on Friday"
            />
          </div>
          <div className="field">
            <label htmlFor="bc-body">Message</label>
            <textarea
              id="bc-body"
              className="input"
              rows={5}
              required
              minLength={3}
              maxLength={2000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="What people need to know before they carry on."
            />
          </div>

          <div className="field">
            <label>Severity</label>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <div className="view-toggle" role="tablist" aria-label="Severity">
                {SEVERITIES.map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={severity === k}
                    className={severity === k ? 'active' : ''}
                    onClick={() => setSeverity(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {/* Hearing it here also unlocks audio in this tab — browsers keep
                  it muted until the page has been clicked. */}
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => announcementChime(severity === 'CRITICAL')}
                title="Play the sound recipients will hear"
              >
                <Icon name="bell" size={15} /> Hear it
              </button>
            </div>
          </div>

          <div className="divider" />

          <div className="field">
            <label>Who sees it</label>
            <div className="lead-picker">
              {AUDIENCES.map(([k, label, hint]) => (
                <label key={k} className={`lead-opt${kind === k ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="audience"
                    checked={kind === k}
                    onChange={() => setKind(k)}
                  />
                  <span>
                    <span className="lead-opt-name">{label}</span>
                    <span className="lead-opt-title">{hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          {kind === 'ROLE' && (
            <div className="field">
              <label>Roles</label>
              <div className="lead-picker">
                {PICKABLE_ROLES.map((r) => (
                  <label key={r} className={`lead-opt${roles.includes(r) ? ' on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={roles.includes(r)}
                      onChange={() => setRoles((v) => toggle(v, r))}
                    />
                    <span className="lead-opt-name">All {roleLabel(r)}s</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {kind === 'DEPARTMENT' && (
            <div className="field">
              <label>Departments</label>
              <div className="lead-picker">
                {departments.map((d) => (
                  <label key={d.id} className={`lead-opt${deptIds.includes(d.id) ? ' on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={deptIds.includes(d.id)}
                      onChange={() => setDeptIds((v) => toggle(v, d.id))}
                    />
                    <span>
                      <span className="lead-opt-name">{d.name}</span>
                      <span className="lead-opt-title">
                        {d.managerCount + d.teamLeadCount + d.employeeCount} members
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {kind === 'PEOPLE' && (
            <div className="field">
              <label htmlFor="bc-people">
                People {userIds.length > 0 && `· ${userIds.length} selected`}
              </label>
              <input
                id="bc-people"
                className="input"
                placeholder="Search by name, designation or department…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ marginBottom: 8 }}
              />
              <div className="lead-picker">
                {filteredPeople.map((u) => (
                  <label key={u.id} className={`lead-opt${userIds.includes(u.id) ? ' on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={userIds.includes(u.id)}
                      onChange={() => setUserIds((v) => toggle(v, u.id))}
                    />
                    <span>
                      <span className="lead-opt-name">{u.name}</span>
                      <span className="lead-opt-title">
                        {u.title ?? roleLabel(u.role)}
                        {u.department ? ` · ${u.department.name}` : ''}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <span className="hint">
            It blocks their screen until each person acknowledges it. You are never
            included in your own announcement.
          </span>
        </form>
      </Drawer>

      <Drawer
        open={!!detail}
        title={detail?.title ?? ''}
        onClose={() => setDetail(null)}
        wide
        footer={
          <>
            {detail?.active && (
              <button
                type="button"
                className="btn"
                onClick={() => closeBroadcast(detail.id)}
                title="Stop it blocking, without marking it read for anyone"
              >
                Close it
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={() => setDetail(null)}>
              Done
            </button>
          </>
        }
      >
        {detail && (
          <>
            <p className="bc-body" style={{ marginBottom: 14 }}>
              {detail.body}
            </p>
            <div className="summary-boxes">
              <div className="summary-box">
                <div className="sb-value">{detail.recipientCount}</div>
                <div className="sb-label">Sent to</div>
              </div>
              <div className="summary-box">
                <div className="sb-value">{detail.acknowledgedCount}</div>
                <div className="sb-label">Read</div>
              </div>
              <div className="summary-box">
                <div className="sb-value">
                  {detail.recipientCount - detail.acknowledgedCount}
                </div>
                <div className="sb-label">Outstanding</div>
              </div>
            </div>

            <div className="section-label">Who has read it</div>
            {detail.receipts.map((r) => (
              <div key={r.user.id} className="list-row">
                <Avatar name={r.user.name} size={30} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="cell-main">{r.user.name}</div>
                  <div className="cell-sub">
                    {r.user.title ?? 'Team member'}
                    {r.user.departmentName ? ` · ${r.user.departmentName}` : ''}
                  </div>
                </div>
                {r.acknowledgedAt ? (
                  <span className="muted" style={{ fontSize: 12 }}>
                    {formatRelativeDateTime(r.acknowledgedAt)}
                  </span>
                ) : (
                  <span className="status-chip status-warn">Not yet</span>
                )}
              </div>
            ))}
          </>
        )}
      </Drawer>
    </>
  );
}
