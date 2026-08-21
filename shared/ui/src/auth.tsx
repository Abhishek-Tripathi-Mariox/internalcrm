import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { PORTAL_ROLES, type Portal, type Role, type UserDto } from '../../types/src/index';
import { api } from './api';
import { FullPageLoader } from './components/States';

export interface PortalConfig {
  portal: Portal;
  basePath: string;
  label: string;
  tagline: string;
  /** Roles this portal serves — the employee portal hosts team leads too. */
  requiredRoles: Role[];
  /** Development login hint shown on the login card. */
  devCredential: string;
}

interface AuthState {
  user: UserDto | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  setUser: (user: UserDto) => void;
}

const PortalContext = createContext<PortalConfig | null>(null);
const AuthContext = createContext<AuthState | null>(null);

export function makePortalConfig(
  portal: Portal,
  label: string,
  tagline: string,
  devCredential: string,
): PortalConfig {
  return {
    portal,
    basePath: `/${portal}`,
    label,
    tagline,
    requiredRoles: PORTAL_ROLES[portal],
    devCredential,
  };
}

export function AuthProvider({
  config,
  children,
}: {
  config: PortalConfig;
  children: ReactNode;
}) {
  const [user, setUserState] = useState<UserDto | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await api.get<{ user: UserDto }>('/auth/me');
      // A valid session for a different role does not grant access to this
      // portal (the backend enforces this on every API call as well).
      setUserState(config.requiredRoles.includes(res.user.role) ? res.user : null);
    } catch {
      setUserState(null);
    }
  }, [config.requiredRoles]);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await api.post<{ user: UserDto }>('/auth/login', {
        email,
        password,
        portal: config.portal,
      });
      setUserState(res.user);
    },
    [config.portal],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Session may already be gone; clearing local state is what matters.
    }
    setUserState(null);
  }, []);

  const value = useMemo<AuthState>(
    () => ({ user, loading, login, logout, refresh, setUser: setUserState }),
    [user, loading, login, logout, refresh],
  );

  return (
    <PortalContext.Provider value={config}>
      <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
    </PortalContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function usePortal(): PortalConfig {
  const ctx = useContext(PortalContext);
  if (!ctx) throw new Error('usePortal must be used inside AuthProvider');
  return ctx;
}

/** Route guard: unauthenticated users are sent to this portal's login page. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const { basePath } = usePortal();
  const location = useLocation();

  if (loading) return <FullPageLoader />;
  if (!user) {
    return <Navigate to={`${basePath}/login`} replace state={{ from: location.pathname }} />;
  }
  return <>{children}</>;
}
