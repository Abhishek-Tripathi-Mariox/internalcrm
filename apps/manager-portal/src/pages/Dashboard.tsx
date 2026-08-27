import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ManagerDashboardDto } from '@mariox/types';
import {
  ApiError,
  DashboardInsights,
  ErrorState,
  LoadingBlock,
  PageHeader,
  StatCard,
  TeamWorkdayCard,
  UserStatusChip,
  WorkSessionCard,
  api,
  useAuth,
} from '@mariox/ui';
import { firstName, initials } from '@mariox/utils';

/**
 * Department dashboard. Everything shown here is derived from the signed-in
 * manager's own department on the server — nothing is hardcoded.
 */
export function Dashboard() {
  const { user } = useAuth();
  const [data, setData] = useState<ManagerDashboardDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await api.get<ManagerDashboardDto>('/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load the dashboard.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data || !user) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title={`Welcome, ${firstName(user.name)}`}
        subtitle={`Everything happening in the ${data.department.name} department.`}
        chips={
          <>
            <span className="chip accent">{data.department.name} Department</span>
            <span className="chip">Manager</span>
          </>
        }
      />

      <WorkSessionCard onChanged={load} />

      <div className="grid-cards">
        <StatCard label="Team members" value={data.teamSize} icon="users" tint="blue" />
        <StatCard label="Active projects" value={data.activeProjects} icon="briefcase" />
        <StatCard label="Pending tasks" value={data.pendingTasks} icon="tasks" tint="warm" />
        <StatCard label="Completed tasks" value={data.completedTasks} icon="check" />
      </div>

      {/* Same panels the CEO gets, scoped to this department — including the
          sales pipeline, which only appears when the department has leads. */}
      <DashboardInsights data={data} />

      {/* The same attendance card the CEO reads, narrowed to this department
          by the server — who is in today is a supervisor's first question
          whatever level they sit at. */}
      <TeamWorkdayCard />

      <div className="section-head">
        <h2>Your team</h2>
        <Link to="/manager/employees">View all →</Link>
      </div>
      <div className="card">
        {data.team.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No employees in your department yet. Add your first team member from the Team page.
          </p>
        ) : (
          data.team.map((member) => (
            <div key={member.id} className="list-row">
              <div className="avatar sm">{initials(member.name)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="cell-main">{member.name}</div>
                <div className="cell-sub">{member.title ?? 'Team member'}</div>
              </div>
              <UserStatusChip status={member.status} />
            </div>
          ))
        )}
      </div>
    </>
  );
}
