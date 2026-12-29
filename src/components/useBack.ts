import { useEffect, useRef } from 'react';
import { createBackStack, type BackLayer } from '../core/backStack.ts';

let stack: ReturnType<typeof createBackStack> | undefined;

/**
 * While `active`, the phone's Back button (or the browser's) calls `close` instead of leaving the app. What opened last closes
 * first; `below` is for the screen that everything else opens over. If `close` answers `false`, it stays open.
 */
export function useBack(active: boolean, close: BackLayer['close'], { below, state }: { below?: boolean; state?: BackLayer['state'] } = {}): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    // Created with the first screen, so what a reload left in the history goes before anything opens.
    stack ??= createBackStack(window);
    return active ? stack.add({ close: () => latest.current(), state }, below) : undefined;
  }, [active]);
}
