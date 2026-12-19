import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createApiClient } from '../api/client';
import type { AuthUser } from '../types/api';

const TOKEN_STORAGE_KEY = 'ffs_dashboard_token';

export function useAuth() {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem(TOKEN_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<AuthUser | null>(null);
  const [initializing, setInitializing] = useState<boolean>(Boolean(token));

  const tokenRef = useRef(token);
  tokenRef.current = token;

  const clearSession = useCallback(() => {
    try {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // Ignore storage failures.
    }
    tokenRef.current = null;
    setToken(null);
    setUser(null);
  }, []);

  const configuredApiUrl = (
    import.meta as { env?: Record<string, string | undefined> }
  ).env?.VITE_API_URL?.trim();
  const baseUrl = configuredApiUrl ? `${configuredApiUrl.replace(/\/+$/, '')}/api/v1` : '/api/v1';

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl,
        getToken: () => tokenRef.current,
        onUnauthorized: clearSession,
      }),
    [baseUrl, clearSession],
  );

  useEffect(() => {
    if (!token) {
      setInitializing(false);
      return;
    }

    let cancelled = false;
    setInitializing(true);
    api
      .me()
      .then((res) => {
        if (!cancelled) {
          setUser(res.user);
        }
      })
      .catch(() => {
        if (!cancelled) {
          clearSession();
        }
      })
      .finally(() => {
        if (!cancelled) {
          setInitializing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [api, token, clearSession]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await api.login(email, password);
      try {
        localStorage.setItem(TOKEN_STORAGE_KEY, res.accessToken);
      } catch {
        // Ignore storage failures.
      }
      tokenRef.current = res.accessToken;
      setToken(res.accessToken);
      setUser(res.user);
    },
    [api],
  );

  const logout = useCallback(async () => {
    try {
      if (tokenRef.current) {
        await api.logout();
      }
    } catch {
      // Ignore network errors during logout; always clear local session.
    } finally {
      clearSession();
    }
  }, [api, clearSession]);

  return {
    api,
    user,
    token,
    initializing,
    isAuthenticated: Boolean(token && user),
    login,
    logout,
  };
}
