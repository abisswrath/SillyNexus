import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Markdown } from './Markdown.tsx';
import { wordBoundaries } from './stats.ts';
import type { CustomMenuTemplate } from '../core/menus.ts';

/** Smooth presentation of received text; partial network output is never a persisted turn. */
export function Narration({ text, from, dock, speed, onDone, onProgress, streaming = false, customMenus }: {
  text: string;
  from?: number;
  dock?: HTMLDivElement | null;
  speed: number;
  onDone: () => void;
  onProgress: () => void;
  streaming?: boolean;
  customMenus?: readonly CustomMenuTemplate[];
}) {
  const boundaries = useMemo(() => wordBoundaries(text, from ?? 0), [text, from]);
  const [shown, setShown] = useState(from === undefined ? text.length : from);
  const [skip, setSkip] = useState(false);
  const latest = useRef({ text, boundaries, streaming, onDone });
  latest.current = { text, boundaries, streaming, onDone };
  useEffect(() => {
    if (from === undefined) return;
    let cursor = from;
    let lastShown = from;
    let credits = 0;
    let previous = '';
    let last = performance.now();
    let frame = 0;
    setShown(from);
    const tick = (now: number) => {
      const current = latest.current;
      if (!current.text.startsWith(previous)) { cursor = from; credits = 0; }
      previous = current.text;
      // A frame timestamp can precede the effect's performance.now() baseline.
      credits += Math.max(0, Math.min(100, now - last)) * speed / 60_000;
      last = now;
      if (skip) cursor = current.text.length;
      else {
        // Boundaries are ascending: find the first one past the cursor instead of filtering every frame.
        const b = current.boundaries;
        let lo = 0;
        let hi = b.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (b[mid]! > cursor) hi = mid; else lo = mid + 1; }
        let end = b.length;
        // While streaming, a word that touches the end of the received text may still be growing.
        if (current.streaming && end > lo && b[end - 1]! >= current.text.length && !/\s$/.test(current.text)) end -= 1;
        const availableCount = end - lo;
        const count = Math.min(8, Math.floor(credits), availableCount);
        if (count) { cursor = b[lo + count - 1]!; credits -= count; }
        if (!availableCount) credits = 0;
      }
      if (cursor !== lastShown) {
        lastShown = cursor;
        setShown(cursor);
      }
      if (cursor >= current.text.length && !current.streaming) { current.onDone(); return; }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [from, speed, skip]);
  useEffect(onProgress, [shown, text, onProgress]);
  const visible = from === undefined || skip ? text : text.slice(0, Math.min(shown, text.length));
  const revealing = from !== undefined && !skip && (shown < text.length || streaming);
  return (
    <>
      <div className={`prose${revealing ? ' revealing' : ''}`} aria-busy={revealing}>
        {from === undefined
          ? <Markdown text={text} customMenus={customMenus} />
          : <Markdown text={visible} words from={skip ? Number.POSITIVE_INFINITY : from} partial={streaming || revealing} customMenus={customMenus} />}
      </div>
      {revealing && text.length > shown && dock && createPortal(
        <button type="button" className="ghost reveal-skip" onClick={() => { setSkip(true); setShown(text.length); if (!streaming) onDone(); }}>
          {streaming ? 'Show available text' : 'Show full reply'}
        </button>,
        dock,
      )}
    </>
  );
}
