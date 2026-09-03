import { Navigate, Route, Routes } from 'react-router-dom';
import {
  AppShell,
  AuditLogsPage,
  FollowUpsPage,
  LoginPage,
  AnnouncementsPage,
  ProfilePage,
  ProjectDetailsPage,
  ProjectsPage,
  RequireAuth,
  SalesPipelinePage,
  SalesTrackerPage,
  TasksPage,
  TeamPage,
  WorkReportPage,
  type NavEntry,
} from '@mariox/ui';
import { Dashboard } from './pages/Dashboard';

const NAV: NavEntry[] = [
  { to: '/ceo', label: 'Dashboard', icon: 'dashboard', end: true },

  {
    to: '/ceo/sales',
    label: 'Sales',
    icon: 'trending',
    children: [
      { to: '/ceo/sales', label: 'Sales Pipeline', end: true },
      { to: '/ceo/sales/follow-ups', label: 'Follow-up' },
      { to: '/ceo/sales/tracker', label: 'Sales Tracker' },
    ],
  },

  { to: '/ceo/managers', label: 'Managers', icon: 'user' },
  { to: '/ceo/super-admins', label: 'Super Admins', icon: 'shield' },
  { to: '/ceo/projects', label: 'Projects', icon: 'briefcase' },
  { to: '/ceo/tasks', label: 'Tasks', icon: 'tasks' },
  { to: '/ceo/employees', label: 'Teams', icon: 'users' },
  { to: '/ceo/reports', label: 'Reports', icon: 'chart' },
  { to: '/ceo/announcements', label: 'Announcements', icon: 'bell' },
  { to: '/ceo/audit-logs', label: 'Audit Logs', icon: 'shield' },
  { to: '/ceo/profile', label: 'My Profile', icon: 'user' },
];

export function App() {
  return (
    <Routes>
      <Route path="/ceo/login" element={<LoginPage />} />

      <Route
        path="/ceo"
        element={
          <RequireAuth>
            <AppShell nav={NAV} />
          </RequireAuth>
        }
      >
        <Route index element={<Dashboard />} />

        <Route path="sales" element={<SalesPipelinePage />} />
        <Route path="sales/follow-ups" element={<FollowUpsPage />} />
        <Route path="sales/tracker" element={<SalesTrackerPage />} />

        <Route
          path="departments"
          element={<Navigate to="/ceo/employees" replace />}
        />

        <Route
          path="managers"
          element={
            <TeamPage
              mode="ceo"
              fixedRole="MANAGER"
              title="Managers"
              subtitle="Department managers across the company."
            />
          }
        />

        {/* Its own page rather than a role in the Teams form: a super admin
            has no department and no reporting line, so every column and
            filter that page is built around means nothing for them. */}
        <Route
          path="super-admins"
          element={
            <TeamPage
              mode="ceo"
              fixedRole="SUPER_ADMIN"
              title="Super Admins"
              subtitle="Full access to every department. They belong to none."
            />
          }
        />

        <Route path="employees" element={<TeamPage mode="ceo" />} />

        <Route path="projects" element={<ProjectsPage />} />

        <Route
          path="projects/:id"
          element={<ProjectDetailsPage />}
        />

        <Route path="tasks" element={<TasksPage />} />

        <Route path="reports" element={<WorkReportPage />} />

        <Route path="audit-logs" element={<AuditLogsPage />} />

        <Route path="announcements" element={<AnnouncementsPage />} />
        <Route path="profile" element={<ProfilePage />} />
      </Route>

      <Route path="*" element={<Navigate to="/ceo" replace />} />
    </Routes>
  );
}
