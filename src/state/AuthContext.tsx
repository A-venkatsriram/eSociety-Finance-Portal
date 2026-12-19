import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, ApiError } from '../lib/api';
import type { AuthUser } from '../types';

interface MeResponse {
  user: AuthUser;
  csrfToken: string | null;
  today: string;
}

interface LoginResponse {
  user: AuthUser;
  csrfToken: string;
  last_login_at: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  today: string;
  login: (username: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  clearSession: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [today, setToday] = useState<string>(() =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
  );

  const refresh = useCallback(async () => {
    try {
      const data = await api.get<MeResponse>('/auth/me');
      setUser(data.user);
      if (data.today) setToday(data.today);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setUser(null);
      }
      // Network errors keep the app usable in a signed-out state.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener('esociety:unauthorized', onUnauthorized);
    return () => window.removeEventListener('esociety:unauthorized', onUnauthorized);
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const data = await api.post<LoginResponse>('/auth/login', { username, password });
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Even if the network call fails, clear the local session.
    }
    setUser(null);
  }, []);

  const clearSession = useCallback(() => setUser(null), []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, today, login, logout, refresh, clearSession }),
    [user, loading, today, login, logout, refresh, clearSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
