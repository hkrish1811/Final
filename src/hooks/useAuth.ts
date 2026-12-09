import { useCallback, useEffect, useState } from 'react';
import type { Role, SessionUser } from '../../shared/types/auth.ts';
import { apiClient } from '../services/api-client.ts';

export interface AuthState {
  user: SessionUser | null;
  personas: SessionUser[];
  loading: boolean;
  switching: boolean;
  error: string | null;
  switchRole: (role: Role) => Promise<void>;
}

export function useAuth(): AuthState {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [personas, setPersonas] = useState<SessionUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiClient
      .getSession()
      .then((res) => {
        if (!active) return;
        setUser(res.user);
        setPersonas(res.personas);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to initialize operator session');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const switchRole = useCallback(async (role: Role) => {
    setSwitching(true);
    setError(null);
    try {
      const res = await apiClient.switchRole(role);
      setUser(res.user);
      setPersonas(res.personas);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Role switch failed');
    } finally {
      setSwitching(false);
    }
  }, []);

  return { user, personas, loading, switching, error, switchRole };
}
