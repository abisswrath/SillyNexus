import { Fragment, useEffect, useId, useState } from 'react';
import { attachPolicy, resolvePolicy } from '../core/appPolicy.ts';
import type { PlayStyle, Story } from '../core/types.ts';
import type { MediaExport } from '../core/storage.ts';
import type { PackageProgress, PackageResult } from '../core/storyPackage.ts';
import type { ImportedVaults, ImportInput, ImportOptions, VaultResult } from '../core/vaultTypes.ts';
import { noPolicy, policyChoiceReady, PolicyOption, type PolicyChoice } from './AppPolicyPanel.tsx';
import { ProtagonistOption, noProtagonist, type ProtagonistChoice } from './ProtagonistPanel.tsx';
import { applyProtagonist, protagonistPreset } from '../core/protagonist.ts';
import { generateStorySecret, masterVault } from '../core/masterVault.ts';
import { characterLibrary } from '../core/characterLibrary.ts';
import { fromBase64 } from '../core/media.ts';
import { applyImport, applyPackage, endPackage, ImportSteps, importMessage, LinksList, newRun } from './ImportProgress.tsx';
import type { RunState } from './ImportProgress.tsx';
import { emptySecret, VaultDialog } from './VaultDialog.tsx';
import { initialProtectionMode, ProtectionChoice, protectionReady, type ProtectionMode } from './ProtectionChoice.tsx';
import './ImportPackageDialog.css';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const kinds = (s: Story) => [
  count(s.cover ? 1 : 0, 'cover'),
  count(s.cast.filter((c) => c.portrait).length, 'character cover'),
  count(s.backgrounds.length, 'background'),
  count(s.foregrounds.length, 'foreground'),
].join(' · ');
const size = (n: number) => (n >= 1073741824 ? `${+(n / 1073741824).toFixed(1)} GB` : `${(n / 1048576).toFixed(1)} MB`);

export interface PreparedImport { stories: Story[]; media: MediaExport[]; warnings: string[] }

interface Props {
  endpoint: string;
  /** The player's default play style, for package fields that leave it out. */
  playStyle?: PlayStyle;
  /** A .zip package to check first; omit when `prepared` stories (from a JSON file) are given. */
  file?: File;
  prepared?: PreparedImport;
  onClose: () => void;
  importStories: (input: ImportInput, opts?: ImportOptions) => Promise<VaultResult<ImportedVaults>>;
  /** Optional passwordless local browser import. */
  importLocal?: (stories: Story[], media: MediaExport[]) => Promise<VaultResult<ImportedVaults>>;
  onImported: (ids: number, recoveryKey?: string, result?: ImportedVaults) => void;
  /** Test lab: no password, no extra prompt; `importStories` stores readable lab stories. */
  lab?: boolean;
  /** When true, offers automatic 256-bit protection stored inside the unlocked Master Vault. */
  masterUnlocked?: boolean;
  /** Preselect password encryption when Master Vault is not unlocked (default false = passwordless). */
  encryptByDefault?: boolean;
  /** True when the server is reachable and passwordless stories sync to it. */
  remoteOn?: boolean;
  secure?: boolean;
}

/** Checks a story package (nothing is created), then imports it in one operation after the user chooses protection. */
export function ImportPackageDialog({ file, prepared, endpoint, playStyle, onClose, importStories, importLocal, onImported, lab = false, masterUnlocked = false, encryptByDefault = false, remoteOn = true, secure = true }: Props) {
  const [run, setRun] = useState<RunState>(() => newRun(!prepared, lab));
  const [stage, setStage] = useState<'form' | 'import' | 'done'>('form');
  const [outcomes, setOutcomes] = useState<ImportedVaults | null>(null);
  const [result, setResult] = useState<PackageResult | null>(() => prepared ? {
    ok: true, stories: prepared.stories, media: prepared.media, warnings: prepared.warnings, links: [],
    stats: { images: prepared.media.length, optimizedImages: 0, originalBytes: 0, storedBytes: 0, limitBytes: 0, limitImages: 0 },
  } : null);
  const [protectionMode, setProtectionMode] = useState<ProtectionMode>(() => initialProtectionMode(masterUnlocked && !lab, encryptByDefault));
  const charLibReady = masterUnlocked || characterLibrary.getSnapshot().unlocked;
  const [importCastToLib, setImportCastToLib] = useState(charLibReady && !lab);
  const [importedCharsCount, setImportedCharsCount] = useState(0);
  const [secret, setSecret] = useState({ ...emptySecret });
  const [policy, setPolicy] = useState<PolicyChoice>(noPolicy);
  const [protagonist, setProtagonist] = useState<ProtagonistChoice>(noProtagonist);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => {
    if (lab) return;
    setProtectionMode((prev) => {
      if (masterUnlocked && prev !== 'master') return 'master';
      if (!masterUnlocked && prev === 'master') return encryptByDefault && secure ? 'password' : 'local';
      return prev;
    });
  }, [masterUnlocked, encryptByDefault, secure, lab]);

  useEffect(() => {
    if (!file) return;
    let live = true;
    void (async () => {
      try {
        const { readStoryPackage } = await import('../core/storyPackage.ts');
        const r = await readStoryPackage(file, { endpoint, playStyle, onProgress: (p: PackageProgress) => { if (live) setRun((s) => applyPackage(s, p)); } });
        if (live) {
          setRun((s) => endPackage(s, r.ok, r.ok ? undefined : r.reason));
          setResult(r);
        }
      } catch {
        if (live) setRun((s) => endPackage(s, false));
        if (live) setResult({ ok: false, reason: 'This package could not be checked. Nothing was imported.', errors: [] });
      }
    })();
    return () => { live = false; };
  }, [file, endpoint]);

  const submit = async () => {
    if (!result?.ok) return;
    setBusy(true);
    setError(null);
    const useLocal = !lab && protectionMode === 'local' && !!importLocal;
    const baseSteps = newRun(!prepared, lab || useLocal);
    setRun((s) => ({ ...baseSteps, steps: baseSteps.steps.map((x) => s.steps.find((o) => o.id === x.id && ['open', 'manifest', 'validate', 'images', 'link'].includes(x.id)) ?? x) }));
    setStage('import');
    let stories = result.stories;
    if (policy.on && !lab) {
      try {
        const text = await resolvePolicy(policy.password);
        stories = stories.map((s) => attachPolicy(s, text));
      } catch (x) {
        setBusy(false);
        setStage('form');
        return setError(x instanceof Error ? x.message : 'The app global policy could not be read.');
      }
    }
    if (protagonist.on && !lab) {
      try {
        const profile = await protagonistPreset.read(protagonist.password);
        stories = stories.map(s => applyProtagonist(s, profile));
      } catch (x) {
        setBusy(false);
        setStage('form');
        return setError(x instanceof Error ? x.message : 'The saved protagonist could not be read.');
      }
    }
    const useAuto = !lab && !useLocal && protectionMode === 'master' && masterUnlocked;
    const password = useAuto ? generateStorySecret() : secret.password;
    let r: VaultResult<ImportedVaults>;
    try {
      r = useLocal
        ? await importLocal(stories, result.media)
        : await importStories(
            { stories, media: result.media, password, recovery: useAuto ? false : secret.recovery },
            { onProgress: (e) => setRun((s) => applyImport(s, e)) },
          );
    } catch (err) {
      r = { ok: false, code: 'io', message: err instanceof Error ? err.message : 'Import failed unexpectedly.' };
    }
    if (!r.ok) {
      setBusy(false);
      setRun((s) => (s.steps.some((x) => x.status === 'failed') ? s : { ...s, steps: s.steps.map((x) => (x.status === 'running' ? { ...x, status: 'failed' as const } : x)) }));
      return setError(r.message);
    }
    if (useLocal) {
      setRun((s) => ({ ...s, verified: true, now: '', steps: s.steps.map((x) => (x.status === 'pending' || x.status === 'running' ? { ...x, status: 'done' as const } : x)) }));
    }
    let keyringFailed = false;
    if (useAuto) {
      for (const sid of r.value.ids) {
        try { await masterVault.putStorySecret(sid, password, 'password'); } catch { keyringFailed = true; }
      }
    }
    if (!lab && charLibReady && importCastToLib && result.stories.some((s) => s.cast.length > 0)) {
      try {
        const unlocked = await characterLibrary.ensureUnlocked(false);
        if (unlocked) {
          const mediaMap = new Map(result.media.map((m) => [m.id, m]));
          const resolveMedia = async (mid: string) => {
            const m = mediaMap.get(mid);
            if (!m) return null;
            const bytes = fromBase64(m.data);
            return bytes ? { type: m.type, bytes } : null;
          };
          let countChars = 0;
          for (const st of result.stories) {
            const res = await characterLibrary.importCastFromStory(st, resolveMedia);
            countChars += res.imported + res.updated;
          }
          setImportedCharsCount(countChars);
        }
      } catch { /* non-fatal */ }
    }
    setBusy(false);
    setProtagonist(noProtagonist); setPolicy(noPolicy); setSecret({ ...emptySecret });
    // If registering the auto-generated story key inside Master Vault failed, expose it in recoveryKey so the story is never orphaned!
    const finalOutcomes: ImportedVaults = keyringFailed
      ? { ...r.value, recoveryKey: password }
      : r.value;
    setOutcomes(finalOutcomes);
    setStage('done');
  };

  const warned = outcomes?.outcomes?.some((o) => o.upload === 'warning') ?? false;

  const details = result && !result.ok ? result.errors.filter((e) => e !== result.reason) : [];
  const links = result ? (result.ok ? result.links : result.links ?? []) : [];
  const locked = busy || stage === 'done';
  return (
    <VaultDialog title={prepared ? 'Import stories' : 'Import story package'} onClose={locked ? undefined : onClose} dismissible={!locked}>
      <div className="stack package-import" data-testid="package-import">
        {(!result || stage !== 'form' || !result.ok) && (!prepared || stage !== 'form') && <ImportSteps run={run} label="Import progress" />}
        {result && !result.ok && (
          <div role="alert" data-testid="package-errors">
            <p className="warn">{result.reason}</p>
            {details.length > 0 && <ul className="package-errors">{details.map((e, i) => <li key={i}>{e}</li>)}</ul>}
          </div>
        )}
        {result && (stage !== 'form' || !result.ok) && <LinksList links={links} verified={run.verified} />}
        {stage === 'import' && error && (
          <div className="stack">
            <p className="warn" role="alert">{error}</p>
            <div className="row tight wrap vault-actions">
              <button type="button" onClick={() => setStage('form')}>Back</button>
              <button type="button" className="ghost" onClick={onClose}>Close</button>
            </div>
          </div>
        )}
        {stage === 'done' && outcomes && (
          <div className="stack">
            <p role="status" className={warned ? 'warn' : undefined} data-testid="import-result">
              {lab ? `Imported into the lab (${outcomes.outcomes?.reduce((a, x) => a + x.images, 0) ?? 0} images). It is readable and fully logged.` : importMessage(outcomes)}
              {importedCharsCount > 0 ? ` Added ${importedCharsCount} ${importedCharsCount === 1 ? 'character' : 'characters'} & sprites to your Character Library.` : ''}
            </p>
            <div className="row tight wrap vault-actions">
              <button type="button" data-testid="import-done" onClick={() => onImported(outcomes.ids.length, outcomes.recoveryKey, outcomes)}>Done</button>
            </div>
          </div>
        )}
        {result?.ok && stage === 'form' && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); if (e.target !== e.currentTarget) return; void submit(); }}>
            <div className="note" data-testid="package-summary">
              <dl className="package-summary">
                {result.stories.map((s, i) => (
                  <Fragment key={i}>
                    <dt>Story</dt><dd data-testid="package-title">{s.title}</dd>
                    <dt>Images</dt><dd data-testid="package-counts">{kinds(s)}</dd>
                  </Fragment>
                ))}
                <dt>Total</dt><dd>{count(result.stats.images, 'image')}{prepared ? '' : ` of ${result.stats.limitImages} allowed`}</dd>
                {!prepared && <><dt>Size</dt><dd>{size(result.stats.originalBytes)} in the package{result.stats.optimizedImages > 0 ? `, ${size(result.stats.storedBytes)} after optimising ${result.stats.optimizedImages} ${result.stats.optimizedImages === 1 ? 'image' : 'images'}` : ''}; {size(result.stats.limitBytes)} allowed per story</dd></>}
              </dl>
              {result.warnings.length > 0 && <ul id={`${id}-warn`}>{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
            </div>
            {!lab && <PolicyOption value={policy} onChange={setPolicy} unencrypted={protectionMode === 'local' && !!importLocal} />}
            {!lab && <ProtagonistOption value={protagonist} onChange={setProtagonist} many={result.stories.length > 1} />}
            {!lab && (
              <ProtectionChoice
                mode={importLocal ? protectionMode : (protectionMode === 'local' ? (masterUnlocked ? 'master' : 'password') : protectionMode)}
                onModeChange={setProtectionMode}
                secret={secret}
                onSecretChange={setSecret}
                secure={secure}
                remoteOn={remoteOn}
                showRecovery={false}
                disabled={busy}
              />
            )}
            {!lab && charLibReady && result.stories.some((s) => s.cast.length > 0) && (
              <label className="switch">
                <input type="checkbox" checked={importCastToLib} onChange={(e) => setImportCastToLib(e.target.checked)} />
                <span>Also save cast ({result.stories.reduce((n, s) => n + s.cast.length, 0)}) &amp; linked sprites to Character Library</span>
              </label>
            )}
            {error && <p className="warn" role="alert">{error}</p>}
            <div className="row tight wrap vault-actions">
              <button type="submit" disabled={busy || (!lab && (!protectionReady(importLocal ? protectionMode : (protectionMode === 'local' ? 'password' : protectionMode), masterUnlocked, secret) || (protagonist.on && !protagonist.password) || !policyChoiceReady(policy)))}>{busy ? 'Importing…' : lab ? 'Import into lab' : protectionMode === 'local' && importLocal ? 'Import story' : 'Import and protect'}</button>
              <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
            </div>
          </form>
        )}
        {result?.ok && stage === 'form' && <LinksList links={links} verified={false} />}
        {(!result || !result.ok) && (
          <div className="row tight wrap vault-actions">
            <button type="button" className="ghost" onClick={onClose}>{result ? 'Close' : 'Cancel'}</button>
          </div>
        )}
      </div>
    </VaultDialog>
  );
}
