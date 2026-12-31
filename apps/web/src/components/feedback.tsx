'use client';

import React from 'react';
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react';
import { ApiError } from '@/lib/api';

export function ErrorBanner({
  error,
  onRetry,
}: {
  error: Error | ApiError;
  onRetry?: () => void;
}) {
  const isForbidden = error instanceof ApiError && (error.status === 401 || error.status === 403);
  const statusLabel = error instanceof ApiError ? `HTTP ${error.status}` : 'Error';

  return (
    <div
      role="alert"
      className="bg-danger-container border border-danger/30 rounded-md p-4 flex items-start justify-between gap-4"
    >
      <div className="flex items-start gap-3">
        {isForbidden ? (
          <Lock className="w-5 h-5 text-danger shrink-0 mt-0.5" aria-hidden="true" />
        ) : (
          <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" aria-hidden="true" />
        )}
        <div>
          <p className="text-[14px] font-semibold text-on-danger-container">
            {isForbidden ? `Access Denied (${statusLabel})` : `Unable to load data (${statusLabel})`}
          </p>
          <p className="text-[13px] text-on-danger-container/90 mt-0.5">{error.message}</p>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-surface text-on-surface border border-border neu-btn-tactile text-[12px] font-medium hover:bg-surface-hover shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Retry
        </button>
      )}
    </div>
  );
}

export function CardSkeleton({ className = '' }: { className?: string }) {
  return (
    <div
      className={`animate-pulse bg-surface border border-border rounded-md p-5 neu-raised ${className}`}
      aria-hidden="true"
    >
      <div className="h-3.5 w-28 bg-surface-recessed rounded-sm" />
      <div className="h-10 w-24 bg-surface-recessed rounded-sm mt-3" />
      <div className="h-3 w-36 bg-surface-recessed rounded-sm mt-3" />
    </div>
  );
}
