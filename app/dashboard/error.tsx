'use client';

import React, { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { AlertCircle, RefreshCw, LayoutDashboard } from 'lucide-react';

const CHUNK_RELOAD_STORAGE_KEY = 'unool:dashboard-chunk-reload';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadError(error: Error | null | undefined): boolean {
  if (!error) return false;
  const text = `${error.name || ''} ${error.message || ''}`.toLowerCase();
  return (
    text.includes('failed to fetch dynamically imported module') ||
    text.includes('importing a module script failed') ||
    text.includes('error loading dynamically imported module') ||
    text.includes('chunkloaderror') ||
    text.includes('loading chunk') ||
    text.includes('loading css chunk')
  );
}

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const chunkError = isChunkLoadError(error);

  useEffect(() => {
    console.error('[Dashboard Error]', error);
    if (!chunkError || typeof window === 'undefined') return;

    try {
      const lastAttemptRaw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
      const lastAttempt = lastAttemptRaw ? Number(lastAttemptRaw) : 0;
      const now = Date.now();
      if (!lastAttempt || Number.isNaN(lastAttempt) || now - lastAttempt > CHUNK_RELOAD_COOLDOWN_MS) {
        window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  }, [error, chunkError]);

  const handleRetry = () => {
    if (chunkError && typeof window !== 'undefined') {
      try {
        window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(Date.now()));
      } catch {
        // Ignore storage errors and reload anyway
      }
      window.location.reload();
      return;
    }
    reset();
  };

  return (
    <div className="flex-1 flex items-center justify-center p-8">
      <div className="max-w-md w-full text-center space-y-6">
        <div className="mx-auto h-16 w-16 rounded-full bg-red-100 flex items-center justify-center">
          <AlertCircle className="h-8 w-8 text-red-600" />
        </div>
        <h2 className="text-xl font-bold text-gray-900">Dashboard error</h2>
        <p className="text-gray-500 text-sm">
          {chunkError
            ? 'A new update was just deployed or a page module failed to load. Reload the page to get the latest version.'
            : error.message || 'Something went wrong loading this page.'}
        </p>
        <div className="flex gap-3 justify-center">
          <Button onClick={handleRetry} size="sm">
            <RefreshCw className="h-4 w-4 mr-2" />
            {chunkError ? 'Reload Page' : 'Retry'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              window.location.href = '/dashboard';
            }}
          >
            <LayoutDashboard className="h-4 w-4 mr-2" />
            Dashboard Home
          </Button>
        </div>
      </div>
    </div>
  );
}
