import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { EmployeeDashboardDto, TeamLeadDashboardDto } from '@mariox/types';
import {
  ApiError,
  DashboardInsights,
  Avatar,
  ErrorState,
  LoadingBlock,
  PageHeader,
  StatCard,
  Tag,
  TaskStatusChip,
  TeamWorkdayCard,
  UserStatusChip,
  WorkSessionCard,
  api,
  useAuth,
} from '@mariox/ui';
import { firstName } from '@mariox/utils';

type Payload = EmployeeDashboardDto | TeamLeadDashboardDto;

/**
 * Personal dashboard: everything scoped to the signed-in user. Team leads get
 * the same cards plus a section for the people reporting to them — the server
 * decides which shape to send based on the session role.
 */
export function Dashboard() {
  const { user } = useAuth();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await api.get<Payload>('/dashboard');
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
        subtitle="Here is what is on your plate."
        chips={
          <>
            {data.department && (
              <span className="chip accent">{data.department.name} Department</span>
            )}
            <span className="chip">{data.kind === 'teamlead' ? 'Team Lead' : 'Employee'}</span>
          </>
        }
      />

      <WorkSessionCard onChanged={load} />

      <div className="grid-cards">
        <StatCard label="My projects" value={data.myProjects} icon="briefcase" tint="blue" />
        <StatCard label="My tasks" value={data.myTasks} icon="tasks" />
        <StatCard label="Pending" value={data.pendingTasks} icon="bell" tint="warm" />
        <StatCard label="Completed" value={data.completedTasks} icon="check" />
      </div>

      {/* The same panels every other role gets, narrowed to this person — or
          to their team when they lead one. This portal has no project detail
          route, so a risk row goes to the project list. */}
      <DashboardInsights
        data={data}
        projectHref={() => '/employee/projects'}
        hideTiles={data.kind === 'employee' ? ['unassignedTasks'] : []}
      />

      {/* A lead sees their own team's day, exactly as a manager sees their
          department's and the CEO the company's. A plain employee has no team
          to look at, and the route would refuse them anyway. */}
      {data.kind === 'teamlead' && <TeamWorkdayCard />}

      {data.kind === 'teamlead' && (
        <>
          <div className="section-head">
            <h2>My team</h2>
            <Link to="/employee/team">View all →</Link>
          </div>
          <div className="grid-cards">
            <StatCard label="Team members" value={data.teamSize} icon="users" tint="blue" />
            <StatCard
              label="Team pending"
              value={data.teamPendingTasks}
              icon="tasks"
              tint="warm"
            />
            <StatCard label="Team completed" value={data.teamCompletedTasks} icon="check" />
          </div>
          <div className="card">
            {data.team.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                Nobody reports to you yet. Your manager assigns team members from the Team
                page.
              </p>
            ) : (
              data.team.map((m) => (
                <div key={m.id} className="list-row">
                  <Avatar name={m.name} src={m.avatarUrl} size={34} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="cell-main">{m.name}</div>
                    <div className="cell-sub">{m.title ?? 'Team member'}</div>
                  </div>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {m.pendingTasks} open · {m.completedTasks} done
                  </span>
                  <UserStatusChip status={m.status} />
                </div>
              ))
            )}
          </div>
        </>
      )}

      <div className="section-head">
        <h2>Recent tasks</h2>
        <Link to="/employee/tasks">View all →</Link>
      </div>
      <div className="card">
        {data.recentTasks.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Nothing assigned to you yet. Tasks assigned by your manager will show up here.
          </p>
        ) : (
          data.recentTasks.map((task) => (
            <div key={task.id} className="list-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="cell-main">{task.title}</div>
                <div className="cell-sub">{task.projectName ?? task.departmentName}</div>
              </div>
              {task.projectName && <Tag>{task.projectName}</Tag>}
              <TaskStatusChip status={task.status} />
            </div>
          ))
        )}
      </div>
    </>
  );
}
