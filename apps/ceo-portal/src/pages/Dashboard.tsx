import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { CeoDashboardDto } from '@mariox/types';
import {
  ApiError,
  ErrorState,
  LoadingBlock,
  PageHeader,
  Pagination,
  StatCard,
  TeamWorkdayCard,
  DashboardInsights,
  Icon,
  api,
  useAuth,
  usePagination,
} from '@mariox/ui';
import { firstName, formatHours } from '@mariox/utils';

/** Global dashboard: company-wide stats plus a per-department summary. */
export function Dashboard() {
  const { user } = useAuth();
  const [data, setData] = useState<CeoDashboardDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await api.get<CeoDashboardDto>('/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load the dashboard.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const deptPage = usePagination(data?.departments ?? [], 8);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data || !user) return <LoadingBlock />;

  const headcountOf = (d: CeoDashboardDto['departments'][number]) =>
    d.employeeCount + d.teamLeadCount + d.managerCount;
  const maxHeadcount = Math.max(1, ...data.departments.map(headcountOf));

  // Only departments that actually booked something — a list of zeroes says
  // nothing and pushes the ones that matter off the card.
  const deptHoursSorted = data.departments
    .filter((d) => d.hoursThisMonth > 0)
    .sort((a, b) => b.hoursThisMonth - a.hoursThisMonth);
  const maxDeptHours = Math.max(1, ...deptHoursSorted.map((d) => d.hoursThisMonth));

  return (
    <>
      <PageHeader
        title={`Welcome, ${firstName(user.name)}`}
        subtitle="Company-wide overview across every department."
        chips={
          <>
            <span className="chip accent">Super Admin</span>
            <span className="chip">All Departments</span>
          </>
        }
      />

      <div className="grid-cards">
        <StatCard label="Total employees" value={data.totalEmployees} icon="users" tint="blue" />
        <StatCard label="Total managers" value={data.totalManagers} icon="user" />
        <StatCard label="Team leads" value={data.totalTeamLeads} icon="shield" />
        <StatCard label="Departments" value={data.totalDepartments} icon="building" />
        <StatCard label="Active projects" value={data.activeProjects} icon="briefcase" tint="blue" />
        <StatCard label="Pending tasks" value={data.pendingTasks} icon="tasks" tint="warm" />
      </div>

      <DashboardInsights data={data} />

      <div className="card">
          <div className="card-title">
            <span className="row" style={{ gap: 8 }}>
              <Icon name="chart" size={17} /> Hours by department
            </span>
          </div>
          {deptHoursSorted.length === 0 ? (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Nothing booked this month yet.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {deptHoursSorted.map((d) => (
                <div key={d.id}>
                  <div className="row spread" style={{ marginBottom: 4 }}>
                    <span style={{ fontSize: 13 }}>{d.name}</span>
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                      {formatHours(d.hoursThisMonth)}h
                    </span>
                  </div>
                  <div className="progress">
                    <span
                      style={{
                        width: `${Math.round((d.hoursThisMonth / maxDeptHours) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
      </div>

      <TeamWorkdayCard />

      <div className="section-head">
        <h2>Departments</h2>
        <Link to="/ceo/employees">Manage in Team →</Link>
      </div>
      <div className="card" style={{ padding: 0 }}>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Department</th>
                <th style={{ width: '28%' }}>Headcount</th>
                <th>Managers</th>
                <th>Team leads</th>
                <th>Employees</th>
                <th>Projects</th>
                <th>Pending tasks</th>
              </tr>
            </thead>
            <tbody>
              {deptPage.pageItems.map((d) => {
                const headcount = headcountOf(d);
                return (
                  <tr key={d.id}>
                    <td className="cell-main">{d.name}</td>
                    <td>
                      <div
                        className="meter"
                        title={`${headcount} member${headcount === 1 ? '' : 's'}`}
                      >
                        <span style={{ width: `${(headcount / maxHeadcount) * 100}%` }} />
                      </div>
                    </td>
                    <td>{d.managerCount}</td>
                    <td>{d.teamLeadCount}</td>
                    <td>{d.employeeCount}</td>
                    <td>{d.projectCount}</td>
                    <td>{d.pendingTaskCount}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pagination
          page={deptPage.page}
          pageSize={deptPage.pageSize}
          total={deptPage.total}
          onPage={deptPage.setPage}
          noun="departments"
        />
      </div>
    </>
  );
}
