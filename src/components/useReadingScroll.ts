import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** One follow animation, retargeted as words arrive. Direct user navigation always wins. */
export function useReadingScroll(ref: RefObject<HTMLDivElement | null>, enabled: boolean, reduced: boolean) {
  const following = useRef(true);
  /** Still frames left before a story that was just opened counts as shown. */
  const landing = useRef(0);
  const frame = useRef<number | null>(null);
  const lastTime = useRef(0);
  const touchY = useRef<number | null>(null);
  const options = useRef({ enabled, reduced });
  options.current = { enabled, reduced };
  const stop = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  /** Turns take their real height as they come near the screen. Someone reading back must not see the text move for that. */
  const follow = useCallback((on: boolean) => {
    following.current = on;
    if (!on) landing.current = 0;
    ref.current?.style.setProperty('overflow-anchor', on ? 'none' : 'auto');
  }, [ref]);
  const pause = useCallback(() => { follow(false); stop(); }, [follow, stop]);
  const request = useCallback(() => {
    if (!following.current || !(options.current.enabled || landing.current) || frame.current !== null || !ref.current) return;
    lastTime.current = performance.now();
    const tick = (now: number) => {
      const el = ref.current;
      if (!el || !following.current || !(options.current.enabled || landing.current)) { frame.current = null; return; }
      const distance = Math.max(0, el.scrollHeight - el.clientHeight) - el.scrollTop;
      const elapsed = Math.min(64, Math.max(1, now - lastTime.current));
      lastTime.current = now;
      if (landing.current) {
        const top = el.scrollTop;
        el.scrollTop += distance;
        if (el.scrollTop === top) landing.current--;
        frame.current = requestAnimationFrame(tick);
        return;
      }
      if (options.current.reduced || Math.abs(distance) < 1) {
        el.scrollTop += distance;
        frame.current = null;
        return;
      }
      // At least one pixel: the browser rounds smaller steps away, and the animation would never reach the end.
      const before = el.scrollTop;
      const step = distance * (1 - Math.exp(-elapsed / 100));
      el.scrollTop += Math.abs(step) < 1 ? Math.sign(distance) : step;
      if (el.scrollTop === before) {
        frame.current = null;
        return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }, [ref]);
  const resume = useCallback(() => { follow(true); request(); }, [follow, request]);
  /** Shows the end of a story at once, instead of running through all of it. */
  const open = useCallback(() => {
    follow(true);
    landing.current = 3;
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
    request();
  }, [follow, ref, request]);
  useEffect(() => {
    if (!enabled) stop();
    return stop;
  }, [enabled, stop]);
  return {
    request, resume, open, pause,
    handlers: {
      onScroll: () => {
        const el = ref.current;
        if (el && frame.current === null) follow(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
      },
      onWheel: (event: React.WheelEvent) => { if (event.deltaY < 0) pause(); },
      onTouchStart: (event: React.TouchEvent) => { touchY.current = event.touches[0]?.clientY ?? null; },
      onTouchMove: (event: React.TouchEvent) => {
        const y = event.touches[0]?.clientY;
        if (y !== undefined && touchY.current !== null && y > touchY.current + 2) pause();
        touchY.current = y ?? null;
      },
      onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
        const el = event.currentTarget;
        if (event.clientX - el.getBoundingClientRect().left >= el.clientWidth) pause();
      },
      onKeyDown: (event: React.KeyboardEvent) => {
        if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) pause();
      },
    },
  };
}
