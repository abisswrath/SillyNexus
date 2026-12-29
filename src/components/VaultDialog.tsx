import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PASSWORD_MAX, PASSWORD_MIN } from '../core/vaultTypes.ts';
import type { SaveStatus } from '../core/vaultTypes.ts';
import { useBack } from './useBack.ts';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled):not([hidden]), textarea:not(:disabled), select:not(:disabled), a[href], details > summary:first-of-type, [tabindex="0"]';
const dialogStack: symbol[] = [];

/** Centered modal with focus trap and nested-dialog stacking. `dismissible=false` ignores Escape, Back and scrim clicks. The app behind it is inert. */
export function VaultDialog({ title, onClose, dismissible = true, children, wide }: { title: string; onClose?: () => void; dismissible?: boolean; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const canDismiss = useRef(dismissible);
  canDismiss.current = dismissible;
  useBack(true, () => {
    if (!dismissible || !onClose) return false;
    onClose();
  });
  const id = useId();
  useEffect(() => {
    const token = Symbol('vault-dialog');
    const prev = document.activeElement as HTMLElement | null;
    const app = document.getElementById('root');
    dialogStack.push(token);
    if (app) app.inert = true;
    const root = ref.current;
    const first = root?.querySelector<HTMLElement>('[data-autofocus]') ?? root?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? root)?.focus();
    const key = (e: KeyboardEvent) => {
      // Only the topmost nested dialog handles Escape and Tab trapping.
      if (dialogStack[dialogStack.length - 1] !== token) return;
      if (e.key === 'Escape') { e.stopImmediatePropagation(); if (canDismiss.current) { e.preventDefault(); close.current?.(); } }
      if (e.key === 'Tab' && ref.current) {
        e.stopImmediatePropagation();
        const nodes = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent !== null);
        const a = nodes[0];
        const z = nodes[nodes.length - 1];
        const inside = document.activeElement !== null && ref.current.contains(document.activeElement);
        if (!a || !z) { e.preventDefault(); ref.current.focus(); }
        else if (!inside) { e.preventDefault(); (e.shiftKey ? z : a).focus(); }
        else if (e.shiftKey && (document.activeElement === a || document.activeElement === ref.current)) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    };
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      const idx = dialogStack.lastIndexOf(token);
      if (idx >= 0) dialogStack.splice(idx, 1);
      if (dialogStack.length === 0 && app) app.inert = false;
      if (prev && prev.isConnected) prev.focus();
    };
  }, []);
  return createPortal(
    <div className="vault-scrim" onMouseDown={(e) => canDismiss.current && e.target === e.currentTarget && close.current?.()}>
      <div className={`vault-dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} ref={ref}>
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function weakness(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters. A few random words work well.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  return null;
}

export interface NewSecret { password: string; recovery: boolean }

/** Password + confirmation + optional recovery key. Reports validity upward. */
export function NewPasswordFields({ value, onChange, showRecovery = true }: { value: NewSecret & { confirm: string }; onChange: (v: NewSecret & { confirm: string }) => void; showRecovery?: boolean }) {
  const [reveal, setReveal] = useState(false);
  const id = useId();
  const problem = value.password ? weakness(value.password) : null;
  const mismatch = value.confirm && value.confirm !== value.password;
  return (
    <div className="stack vault-fields">
      <div className="field">
        <label className="label" htmlFor={`${id}-pw`}>Password</label>
        <span className="secret-row">
          <input id={`${id}-pw`} type={reveal ? 'text' : 'password'} autoComplete="new-password" value={value.password} maxLength={PASSWORD_MAX} onChange={(e) => onChange({ ...value, password: e.target.value })} aria-describedby={`${id}-hint${problem ? ` ${id}-problem` : ''}`} aria-invalid={problem ? true : undefined} />
          <button type="button" className="ghost" aria-pressed={reveal} aria-label="Show passwords" onClick={() => setReveal(!reveal)}>{reveal ? 'Hide' : 'Show'}</button>
        </span>
        <span className="hint" id={`${id}-hint`}>At least {PASSWORD_MIN} characters. It exists only in this tab's memory and is never saved.</span>
        {problem && <span className="warn-text" id={`${id}-problem`}>{problem}</span>}
      </div>
      <div className="field">
        <label className="label" htmlFor={`${id}-confirm`}>Confirm password</label>
        <input id={`${id}-confirm`} type={reveal ? 'text' : 'password'} autoComplete="new-password" value={value.confirm} maxLength={PASSWORD_MAX} onChange={(e) => onChange({ ...value, confirm: e.target.value })} aria-describedby={mismatch ? `${id}-mismatch` : undefined} aria-invalid={mismatch ? true : undefined} />
        {mismatch && <span className="warn-text" id={`${id}-mismatch`}>The two passwords do not match.</span>}
      </div>
      {showRecovery && (
        <>
          <label className="switch">
            <input type="checkbox" checked={value.recovery} onChange={(e) => onChange({ ...value, recovery: e.target.checked })} />
            <span>Also create a recovery key</span>
          </label>
          <p className="hint">Unticked by default. Without a recovery key, a forgotten password cannot be reset and the story cannot be opened by anyone. With one, you must keep the key somewhere safe: it unlocks the story just like the password.</p>
        </>
      )}
    </div>
  );
}

export const emptySecret = { password: '', confirm: '', recovery: false };
export function secretValid(v: { password: string; confirm: string }): boolean {
  return !weakness(v.password) && v.password === v.confirm;
}

/** Shown once after a recovery key is generated, or with a file that only opens with this password. Cannot be dismissed accidentally. */
export function RecoveryKeyDialog({ recoveryKey, label, onDone, what = 'recovery key', note = 'This key is shown only once and is not stored anywhere. ' }:
{ recoveryKey: string; label: string; onDone: () => void; what?: 'recovery key' | 'password'; note?: string }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const copy = async () => {
    setCopyError(null);
    if (!navigator.clipboard?.writeText) {
      setCopied(false);
      setCopyError(`Clipboard copying is unavailable here. Select the ${what} above or use Download.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(recoveryKey);
      if (mountedRef.current) setCopied(true);
    } catch {
      if (mountedRef.current) {
        setCopied(false);
        setCopyError(`Clipboard access was blocked. Select the ${what} above or use Download.`);
      }
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([`SillyNexus ${what}\n${label}\n\n${recoveryKey}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `sillynexus-${what.replace(' ', '-')}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <VaultDialog title={what === 'password' ? 'Save this password' : 'Save your recovery key'} dismissible={false}>
      <p className="note">{note}{label}</p>
      <code className="recovery-key" data-testid="recovery-key">{recoveryKey}</code>
      <div className="row tight wrap">
        <button type="button" className="ghost" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="ghost" onClick={download}>Download</button>
      </div>
      {copyError && <p className="warn-text" role="alert">{copyError}</p>}
      <label className="switch">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I saved it</span>
      </label>
      <div className="row tight wrap vault-actions">
        <button type="button" disabled={!saved} onClick={onDone}>Done</button>
      </div>
    </VaultDialog>
  );
}

const SAVE_LABEL: Record<SaveStatus['state'], string> = { saved: 'Saved', saving: 'Saving…', unsaved: 'Unsaved changes', failed: 'Not saved' };

export function SaveIndicator({ save, onRetry }: { save: SaveStatus; onRetry: () => void }) {
  return (
    <span className={`save-indicator ${save.state}`} role="status" aria-live="polite" title={save.message}>
      <span className="dot" aria-hidden="true" />
      <span className="state-label">{SAVE_LABEL[save.state]}</span>
      {save.state === 'failed' && <button type="button" className="ghost" aria-label="Retry saving" onClick={onRetry}>Retry</button>}
    </span>
  );
}
