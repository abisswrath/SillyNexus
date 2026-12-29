import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { ReactNode } from 'react';
import { mediaSinkEpoch, mediaUrl, subscribeMediaSink } from '../core/media.ts';
import { putUploadedImage } from '../core/imageOptimize.ts';
import { Icon } from './icons.tsx';
import { useBack } from './useBack.ts';

/** A message whose OpenCode links can be pressed: they are where a limit, a payment or a permission is settled. */
export const WithLinks = ({ text }: { text: string }) => <>{text.split(/(https:\/\/opencode\.ai\/[^\s]*[^\s.,;:)])/).map((part, i) =>
  (i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part))}</>;

/** Resolves a local media id to an object URL (null while loading, or when missing). */
export function useMediaUrl(id: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const epoch = useSyncExternalStore(subscribeMediaSink, mediaSinkEpoch);
  useEffect(() => {
    let live = true;
    if (!id) {
      setUrl(null);
      return;
    }
    void mediaUrl(id).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [id, epoch]);
  return url;
}

export function Thumb({ id, alt, className }: { id: string | undefined; alt: string; className?: string }) {
  const url = useMediaUrl(id);
  return url ? <img className={className ?? 'thumb'} src={url} alt={alt} /> : <span className={`${className ?? 'thumb'} empty-thumb`} aria-hidden="true" />;
}

/** A button that picks an image, validates it and stores it locally. */
export function UploadButton({ label, onStored }: { label: string; onStored: (id: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <span className="upload">
      <button type="button" className="ghost small-btn" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? 'Saving…' : label}
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setBusy(true);
          const r = await putUploadedImage(f);
          setBusy(false);
          if (r.ok) {
            setErr(null);
            onStored(r.id);
          } else setErr(r.reason);
        }}
      />
      {err && <span className="warn inline-warn" role="alert">{err}</span>}
    </span>
  );
}

/** Roving focus for tablists, including Up/Down for a vertical rail. */
export function handleTablistKeyDown<T extends string>(
  e: React.KeyboardEvent,
  ids: readonly T[],
  current: T,
  onSelect: (id: T) => void,
): void {
  const idx = ids.indexOf(current);
  if (idx < 0) return;
  let nextIdx = -1;
  const list = e.currentTarget.closest('[role="tablist"]');
  const vertical = list?.getAttribute('aria-orientation') === 'vertical';
  if (e.key === 'ArrowRight' || (vertical && e.key === 'ArrowDown')) nextIdx = (idx + 1) % ids.length;
  else if (e.key === 'ArrowLeft' || (vertical && e.key === 'ArrowUp')) nextIdx = (idx - 1 + ids.length) % ids.length;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = ids.length - 1;
  if (nextIdx < 0) return;
  e.preventDefault();
  onSelect(ids[nextIdx]!);
  const tabs = list ? [...list.querySelectorAll<HTMLElement>('[role="tab"]')] : [];
  tabs[nextIdx]?.focus();
}

/**
 * Shared modal focus containment: moves focus into `ref`, traps Tab/Shift+Tab inside
 * visible focusable controls, closes on Escape or Back, and restores focus to the trigger on unmount.
 */
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void,
): void {
  const close = useRef(onClose);
  close.current = onClose;
  useBack(active, onClose);
  useEffect(() => {
    if (!active) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close.current();
        return;
      }
      if (e.key === 'Tab' && ref.current) {
        // Animated <details> can keep an offsetParent for controls that cannot receive Tab.
        const nodes = [...ref.current.querySelectorAll<HTMLElement>('button, input, textarea, select, summary, a[href], [tabindex]')]
          .filter((node) => node.tabIndex >= 0 && !node.matches(':disabled') && !node.closest('[inert]')
            && node.checkVisibility({ visibilityProperty: true }));
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        const inside = document.activeElement && ref.current.contains(document.activeElement);
        if (!first || !last) { e.preventDefault(); ref.current.focus(); }
        else if (!inside) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
        else if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || document.activeElement === ref.current)) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      prev?.focus?.();
    };
  }, [ref, active]);
}

/**
 * A side panel (full-screen sheet on phones). Closing unmounts it at once: panels such as the gallery rely on
 * that to discard work still in flight, so there is deliberately no delayed exit animation.
 */
export function Drawer({ title, onClose, children, wide, catalogue }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; catalogue?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, true, onClose);
  useEffect(() => {
    if (ref.current && (!document.activeElement || !ref.current.contains(document.activeElement))) {
      ref.current.focus();
    }
  }, [title]);
  return (
    <div className="drawer-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`drawer${wide ? ' wide' : ''}${catalogue ? ' catalogue' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="ghost drawer-close" onClick={onClose} aria-label={`Close ${title}`} title="Close">
            <Icon kind="close" />
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}
