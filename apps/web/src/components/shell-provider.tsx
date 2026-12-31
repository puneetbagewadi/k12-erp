'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ShellContext } from '@k12-erp/contracts';
import { ApiError, fetchShellContext, type ApiAuthContext } from '@/lib/api';

interface ShellState {
  context: ShellContext | null;
  auth: ApiAuthContext;
  activeCampusId: string | null;
  activeAcademicYearId: string | null;
  searchQuery: string;
  loading: boolean;
  error: ApiError | Error | null;
  setActiveCampusId: (campusId: string | null) => void;
  setActiveAcademicYearId: (ayId: string | null) => void;
  setSearchQuery: (q: string) => void;
  reloadContext: () => Promise<void>;
}

const ShellReactContext = createContext<ShellState | null>(null);

export function ShellProvider({ children }: { children: React.ReactNode }) {
  const [context, setContext] = useState<ShellContext | null>(null);
  const [activeCampusId, setActiveCampusId] = useState<string | null>(null);
  const [activeAcademicYearId, setActiveAcademicYearId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [tenantId, setTenantId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setToken(window.localStorage.getItem('k12_access_token'));
    setTenantId(
      window.localStorage.getItem('k12_tenant_id') ??
        process.env.NEXT_PUBLIC_DEFAULT_TENANT_ID ??
        null,
    );
  }, []);

  const auth: ApiAuthContext = useMemo(
    () => ({
      token,
      tenantId,
      campusId: activeCampusId,
    }),
    [token, tenantId, activeCampusId],
  );

  const reloadContext = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchShellContext({
        token,
        tenantId,
        campusId: activeCampusId,
      });
      setContext(data);
      setActiveAcademicYearId((prev) => prev ?? data.activeAcademicYearId);
    } catch (err) {
      setContext(null);
      setError(err instanceof Error ? err : new Error('Failed to load workspace context'));
    } finally {
      setLoading(false);
    }
  }, [token, tenantId, activeCampusId]);

  useEffect(() => {
    void reloadContext();
  }, [reloadContext]);

  const value = useMemo<ShellState>(
    () => ({
      context,
      auth,
      activeCampusId,
      activeAcademicYearId,
      searchQuery,
      loading,
      error,
      setActiveCampusId,
      setActiveAcademicYearId,
      setSearchQuery,
      reloadContext,
    }),
    [
      context,
      auth,
      activeCampusId,
      activeAcademicYearId,
      searchQuery,
      loading,
      error,
      reloadContext,
    ],
  );

  return <ShellReactContext.Provider value={value}>{children}</ShellReactContext.Provider>;
}

export function useShell(): ShellState {
  const ctx = useContext(ShellReactContext);
  if (!ctx) throw new Error('useShell must be used inside ShellProvider');
  return ctx;
}
