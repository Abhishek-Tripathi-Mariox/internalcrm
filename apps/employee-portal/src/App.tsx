import { useMemo } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import {
  AppShell,
  FollowUpsPage,
  LoginPage,
  MyProjectsPage,
  MyTasksPage,
  MyWorkPage,
  MyTeamPage,
  PlaceholderPage,
  ProfilePage,
  RequireAuth,
  SalesPipelinePage,
  SalesTrackerPage,
  useAuth,
  type NavEntry,
  isSalesDepartment,
} from '@mariox/ui';
import { Dashboard } from './pages/Dashboard';

export function App() {
  const { user } = useAuth();
  // Sales employees live in the pipeline — projects/tasks are delivery-side
  // (Tech etc.), so Sales sees only Sales.
  const isSales = isSalesDepartment(user);
  // Team leads live in this portal too: same self-service screens, plus a
  // read-only view of the people reporting to them.
  const isTeamLead = user?.role === 'TEAM_LEAD';
  const nav = useMemo<NavEntry[]>(() => {
    const items: NavEntry[] = [
      { to: '/employee', label: 'Dashboard', icon: 'dashboard', end: true },
    ];
    if (isSales) {
      items.push({
        to: '/employee/sales',
        label: 'Sales',
        icon: 'trending',
        children: [
          { to: '/employee/sales', label: 'Sales Pipeline', end: true },
          { to: '/employee/sales/follow-ups', label: 'Follow-up' },
          { to: '/employee/sales/tracker', label: 'Sales Tracker' },
        ],
      });
    } else {
      items.push(
        { to: '/employee/projects', label: 'My Projects', icon: 'briefcase' },
        { to: '/employee/tasks', label: 'My Tasks', icon: 'tasks' },
      );
    }
    if (isTeamLead) {
      items.push({ to: '/employee/team', label: 'My Team', icon: 'users' });
    }
    items.push(
      { to: '/employee/my-work', label: 'My Work', icon: 'clock' },
      { to: '/employee/profile', label: 'My Profile', icon: 'user' },
      { to: '/employee/settings', label: 'Settings', icon: 'settings' },
    );
    return items;
  }, [isSales, isTeamLead]);

  return (
    <Routes>
      <Route path="/employee/login" element={<LoginPage />} />
      <Route
        path="/employee"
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
        <Route path="department" element={<Navigate to="/employee" replace />} />
        <Route path="projects" element={<MyProjectsPage />} />
        <Route path="tasks" element={<MyTasksPage />} />
        <Route path="team" element={<MyTeamPage />} />
        <Route path="my-work" element={<MyWorkPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route
          path="settings"
          element={
            <PlaceholderPage
              title="Settings"
              icon="settings"
              description="Notification preferences and personal settings arrive in a later phase. Your password can be changed from Profile."
            />
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/employee" replace />} />
    </Routes>
  );
}
