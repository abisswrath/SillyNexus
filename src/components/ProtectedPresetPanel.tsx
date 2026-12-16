import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import type { createProtectedPreset } from '../core/protectedPreset.ts';
import { ConfirmDialog } from './VaultFlows.tsx';
import { emptySecret, NewPasswordFields, secretValid, VaultDialog } from './VaultDialog.tsx';
import './ProtectedPresetPanel.css';

type Preset<T> = ReturnType<typeof createProtectedPreset<T>>;
export interface PresetDefinition<T> {
  store: Preset<T>;
  title: string;
  noun: string;
  testId: string;
  description: string;
  empty(): T;
  valid(value: T): boolean;
  /** Stories refresh their copy of this record instead of keeping it as created. */
  removeNote?: string;
  Fields: ComponentType<{ value: T; onChange(value: T): void }>;
}
export interface PresetChoice { on: boolean; password: string }
export const noPreset: PresetChoice = { on: false, password: '' };
const safe = (e: unknown) => e instanceof Error ? e.message : 'The protected record could not be updated.';

function useStatus<T>(preset: Preset<T>) {
  const [, bump] = useState(0);
  useEffect(() => preset.subscribe(() => bump(n => n + 1)), [preset]);
  return preset.status();
}
function PasswordInput({ label, value, onChange, autoFocus }: { label: string; value: string; onChange(value: string): void; autoFocus?: boolean }) {
  return <label className="field"><span className="label">{label}</span>
    <input type="password" value={value} onChange={e => onChange(e.target.value)} autoComplete="off" data-autofocus={autoFocus ? '' : undefined} />
  </label>;
}
function PresetDialog<T>({ def, mode, close, saved }: { def: PresetDefinition<T>; mode: 'setup' | 'edit'; close(): void; saved(): void }) {
  const [unlocked, setUnlocked] = useState(mode === 'setup');
  const [value, setValue] = useState<T>(def.empty);
  const [password, setPassword] = useState('');
  const [rotate, setRotate] = useState(false);
  const [secret, setSecret] = useState(emptySecret);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setPassword('');
      setSecret(emptySecret);
    };
  }, []);
  const handleClose = () => {
    if (busy) return;
    setPassword('');
    setSecret(emptySecret);
    setError(null);
    close();
  };
  const needsSecret = mode === 'setup' || rotate;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      if (!unlocked) {
        const readVal = await def.store.read(password);
        if (!mountedRef.current) return;
        setValue(readVal); setUnlocked(true); setBusy(false); return;
      }
      if (mode === 'setup') await def.store.set(value, secret.password);
      else await def.store.edit(password, value, rotate ? secret.password : undefined);
      if (!mountedRef.current) return;
      setPassword('');
      setSecret(emptySecret);
      saved(); close(); // Unmount the form, including all decrypted fields and passwords.
    } catch (x) {
      if (!mountedRef.current) return;
      setError(safe(x)); setBusy(false);
    }
  };
  return <VaultDialog title={`${mode === 'setup' ? 'Set up' : 'Edit'} ${def.title.toLowerCase()}`} onClose={busy ? undefined : handleClose} dismissible={!busy} wide>
    <form className="stack" onSubmit={submit}>
      {!unlocked ? <PasswordInput label="Password" value={password} onChange={setPassword} autoFocus /> : <>
        <def.Fields value={value} onChange={setValue} />
        {mode === 'edit' && <label className="switch"><input type="checkbox" checked={rotate} onChange={e => { setRotate(e.target.checked); setSecret(emptySecret); }} />
          <span>Change the password</span></label>}
        {needsSecret && <NewPasswordFields value={secret} onChange={setSecret} showRecovery={false} />}
        {mode === 'setup' && <p className="hint">There is no recovery key. If you forget this password, remove the saved {def.noun} and set it up again.</p>}
      </>}
      {error && <p className="warn-text" role="alert">{error}</p>}
      <div className="row">
        <button type="submit" disabled={busy || (unlocked ? !def.valid(value) || (needsSecret && !secretValid(secret)) : !password)}>
          {busy ? 'Working…' : !unlocked ? 'Unlock' : mode === 'setup' ? 'Encrypt and save' : 'Save'}
        </button>
        <button type="button" className="ghost" onClick={handleClose} disabled={busy}>Cancel</button>
      </div>
    </form>
  </VaultDialog>;
}

export function ProtectedPresetPanel<T>({ def, secure, remote }: { def: PresetDefinition<T>; secure: boolean; remote: boolean }) {
  const st = useStatus(def.store);
  const [dialog, setDialog] = useState<'setup' | 'edit' | 'remove' | null>(null);
  const [replaced, setReplaced] = useState(false);
  const live = useRef(true);
  const sync = useCallback(() => {
    if (remote) void def.store.sync().then(r => { if (live.current && r.replaced) setReplaced(true); }, () => {});
  }, [def, remote]);
  useEffect(() => {
    live.current = true;
    sync();
    const visible = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange', visible);
    return () => { live.current = false; document.removeEventListener('visibilitychange', visible); };
  }, [sync]);
  const close = () => setDialog(null);
  return <details className="card extra-prompt" data-testid={def.testId}>
    <summary><strong>{def.title}</strong> <span className="hint">{st.set ? 'Protected' : 'Not set'}</span></summary>
    <div className="stack">
      <p className="hint">{def.description}</p>
      {!secure && <p className="warn-text">Encryption needs a secure connection (HTTPS or localhost). Open the app that way to use this.</p>}
      {replaced && <p className="note" role="status">Another device changed this {def.noun}; its version was kept.</p>}
      {st.set && <p>Protected · changed {st.updatedAt && new Date(st.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}{st.pending ? ' · waiting to sync' : ''}</p>}
      <div className="row">
        <button type="button" disabled={!secure} onClick={() => setDialog(st.set ? 'edit' : 'setup')}>{st.set ? 'Edit…' : 'Set up…'}</button>
        {st.set && <button type="button" className="ghost danger" disabled={!secure} onClick={() => setDialog('remove')}>Remove…</button>}
      </div>
    </div>
    {(dialog === 'setup' || dialog === 'edit') && <PresetDialog key={dialog} def={def} mode={dialog} close={close} saved={sync} />}
    {dialog === 'remove' && <ConfirmDialog title={`Remove ${def.title.toLowerCase()}`} confirmLabel="Remove" danger onClose={close}
      body={`This deletes the encrypted ${def.noun} from this browser and the server. ${def.removeNote ?? 'Stories that already include it keep their copy.'}`}
      onConfirm={async () => { try { def.store.remove(); sync(); close(); return null; } catch (e) { return safe(e); } }} />}
  </details>;
}
export function PresetOption<T>({ def, value, onChange, disabled, label, passwordLabel, hint, testId }: {
  def: PresetDefinition<T>; value: PresetChoice; onChange(v: PresetChoice): void; disabled?: boolean;
  label: string; passwordLabel: string; hint?: string; testId?: string;
}) {
  const st = useStatus(def.store);
  if (!st.set && !value.on) return null;
  return <div className="stack extra-option" data-testid={testId}>
    <label className="switch"><input type="checkbox" checked={value.on} disabled={disabled}
      onChange={e => onChange({ on: e.target.checked, password: '' })} /><span>{label}</span></label>
    {value.on && (!st.set
      ? <p className="warn-text" role="alert">This {def.noun} is no longer available. Uncheck the option to continue.</p>
      : <><PasswordInput label={passwordLabel} value={value.password} onChange={password => onChange({ ...value, password })} />
        {hint && <p className="hint">{hint}</p>}</>)}
  </div>;
}
