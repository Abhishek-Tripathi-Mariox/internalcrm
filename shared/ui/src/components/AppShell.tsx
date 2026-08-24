import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { roleLabel } from '../../../utils/src/index';
import { useAuth, usePortal } from '../auth';
import { Icon, type IconName } from '../icons';
import { Avatar } from './Avatar';
import { BroadcastOverlay } from './BroadcastOverlay';
import { FollowUpReminders } from './FollowUpReminders';
import { GlobalSearch } from './GlobalSearch';
import { NotificationBell } from './NotificationBell';

export interface NavChild {
  to: string;
  label: string;
  end?: boolean;
}

export interface NavEntry {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
  /** Renders an expandable group (e.g. Sales → Sales Pipeline, Follow-up). */
  children?: NavChild[];
}

/** Expandable nav group: parent toggles, children are indented pill links. */
function NavGroup({ entry, onNavigate }: { entry: NavEntry; onNavigate: () => void }) {
  const location = useLocation();
  const childActive = (entry.children ?? []).some((c) =>
    c.end ? location.pathname === c.to : location.pathname.startsWith(c.to),
  );
  const [open, setOpen] = useState(childActive);

  useEffect(() => {
    if (childActive) setOpen(true);
  }, [childActive]);

  return (
    <div className="nav-group">
      <button
        type="button"
        className="nav-item nav-parent"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <Icon name={entry.icon} />
        <span style={{ flex: 1, textAlign: 'left' }}>{entry.label}</span>
        <span className={`nav-chevron${open ? ' open' : ''}`}>
          <Icon name="chevron-right" size={15} />
        </span>
      </button>
      {open && (
        <div className="nav-children">
          {entry.children!.map((c) => (
            <NavLink
              key={c.to}
              to={c.to}
              end={c.end}
              className={({ isActive }) => `nav-child${isActive ? ' active' : ''}`}
              onClick={onNavigate}
            >
              {c.label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * MarioX OS shell: white sidebar (brand, nav, user card), topbar with global
 * search and notifications, content column capped at 1440px.
 */
export function AppShell({ nav }: { nav: NavEntry[] }) {
  const { user, logout } = useAuth();
  const { label, basePath } = usePortal();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  if (!user) return null;

  const handleLogout = async () => {
    await logout();
    navigate(`${basePath}/login`, { replace: true });
  };

  return (
    <div className="app-shell">
      <FollowUpReminders />
      {/* Sits above everything, including drawers — it is meant to stop work. */}
      <BroadcastOverlay />
      {sidebarOpen && (
        <div className="sidebar-overlay visible" onClick={() => setSidebarOpen(false)} />
      )}
      <aside className={`sidebar${sidebarOpen ? ' open' : ''}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">
            <Icon name="cube" size={20} />
          </div>
          <span className="brand-name">MarioX OS</span>
        </div>
        <div className="portal-tag">{label}</div>
        <nav className="sidebar-nav">
          {nav.map((item) =>
            item.children ? (
              <NavGroup key={item.to} entry={item} onNavigate={() => setSidebarOpen(false)} />
            ) : (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
                onClick={() => setSidebarOpen(false)}
              >
                <Icon name={item.icon} />
                {item.label}
              </NavLink>
            ),
          )}
        </nav>
        <div className="sidebar-footer">
          <div className="sidebar-user-card">
            <Avatar name={user.name} src={user.avatarUrl} size={38} />
            <div className="sidebar-user">
              <div className="name">{user.name}</div>
              <div className="meta">{roleLabel(user.role)}</div>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={handleLogout}
              aria-label="Log out"
              title="Log out"
            >
              <Icon name="logout" size={18} />
            </button>
          </div>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <button
            type="button"
            className="icon-btn hamburger"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open menu"
          >
            <Icon name="menu" />
          </button>
          <GlobalSearch />
          <div className="topbar-right">
            <NotificationBell />
            <div className="topbar-divider" />
            <button
              type="button"
              className="topbar-user topbar-user-link"
              onClick={() => navigate(`${basePath}/profile`)}
              title="My Profile"
            >
              <div className="who">
                <div className="name">{user.name}</div>
                <div className="role">{roleLabel(user.role)}</div>
              </div>
              <Avatar name={user.name} src={user.avatarUrl} size={32} />
            </button>
          </div>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
