import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Story } from '../core/types.ts';
import { attachPolicy, detachPolicy, POLICY_MAX_CHARS, POLICY_TITLE, policyIssue, policyPreset, policyReady, policyVersion, resolvePolicy, storytellerTail } from '../core/appPolicy.ts';
import { DEFAULT_PROMPTS } from '../core/defaults.ts';
import { masterVault } from '../core/masterVault.ts';
import { noPreset, ProtectedPresetPanel, type PresetChoice, type PresetDefinition } from './ProtectedPresetPanel.tsx';

const num = (n: number) => n.toLocaleString('en-US');

const def: PresetDefinition<string> = {
  store: policyPreset, title: POLICY_TITLE, noun: 'policy', testId: 'app-policy-card',
  description: 'One text of your own, encrypted with its own password, that you can attach to any story, new or existing. It is sent exactly as you write it, at the end of the system message.',
  empty: () => '', valid: (text) => policyIssue(text) === null,
  removeNote: 'Stories that have it keep their copy until you detach it in their settings.',
  Fields: ({ value, onChange }) => {
    const n = value.trim().length;
    return <label className="field">
      <span className="label">Policy text</span>
      <textarea rows={10} value={value} onChange={(e) => onChange(e.target.value)} data-autofocus="" spellCheck={false} autoComplete="off" />
      <span className={n > POLICY_MAX_CHARS ? 'warn-text' : 'hint'} role={n > POLICY_MAX_CHARS ? 'alert' : undefined}>
        {num(n)} of {num(POLICY_MAX_CHARS)} characters.{n > POLICY_MAX_CHARS ? ' Shorten it to save; nothing is cut for you.' : ' Stories that have the policy get your changes the next time you play them.'}
      </span>
    </label>;
  },
};

export const PolicyPanel = (p: { secure: boolean; remote: boolean }) => <ProtectedPresetPanel def={def} {...p} />;

export type PolicyChoice = PresetChoice;
export const noPolicy: PolicyChoice = noPreset;
export const policyChoiceReady = (c: PolicyChoice) => !c.on || !!c.password || policyReady();

function usePolicyStatus() {
  const updatedAt = useSyncExternalStore(policyPreset.subscribe, policyVersion);
  useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const ready = useSyncExternalStore(policyPreset.subscribe, policyReady);
  return { updatedAt, ready };
}

/** Stories without a password are readable wherever they are stored, and so is the copy of the policy inside them. */
const UnprotectedNote = () => (
  <p className="note">This story has no password, so its copy of the policy is stored readable with it: on this device and, if your stories sync, on your SillyNexus server. Protect the story to encrypt both.</p>
);

const PolicyPassword = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <label className="field"><span className="label">Policy password</span>
    <input type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" />
  </label>
);

/** The choice shown when a story is created or imported. The password is asked only when the policy is locked. */
export function PolicyOption({ value, onChange, unencrypted, disabled }: { value: PolicyChoice; onChange: (v: PolicyChoice) => void; unencrypted: boolean; disabled?: boolean }) {
  const st = usePolicyStatus();
  if (st.updatedAt === null && !value.on) return null;
  return <div className="stack extra-option" data-testid="policy-option">
    <label className="switch"><input type="checkbox" checked={value.on} disabled={disabled} onChange={(e) => onChange({ on: e.target.checked, password: '' })} />
      <span>Attach my app global policy</span></label>
    {value.on && (value.password || !st.ready) && <PolicyPassword value={value.password} onChange={(password) => onChange({ on: true, password })} />}
    {value.on && unencrypted && <UnprotectedNote />}
  </div>;
}

/** Story settings: attach, update or detach the policy of the open story. */
export function StoryPolicySection({ story, update, unencrypted, busy }: { story: Story; update: (f: (s: Story) => Story) => void; unencrypted: boolean; busy: boolean }) {
  const st = usePolicyStatus();
  const [password, setPassword] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setPassword('');
    };
  }, []);
  useEffect(() => {
    setPassword('');
    setError(null);
  }, [story.id]);
  const held = story.app_global_policy;
  const stale = !!held && st.updatedAt !== null && st.updatedAt > held.updatedAt;
  const old = held ? storytellerTail(story.prompts.narrator) : null;
  const attach = async () => {
    if (working || busy) return;
    setWorking(true); setError(null);
    try {
      const policy = await resolvePolicy(password);
      if (!mountedRef.current) return;
      update((s) => (s.id === story.id ? attachPolicy(s, policy) : s));
      setPassword('');
    } catch (e) {
      if (mountedRef.current) setError(e instanceof Error ? e.message : 'The app global policy could not be read.');
    } finally {
      if (mountedRef.current) setWorking(false);
    }
  };
  const blocked = busy || working;
  return <details className="settings-section" data-testid="story-policy">
    <summary><span>{POLICY_TITLE}</span><span className="section-detail">{held ? (stale ? 'Attached · update available' : 'Attached') : 'Not attached'}</span></summary>
    <div className="settings-section-body stack">
      <p className="hint">{held
        ? `This story sends your policy (${num(held.text.length)} characters) at the end of the system message, from the next reply. The inspector and the logs hide its text.`
        : st.updatedAt === null ? 'You have no policy yet. Write one in the library, under Writing resources.' : 'Attach your policy to send it at the end of the system message, from the next reply.'}</p>
      {st.updatedAt !== null && (!held || stale) && <>
        {!st.ready && <PolicyPassword value={password} onChange={setPassword} />}
        <div className="row"><button type="button" disabled={blocked || (!st.ready && !password)} onClick={() => void attach()}>{working ? 'Reading…' : held ? 'Update to the latest version' : 'Attach to this story'}</button></div>
      </>}
      {unencrypted && (held || st.updatedAt !== null) && <UnprotectedNote />}
      {old && <div className="note stack">
        <p>The storyteller prompt of this story has {num(old.tail.length)} characters after the standard text. If that is an older copy of your policy, remove it so it is not sent twice.</p>
        <details><summary>Show that text</summary><pre>{old.tail}</pre></details>
        <div className="row"><button type="button" className="ghost" disabled={blocked} onClick={() => update((s) => ({ ...s, prompts: { ...s.prompts, narrator: DEFAULT_PROMPTS.narrator } }))}>Remove that text</button></div>
      </div>}
      {held && <div className="row"><button type="button" className="ghost danger" disabled={blocked} onClick={() => update(detachPolicy)}>Detach from this story</button></div>}
      {error && <p className="warn-text" role="alert">{error}</p>}
    </div>
  </details>;
}
