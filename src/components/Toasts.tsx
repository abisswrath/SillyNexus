import { useCallback, useEffect, useRef, useState } from 'react';
import { WithLinks } from './common.tsx';

export type ToastKind = 'info' | 'error' | 'ok';
export interface ToastAction { label: string; run: () => void }
export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
  action?: ToastAction;
}

/** Time to notice the button, read it and reach it. */
const ACTION_MS = 12_000;

/** `push` and `dismiss` never change, the object does: depend on them, not on it. */
export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const timers = useRef(new Map<number, number>());
  const dismiss = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
    const h = timers.current.get(id);
    if (h) window.clearTimeout(h);
    timers.current.delete(id);
  }, []);
  const push = useCallback(
    (text: string, kind: ToastKind = 'info', action?: ToastAction): number => {
      const id = ++seq.current;
      setToasts((ts) => [...ts.slice(-3), { id, kind, text, action }]);
      timers.current.set(id, window.setTimeout(() => dismiss(id), Math.max(kind === 'error' ? 7000 : 3800, text.length * 70, action ? ACTION_MS : 0)));
      return id;
    },
    [dismiss],
  );
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((h) => window.clearTimeout(h));
  }, []);
  return { toasts, push, dismiss };
}

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast t-${t.kind}`}>
          <span><WithLinks text={t.text} /></span>
          {t.action && (
            <button type="button" className="ghost toast-act" onClick={() => { onDismiss(t.id); t.action?.run(); }}>{t.action.label}</button>
          )}
          <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => onDismiss(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
