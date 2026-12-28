import { useCallback, useEffect, useRef, useState } from 'react';
import { WithLinks } from './common.tsx';

export type ToastKind = 'info' | 'error' | 'ok';
export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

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
    (text: string, kind: ToastKind = 'info') => {
      const id = ++seq.current;
      setToasts((ts) => [...ts.slice(-3), { id, kind, text }]);
      timers.current.set(id, window.setTimeout(() => dismiss(id), Math.max(kind === 'error' ? 7000 : 3800, text.length * 70)));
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
          <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => onDismiss(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
