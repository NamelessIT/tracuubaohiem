import { useCallback, useRef } from 'react';

// Returns a wrapper that makes any async action handler re-entrancy-safe: while
// one wrapped action is in flight, further invocations are ignored. This is a
// synchronous guard (ref-based) so it blocks spam clicks / rapid Enter even
// before React re-renders the disabled state. Wrap at the call site, e.g.
// `onSubmit={lock(handleSave)}` or `onClick={() => lock(handleDelete)(id)}`.
export function useActionLock() {
  const inFlight = useRef(false);
  return useCallback(
    (fn) =>
      async (...args) => {
        if (inFlight.current) return undefined;
        inFlight.current = true;
        try {
          return await fn(...args);
        } finally {
          inFlight.current = false;
        }
      },
    []
  );
}

// Returns [trigger, cancel] where trigger debounces fn by delay ms.
// fn is always called with the latest closure — no stale state issues.
// Call cancel() to discard a pending debounce (e.g. on explicit submit).
export function useDebouncedCallback(fn, delay) {
  const timer = useRef(null);
  const latestFn = useRef(fn);
  // Keep latestFn in sync with the latest closure on every render.
  latestFn.current = fn;

  const trigger = useCallback(
    (...args) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => latestFn.current(...args), delay);
    },
    [delay]
  );

  const cancel = useCallback(() => clearTimeout(timer.current), []);

  return [trigger, cancel];
}
