import { useMemo } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import {
  AppShell,
  FollowUpsPage,
  LoginPage,
  MyWorkPage,
  PlaceholderPage,
  ProfilePage,
  ProjectDetailsPage,
  ProjectsPage,
  RequireAuth,
  SalesPipelinePage,
  SalesTrackerPage,
  TasksPage,
  TeamPage,
  WorkReportPage,
  useAuth,
  type NavEntry,
  isSalesDepartment,
} from '@mariox/ui';
import { Dashboard } from './pages/Dashboard';

export function App() {
  const { user } = useAuth();
  // The Sales module only surfaces for the Sales department (the backend
  // scopes lead data regardless of navigation).
  const nav = useMemo<NavEntry[]>(() => {
    const isSales = isSalesDepartment(user);
    const items: NavEntry[] = [{ to: '/manager', label: 'Dashboard', icon: 'dashboard', end: true }];
    if (isSales) {
      items.push({
        to: '/manager/sales',
        label: 'Sales',
        icon: 'trending',
        children: [
          { to: '/manager/sales', label: 'Sales Pipeline', end: true },
          { to: '/manager/sales/follow-ups', label: 'Follow-up' },
          { to: '/manager/sales/tracker', label: 'Sales Tracker' },
        ],
      });
    } else {
      // Projects/tasks are delivery-side — the Sales team lives in the pipeline.
      items.push(
        { to: '/manager/projects', label: 'Projects', icon: 'briefcase' },
        { to: '/manager/tasks', label: 'Tasks', icon: 'tasks' },
      );
    }
    items.push(
      { to: '/manager/employees', label: 'Teams', icon: 'users' },
      { to: '/manager/my-work', label: 'My Work', icon: 'clock' },
      { to: '/manager/reports', label: 'Reports', icon: 'chart' },
      { to: '/manager/profile', label: 'My Profile', icon: 'user' },
      { to: '/manager/settings', label: 'Settings', icon: 'settings' },
    );
    return items;
  }, [user]);

  return (
    <Routes>
      <Route path="/manager/login" element={<LoginPage />} />
      <Route
        path="/manager"
        element={
          <RequireAuth>
            <AppShell nav={nav} />
          </RequireAuth>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="sales" element={<SalesPipelinePage />} />
        <Route path="sales/follow-ups" element={<FollowUpsPage />} />
        <Route path="sales/tracker" element={<SalesTrackerPage />} />
        <Route path="department" element={<Navigate to="/manager/employees" replace />} />
        <Route
          path="employees"
          element={
            <TeamPage
              mode="manager"
              title="Team"
              subtitle="Manage the members of your department."
            />
          }
        />
        <Route path="projects" element={<ProjectsPage showDepartment={false} />} />
        <Route path="projects/:id" element={<ProjectDetailsPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route
          path="reports"
          element={<WorkReportPage />}
        />
        <Route path="my-work" element={<MyWorkPage />} />
        <Route path="profile" element={<ProfilePage />} />

        <Route
          path="settings"
          element={
            <PlaceholderPage
              title="Settings"
              icon="settings"
              description="Personal and department settings arrive in a later phase."
            />
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/manager" replace />} />
    </Routes>
  );
}
