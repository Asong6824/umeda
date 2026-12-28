import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Runs `onSignal` each time a parent-owned counter increases after this component mounted.
 *
 * Header actions (create, space-level tools) live in CreationPage while the dialogs they open
 * live in lazily mounted sub-views. Comparing against the value seen at mount keeps a remount
 * (switching sub-pages and back) from replaying an old click.
 */
export function useActionSignal(signal: number, onSignal: () => void): void {
  const lastSeenRef = useRef(signal);
  const callbackRef = useRef(onSignal);
  useLayoutEffect(() => {
    callbackRef.current = onSignal;
  });
  useEffect(() => {
    if (signal > lastSeenRef.current) {
      lastSeenRef.current = signal;
      callbackRef.current();
    }
  }, [signal]);
}
