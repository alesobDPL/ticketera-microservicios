'use client';

import { useEffect, useRef, useState } from 'react';

type PollingOptions = { intervalMs: number; enabled: boolean };

export function usePolling(fn: () => void | Promise<void>, { intervalMs, enabled }: PollingOptions) {
  const callback = useRef(fn);
  const [failures, setFailures] = useState(0);

  useEffect(() => { callback.current = fn; }, [fn]);

  useEffect(() => {
    if (!enabled) return;

    let interval: number | undefined;
    let stopped = false;
    let pending = false;
    let pollOnReturn = false;

    async function poll() {
      if (stopped || document.hidden || pending) return;
      pending = true;
      try {
        await callback.current();
        if (!stopped) setFailures(0);
      } catch {
        if (!stopped) setFailures((count) => count + 1);
      } finally {
        pending = false;
        if (pollOnReturn) {
          pollOnReturn = false;
          void poll();
        }
      }
    }

    function startInterval() {
      if (!document.hidden) interval = window.setInterval(poll, intervalMs);
    }

    function onVisibilityChange() {
      window.clearInterval(interval);
      if (document.hidden) return;
      if (pending) pollOnReturn = true;
      else void poll();
      startInterval();
    }

    startInterval();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopped = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, intervalMs]);

  return { failures: enabled ? failures : 0 };
}
