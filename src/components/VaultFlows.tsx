import { useId, useState } from 'react';
import type { ConflictPreview, LegacyEntry, MigrationOutcome, ReadableCopy, VaultController, VaultResult } from '../core/vaultTypes.ts';
import { PASSWORD_MAX } from '../core/vaultTypes.ts';
import { emptySecret, NewPasswordFields, RecoveryKeyDialog, secretValid, VaultDialog } from './VaultDialog.tsx';

export function copyLabel(c: ReadableCopy): string {
  switch (c.kind) {
    case 'browser-library': return 'A readable copy remains in this browser\'s library storage.';
    case 'browser-media': return `${c.count} readable image${c.count === 1 ? '' : 's'} remain in this browser's image storage.`;
    case 'server-file': return 'A readable copy remains in the server library.';
    case 'server-conflict': return `A readable conflict copy (${c.name}) remains on the server.`;
  }
}

const CLEANUP_ORDER: Record<ReadableCopy['kind'], number> = { 'browser-media': 0, 'server-conflict': 1, 'server-file': 2, 'browser-library': 3 };
/** Images first: they are found through the readable story, so its library entry is removed last. */
export const cleanupOrder = (copies: ReadableCopy[]): ReadableCopy[] => [...copies].sort((a, b) => CLEANUP_ORDER[a.kind] - CLEANUP_ORDER[b.kind]);

const USER_ACTIONS = new Set<string>([
  'create', 'unlock', 'changePassword', 'duplicate', 'remove', 'exportEncrypted', 'exportForMigration', 'importEncrypted', 'importStories',
  'migrate', 'removeReadable', 'reloadOpen', 'previewConflict', 'resolveConflict', 'clearDevice',
]);
/**
 * The controller runs one protected operation at a time (for example the sync after sign-in). A user
 * action that arrives meanwhile waits for it, up to 15 seconds, and is tried once more instead of failing.
 */
export function patient(c: VaultController): VaultController {
  return new Proxy(c, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      const fn = value as (...a: unknown[]) => unknown;
      if (!USER_ACTIONS.has(String(key))) return fn.bind(target);
      return async (...args: unknown[]) => {
        const first = await (fn.apply(target, args) as Promise<VaultResult<unknown>>);
        if (first.ok || first.code !== 'busy') return first;
        const until = Date.now() + 15_000;
        while (target.getSnapshot().busy && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
        return fn.apply(target, args);
      };
    },
  });
}

/** Resolves to an error message, or null on success. */
export type Submit<A extends unknown[]> = (...a: A) => Promise<string | null>;

function Actions({ children }: { children: React.ReactNode }) {
  return <div className="row tight wrap vault-actions">{children}</div>;
}

export function UnlockDialog({ title, intro, onSubmit, onClose, rememberLabel, rememberDefault = true, alternateLabel, onAlternate }: {
  title: string;
  intro?: string;
  onSubmit: Submit<[string, 'password' | 'recovery', boolean]>;
  onClose: () => void;
  rememberLabel?: string;
  rememberDefault?: boolean;
  alternateLabel?: string;
  onAlternate?: () => void;
}) {
  const [kind, setKind] = useState<'password' | 'recovery'>('password');
  const [secret, setSecret] = useState('');
  const [remember, setRemember] = useState(rememberDefault);
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const submit = async () => {
    setBusy(true);
    setError(null);
    const e = await onSubmit(secret, kind, remember);
    setBusy(false);
    if (e) setError(e);
  };
  const recovery = kind === 'recovery';
  return (
    <VaultDialog title={`Unlock “${title}”`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void submit(); }}>
        {intro && <p className="note">{intro}</p>}
        <div className="field">
          <label className="label" htmlFor={`${id}-secret`}>{recovery ? 'Recovery key' : 'Password'}</label>
          <span className="secret-row">
            <input id={`${id}-secret`} data-autofocus key={kind} type={reveal ? 'text' : 'password'} autoComplete={recovery ? 'off' : 'current-password'} spellCheck={false} value={secret} maxLength={PASSWORD_MAX} onChange={(e) => setSecret(e.target.value)} />
            <button type="button" className="ghost" aria-pressed={reveal} aria-label={recovery ? 'Show recovery key' : 'Show password'} onClick={() => setReveal(!reveal)}>{reveal ? 'Hide' : 'Show'}</button>
          </span>
        </div>
        {rememberLabel && (
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            <span>{rememberLabel}</span>
          </label>
        )}
        {error && <p className="warn" role="alert">{error}</p>}
        <button type="button" className="link-button" onClick={() => { setKind(recovery ? 'password' : 'recovery'); setSecret(''); setError(null); }}>{recovery ? 'Use my password instead' : 'Use a recovery key instead'}</button>
        {alternateLabel && onAlternate && (
          <button type="button" className="link-button" onClick={onAlternate}>{alternateLabel}</button>
        )}
        <Actions>
          <button type="submit" disabled={busy || !secret}>{busy ? 'Unlocking…' : 'Unlock'}</button>
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
        </Actions>
      </form>
    </VaultDialog>
  );
}

/** Choose a new password (and optional recovery key) for one operation. */
export function SetPasswordDialog({ title, intro, submitLabel, onSubmit, onClose, children }: { title: string; intro?: string; submitLabel: string; onSubmit: Submit<[string, boolean]>; onClose: () => void; children?: React.ReactNode }) {
  const [v, setV] = useState({ ...emptySecret });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <VaultDialog title={title} onClose={busy ? undefined : onClose} dismissible={!busy}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        setBusy(true);
        setError(null);
        const err = await onSubmit(v.password, v.recovery);
        setBusy(false);
        if (err) setError(err);
      }}>
        {intro && <p className="note">{intro}</p>}
        {children}
        <NewPasswordFields value={v} onChange={setV} />
        {error && <p className="warn" role="alert">{error}</p>}
        <Actions>
          <button type="submit" disabled={busy || !secretValid(v)}>{busy ? 'Working…' : submitLabel}</button>
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
        </Actions>
      </form>
    </VaultDialog>
  );
}

export function ChangePasswordDialog({ title, onSubmit, onClose }: { title: string; onSubmit: Submit<[string, string, 'password' | 'recovery']>; onClose: () => void }) {
  const [kind, setKind] = useState<'password' | 'recovery'>('password');
  const [current, setCurrent] = useState('');
  const [v, setV] = useState({ ...emptySecret });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const recovery = kind === 'recovery';
  return (
    <VaultDialog title={`Change password for “${title}”`} onClose={busy ? undefined : onClose} dismissible={!busy}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const err = await onSubmit(current, v.password, kind);
        setBusy(false);
        if (err) setError(err);
      }}>
        <label className="field">
          <span className="label">{recovery ? 'Recovery key' : 'Current password'}</span>
          <input data-autofocus key={kind} type="password" autoComplete={recovery ? 'off' : 'current-password'} spellCheck={false} value={current} maxLength={PASSWORD_MAX} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <button type="button" className="link-button" onClick={() => { setKind(recovery ? 'password' : 'recovery'); setCurrent(''); }}>{recovery ? 'Use my current password instead' : 'Use a recovery key instead'}</button>
        <NewPasswordFields value={v} onChange={setV} showRecovery={false} />
        <p className="hint">The new password is needed from now on. Exports and copies made before the change still open with the old password, and an existing recovery key keeps working. The story stays open.</p>
        {error && <p className="warn" role="alert">{error}</p>}
        <Actions>
          <button type="submit" disabled={busy || !current || !secretValid(v)}>{busy ? 'Changing…' : 'Change password'}</button>
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
        </Actions>
      </form>
    </VaultDialog>
  );
}

export function ConfirmDialog({ title, body, confirmLabel, danger, onConfirm, onClose }: { title: string; body: React.ReactNode; confirmLabel: string; danger?: boolean; onConfirm: Submit<[]>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <VaultDialog title={title} onClose={onClose} dismissible={!busy}>
      <div className="stack">
        {body}
        {error && <p className="warn" role="alert">{error}</p>}
        <Actions>
          <button type="button" data-autofocus className={danger ? 'danger' : ''} disabled={busy} onClick={async () => {
            setBusy(true);
            const e = await onConfirm();
            setBusy(false);
            if (e) setError(e);
          }}>{busy ? 'Working…' : confirmLabel}</button>
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
        </Actions>
      </div>
    </VaultDialog>
  );
}

export interface MigrationProps {
  legacy: LegacyEntry[];
  initialIds: string[];
  /** Signed in: server copies were checked too. */
  remoteOn: boolean;
  migrate: (ids: string[], password: string, recovery: boolean) => Promise<VaultResult<{ outcomes: MigrationOutcome[]; recoveryKey?: string }>>;
  removeReadable: (id: string, copy: ReadableCopy) => Promise<VaultResult>;
  progress: { done: number; total: number } | null;
  onClose: () => void;
}

export function MigrationDialog(p: MigrationProps) {
  const [ids, setIds] = useState<string[]>(p.initialIds);
  const [v, setV] = useState({ ...emptySecret });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<MigrationOutcome[] | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [removing, setRemoving] = useState<MigrationOutcome | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  if (key) return <RecoveryKeyDialog recoveryKey={key} label="It unlocks every story in this migration batch." onDone={() => setKey(null)} />;

  if (removing) {
    return (
      <ConfirmDialog
        title="Delete readable copies?"
        danger
        confirmLabel="Delete readable copies"
        body={<>
          <p className="warn">This permanently deletes the unencrypted copies of “{removing.title}” that SillyNexus knows about. It cannot be undone. The protected copy was verified and stays.</p>
          <ul className="plain">{removing.readable.map((c, i) => <li key={i}>{copyLabel(c)}</li>)}</ul>
          <p className="hint">Copies outside this app, such as old exports, OneDrive or other backups, are not affected and may still be readable.</p>
          {removeError && <p className="warn" role="alert">{removeError}</p>}
        </>}
        onClose={() => { setRemoving(null); setRemoveError(null); }}
        onConfirm={async () => {
          const failed: string[] = [];
          for (const c of cleanupOrder(removing.readable)) {
            const r = await p.removeReadable(removing.id, c);
            if (!r.ok) failed.push(r.message);
          }
          setReport((rep) => rep?.map((o) => o.id === removing.id ? { ...o, readable: failed.length ? o.readable : [] } : o) ?? rep);
          if (failed.length) return failed.join(' ');
          setRemoving(null);
          return null;
        }}
      />
    );
  }

  if (report) {
    return (
      <VaultDialog key="report" title="Migration report" wide dismissible={false}>
        <div className="stack">
          <p className="note">Each protected copy was reopened and compared with the original before it counts as verified. Nothing readable has been deleted yet.</p>
          <ul className="vault-list report-list" data-testid="migration-report">
            {report.map((o) => (
              <li key={o.id} className={o.ok && o.verified ? 'ok' : 'bad'}>
                <strong>{o.title}</strong>
                <span className="report-state">{o.ok && o.verified ? 'Protected and verified' : o.ok ? 'Protected, not verified' : 'Failed'}</span>
                <span className="hint">{o.message}</span>
                {o.ok && o.verified && o.readable.length > 0 && (
                  <>
                    <ul className="plain report-copies">{o.readable.map((c, i) => <li key={i} className="hint">{copyLabel(c)}</li>)}</ul>
                    <button type="button" className="danger" onClick={() => setRemoving(o)}>Delete readable copies…</button>
                  </>
                )}
                {o.ok && o.verified && o.readable.length === 0 && <span className="hint">No readable copies known.{p.remoteOn ? '' : ' Sign in to check the server.'}</span>}
              </li>
            ))}
          </ul>
          <Actions><button type="button" data-autofocus onClick={p.onClose}>Close</button></Actions>
        </div>
      </VaultDialog>
    );
  }

  const toggle = (id: string) => setIds((cur) => cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  return (
    <VaultDialog key="pick" title="Protect existing stories" wide onClose={busy ? undefined : p.onClose} dismissible={!busy}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const r = await p.migrate(ids, v.password, v.recovery);
        setBusy(false);
        if (!r.ok) return setError(r.message);
        setReport(r.value.outcomes);
        if (r.value.recoveryKey) setKey(r.value.recoveryKey);
      }}>
        <p className="note">These stories are stored unencrypted. Protecting copies them into the encrypted vault and verifies each copy. Nothing readable is deleted in this step. All stories chosen here share one password.</p>
        <ul className="vault-list legacy-pick">
          {p.legacy.map((l) => (
            <li key={l.id}>
              <label className="switch">
                <input type="checkbox" checked={ids.includes(l.id)} onChange={() => toggle(l.id)} disabled={busy} />
                <span>{l.title || 'Untitled story'}</span>
              </label>
              <span className="hint">{legacySummary(l)}{l.protectedCopy ? ' · differs from the protected story, so it becomes a separate story' : ''}</span>
            </li>
          ))}
        </ul>
        <NewPasswordFields value={v} onChange={setV} />
        {busy && <p className="note" role="status">{p.progress ? `Protecting ${p.progress.done} of ${p.progress.total}…` : 'Protecting…'}</p>}
        {error && <p className="warn" role="alert">{error}</p>}
        <Actions>
          <button type="submit" disabled={busy || ids.length === 0 || !secretValid(v)}>{busy ? 'Protecting…' : `Protect ${ids.length} ${ids.length === 1 ? 'story' : 'stories'}`}</button>
          <button type="button" className="ghost" disabled={busy} onClick={p.onClose}>Cancel</button>
        </Actions>
      </form>
    </VaultDialog>
  );
}

export function legacySummary(l: LegacyEntry): string {
  const bits = [`${l.turns} turn${l.turns === 1 ? '' : 's'}`, `${l.images} image${l.images === 1 ? '' : 's'}`, `from ${l.sources.map((s) => s === 'browser' ? 'this browser' : 'the server').join(' and ')}`];
  if (l.missingImages > 0) bits.push(`${l.missingImages} missing image${l.missingImages === 1 ? '' : 's'}`);
  return bits.join(' · ');
}

export function ConflictDialog({ preview, orphan = false, onResolve, onClose }: { preview: VaultResult<ConflictPreview> | null; orphan?: boolean; onResolve: (action: 'delete' | 'keep-separate', password?: string) => Promise<string | null>; onClose: () => void }) {
  const [mode, setMode] = useState<'view' | 'keep' | 'delete'>('view');
  if (mode === 'keep') {
    return <SetPasswordDialog title="Keep as a separate story" intro="The conflicting copy becomes its own story with its own password." submitLabel="Keep separate" onSubmit={(pw) => onResolve('keep-separate', pw)} onClose={() => setMode('view')} />;
  }
  if (mode === 'delete') {
    return <ConfirmDialog title="Delete this conflict copy?" danger confirmLabel="Delete copy" body={<p className="warn">{orphan ? 'The copy and its images are permanently removed from the server.' : 'The conflicting copy is permanently removed. The story you already have is not changed.'}</p>} onConfirm={() => onResolve('delete')} onClose={() => setMode('view')} />;
  }
  if (orphan) {
    return (
      <VaultDialog title="Copy of a deleted story" onClose={onClose}>
        <div className="stack">
          <p className="note">This conflict copy belongs to a story that is no longer in your library. A protected copy can only be read while its story is open, so this one cannot be previewed or kept.</p>
          <p className="hint">Deleting it also frees its images on the server. Nothing else changes.</p>
          <Actions>
            <button type="button" className="danger" data-autofocus onClick={() => setMode('delete')}>Delete this copy…</button>
            <button type="button" className="ghost" onClick={onClose}>Close</button>
          </Actions>
        </div>
      </VaultDialog>
    );
  }
  return (
    <VaultDialog title="Sync conflict" onClose={onClose}>
      <div className="stack">
        <p className="note">Two devices changed the same story. The server kept both versions.</p>
        {!preview && <p role="status">Reading the conflicting copy…</p>}
        {preview && !preview.ok && <p className="warn" role="alert">{preview.message}</p>}
        {preview?.ok && (
          <dl className="conflict-preview" data-testid="conflict-preview">
            <dt>Title</dt><dd>{preview.value.title}</dd>
            <dt>Last changed</dt><dd>{new Date(preview.value.updatedAt).toLocaleString()}</dd>
            <dt>Turns</dt><dd>{preview.value.turns}</dd>
            {preview.value.readable && <><dt>Protection</dt><dd className="warn">This copy is stored unencrypted.</dd></>}
          </dl>
        )}
        <Actions>
          <button type="button" data-autofocus disabled={!preview?.ok} onClick={() => setMode('keep')}>Keep as separate story…</button>
          <button type="button" className="danger" onClick={() => setMode('delete')}>Delete this copy…</button>
          <button type="button" className="ghost" onClick={onClose}>Close</button>
        </Actions>
      </div>
    </VaultDialog>
  );
}
