import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { attachPolicy, resolvePolicy } from '../core/appPolicy.ts';
import { DEFAULT_PROMPTS, PROMPT_LABELS } from '../core/defaults.ts';
import { EXPANSION_PACKS, resolveStoryPacks } from '../core/packs.ts';
import { Field } from './common.tsx';
import type { PlayStyle, Story } from '../core/types.ts';
import type { MediaExport } from '../core/storage.ts';
import type { PackageProgress, PackageResult } from '../core/storyPackage.ts';
import type { ImportedVaults, ImportInput, ImportOptions, VaultResult } from '../core/vaultTypes.ts';
import { noPolicy, policyChoiceReady, PolicyOption, type PolicyChoice } from './AppPolicyPanel.tsx';
import { ProtagonistOption, noProtagonist, type ProtagonistChoice } from './ProtagonistPanel.tsx';
import {
  applyProtagonist,
  buildReconciledProtagonist,
  defaultReconcileFields,
  PROTAGONIST_FIELDS,
  PROTAGONIST_LIMITS,
  protagonistPreset,
  type ProtagonistFieldKey,
  type ProtagonistFieldSource,
  type ProtagonistMergeMode,
  type ProtagonistProfile,
} from '../core/protagonist.ts';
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

type WritingEdits = Partial<Pick<Story['prompts'], 'system' | 'narrator'>>;

function ImportWriting({ story, edits, change }: { story: Story; edits?: WritingEdits; change: (next: WritingEdits) => void }) {
  const [open, setOpen] = useState(false);
  const packs = resolveStoryPacks(story);
  const active = EXPANSION_PACKS.filter((pack) => packs[pack.id]);
  const custom = (edits?.system ?? story.prompts.system) !== DEFAULT_PROMPTS.system || (edits?.narrator ?? story.prompts.narrator) !== DEFAULT_PROMPTS.narrator;
  const otherOverrides = (Object.keys(DEFAULT_PROMPTS) as (keyof Story['prompts'])[])
    .filter((k) => k !== 'system' && k !== 'narrator' && story.prompts[k] !== DEFAULT_PROMPTS[k]);
  return (
    <details className="settings-section import-writing" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><span>Writing &amp; packs · {story.title}</span><span className="section-detail">{custom ? 'Custom prompts' : `${active.length} packs`}</span></summary>
      {open && (
        <div className="settings-section-body stack">
          <p className="hint">Enabled: {active.map((p) => p.shortName).join(', ') || 'No packs'}. The narrator guide is {(story.narratorGuide ?? packs.dynamicCast) ? 'on' : 'off'}.</p>
          <p className="hint">Only the two writing blocks below will change. Perspective, player control, notes, menus, sheet rules and tool availability stay separate.</p>
          {!!otherOverrides.length && <p className="hint">Other custom templates kept from the package: {otherOverrides.map((k) => PROMPT_LABELS[k].label).join(', ')}. Review these after import in Writing → Custom prompts.</p>}
          {(['system', 'narrator'] as const).map((key) => (
            <Field key={key} label={key === 'system' ? 'System prompt' : 'Storyteller prompt'} hint={key === 'system' ? 'General storytelling principles, not play mode or application instructions.' : 'Voice, atmosphere and pacing. Avoid repeating pack instructions.'}>
              <textarea className="mono" rows={5} value={edits?.[key] ?? story.prompts[key]} onChange={(e) => change({ ...edits, [key]: e.target.value })} />
            </Field>
          ))}
          <div className="row tight wrap">
            <button type="button" className="ghost" onClick={() => change({})}>Reset to package</button>
            <button type="button" className="ghost" onClick={() => change({ system: DEFAULT_PROMPTS.system, narrator: DEFAULT_PROMPTS.narrator })}>Use app defaults</button>
          </div>
        </div>
      )}
    </details>
  );
}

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
  const [run, setRun] = useState<RunState>(() => newRun(!prepared, lab ? 'lab' : 'vault'));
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
  const [writing, setWriting] = useState<Record<string, WritingEdits>>({});
  const [secret, setSecret] = useState({ ...emptySecret });
  const [policy, setPolicy] = useState<PolicyChoice>(noPolicy);
  const [protagonist, setProtagonist] = useState<ProtagonistChoice>(noProtagonist);
  const [protagMode, setProtagMode] = useState<ProtagonistMergeMode>('reconcile');
  const [archiveInNotes, setArchiveInNotes] = useState(true);
  const [keepOldAlias, setKeepOldAlias] = useState(true);
  const [sheetSource, setSheetSource] = useState<'story' | 'saved'>('story');
  const [targetCastIds, setTargetCastIds] = useState<Record<number, string>>({});
  const [unlockedSaved, setUnlockedSaved] = useState<{ password: string; profile: ProtagonistProfile } | null>(null);
  const [unlockingSaved, setUnlockingSaved] = useState(false);
  const [fieldSources, setFieldSources] = useState<Record<number, Record<ProtagonistFieldKey, ProtagonistFieldSource>>>({});
  const [customOverrides, setCustomOverrides] = useState<Record<number, ProtagonistProfile>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const id = useId();
  const handleClose = () => {
    if (busy) return;
    setSecret({ ...emptySecret });
    setPolicy(noPolicy);
    setProtagonist(noProtagonist);
    setUnlockedSaved(null);
    setFieldSources({});
    setCustomOverrides({});
    setTargetCastIds({});
    onClose();
  };

  useEffect(() => {
    if (!protagonist.on || (unlockedSaved && unlockedSaved.password !== protagonist.password)) {
      setUnlockedSaved(null);
      setFieldSources({});
      setCustomOverrides({});
    }
  }, [protagonist.on, protagonist.password, unlockedSaved]);

  const conflictStories = result?.ok
    ? result.stories
        .map((story, idx) => ({
          idx,
          story,
          players: story.cast.filter((c) => c.isPlayer),
        }))
        .filter((x) => x.players.length > 0)
    : [];
  const hasProtagonistConflict = !lab && conflictStories.length > 0;

  const targetPlayerFor = (idx: number, story: Story) => {
    const players = story.cast.filter((c) => c.isPlayer);
    const chosenId = targetCastIds[idx];
    return players.find((c) => c.id === chosenId) ?? players[0];
  };

  const recomputeOverride = (
    idx: number,
    story: Story,
    saved: ProtagonistProfile,
    nextFields: Record<ProtagonistFieldKey, ProtagonistFieldSource>,
    archive: boolean,
    targetId?: string,
  ): ProtagonistProfile => {
    const players = story.cast.filter((c) => c.isPlayer);
    const player = players.find((c) => c.id === (targetId ?? targetCastIds[idx])) ?? players[0];
    return player
      ? buildReconciledProtagonist(player, saved, { fields: nextFields, archiveOriginalInNotes: archive })
      : saved;
  };

  const unlockForReconcile = async () => {
    if (!result?.ok || !protagonist.password || unlockingSaved) return;
    setUnlockingSaved(true);
    setError(null);
    try {
      const profile = await protagonistPreset.read(protagonist.password);
      if (!mountedRef.current) return;
      const nextSources: Record<number, Record<ProtagonistFieldKey, ProtagonistFieldSource>> = {};
      const nextOverrides: Record<number, ProtagonistProfile> = {};
      for (const { idx, story } of conflictStories) {
        const player = targetPlayerFor(idx, story);
        if (!player) continue;
        const defs = defaultReconcileFields(player, profile);
        nextSources[idx] = defs;
        nextOverrides[idx] = buildReconciledProtagonist(player, profile, { fields: defs, archiveOriginalInNotes: archiveInNotes });
      }
      setFieldSources(nextSources);
      setCustomOverrides(nextOverrides);
      setUnlockedSaved({ password: protagonist.password, profile });
    } catch (x) {
      if (mountedRef.current) setError(x instanceof Error ? x.message : 'The saved protagonist could not be read.');
    } finally {
      if (mountedRef.current) setUnlockingSaved(false);
    }
  };

  const updateArchiveFlag = (nextArchive: boolean) => {
    setArchiveInNotes(nextArchive);
    if (!unlockedSaved || !result?.ok) return;
    const nextOverrides: Record<number, ProtagonistProfile> = {};
    for (const { idx, story } of conflictStories) {
      const player = targetPlayerFor(idx, story);
      if (!player) continue;
      const src = fieldSources[idx] ?? defaultReconcileFields(player, unlockedSaved.profile);
      nextOverrides[idx] = recomputeOverride(idx, story, unlockedSaved.profile, src, nextArchive);
    }
    setCustomOverrides(nextOverrides);
  };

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
      } catch (err) {
        if (live) setRun((s) => endPackage(s, false));
        const detail = err instanceof Error && err.message ? ` ${err.message}` : '';
        if (live) setResult({ ok: false, reason: `This package could not be checked. Nothing was imported.${detail}`, errors: [] });
      }
    })();
    return () => { live = false; };
  }, [file, endpoint]);

  const submit = async () => {
    if (!result?.ok || busy) return;
    setBusy(true);
    setError(null);
    const useLocal = !lab && protectionMode === 'local' && !!importLocal;
    const baseSteps = newRun(!prepared, lab ? 'lab' : useLocal ? 'plain' : 'vault');
    setRun((s) => ({ ...baseSteps, steps: baseSteps.steps.map((x) => s.steps.find((o) => o.id === x.id && ['open', 'manifest', 'validate', 'images', 'link'].includes(x.id)) ?? x) }));
    setStage('import');
    let stories = result.stories.map((s) => writing[s.id] ? { ...s, prompts: { ...s.prompts, ...writing[s.id] } } : s);
    if (policy.on && !lab) {
      try {
        const text = await resolvePolicy(policy.password);
        if (!mountedRef.current) return;
        stories = stories.map((s) => attachPolicy(s, text));
      } catch (x) {
        if (!mountedRef.current) return;
        setBusy(false);
        setStage('form');
        return setError(x instanceof Error ? x.message : 'The app global policy could not be read.');
      }
    }
    if (protagonist.on && !lab) {
      try {
        const profile = unlockedSaved && unlockedSaved.password === protagonist.password
          ? unlockedSaved.profile
          : await protagonistPreset.read(protagonist.password);
        if (!mountedRef.current) return;
        stories = stories.map((s, idx) => {
          const players = s.cast.filter((c) => c.isPlayer);
          const selectedTargetId = players.length > 1
            ? (targetCastIds[idx] ?? players[0]?.id)
            : targetCastIds[idx];
          if (protagMode === 'reconcile' && players.length > 0) {
            return applyProtagonist(s, profile, {
              mode: 'reconcile',
              fields: fieldSources[idx],
              archiveOriginalInNotes: archiveInNotes,
              keepOldNameAsAlias: keepOldAlias,
              sheetSource,
              ...(customOverrides[idx] ? { override: customOverrides[idx] } : {}),
              ...(selectedTargetId ? { targetCastId: selectedTargetId } : {}),
            });
          }
          return applyProtagonist(s, profile, selectedTargetId ? { mode: 'replace', targetCastId: selectedTargetId } : undefined);
        });
      } catch (x) {
        if (!mountedRef.current) return;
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
            { onProgress: (e) => { if (mountedRef.current) setRun((s) => applyImport(s, e)); } },
          );
    } catch (err) {
      r = { ok: false, code: 'io', message: err instanceof Error ? err.message : 'Import failed unexpectedly.' };
    }
    if (!mountedRef.current) return;
    if (!r.ok) {
      setBusy(false);
      setRun((s) => (s.steps.some((x) => x.status === 'failed') ? s : { ...s, steps: s.steps.map((x) => (x.status === 'running' ? { ...x, status: 'failed' as const } : x)) }));
      return setError(r.message);
    }
    if (useLocal) {
      const sent = r.value.outcomes ?? [];
      const upload = sent.some((o) => o.upload === 'warning') ? 'warning' as const : sent.every((o) => o.upload === 'local-only') ? 'skipped' as const : 'done' as const;
      setRun((s) => ({ ...s, verified: true, now: '', steps: s.steps.map((x) => (x.status === 'pending' || x.status === 'running' ? { ...x, status: x.id === 'upload' ? upload : 'done' as const } : x)) }));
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
          if (mountedRef.current) setImportedCharsCount(countChars);
        }
      } catch { /* non-fatal */ }
    }
    if (!mountedRef.current) return;
    setBusy(false);
    setProtagonist(noProtagonist); setPolicy(noPolicy); setSecret({ ...emptySecret });
    setUnlockedSaved(null); setFieldSources({}); setCustomOverrides({}); setTargetCastIds({});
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
  const fieldLabel: Record<ProtagonistFieldKey, string> = {
    name: 'Name',
    role: 'Role',
    appearance: 'Appearance',
    personality: 'Personality',
    notes: 'Notes',
  };
  return (
    <VaultDialog title={prepared ? 'Import stories' : 'Import story package'} onClose={locked ? undefined : handleClose} dismissible={!locked} wide={!!unlockedSaved && protagMode === 'reconcile'}>
      <div className="stack package-import" data-testid="package-import">
        {(!result || stage !== 'form' || !result.ok) && (!prepared || stage !== 'form') && <ImportSteps run={run} label="Import progress" />}
        {!result && file && file.size > 20 * 1024 * 1024 && (
          <p className="hint" role="status">Large package ({size(file.size)}): checking and optimizing images may take a moment. Nothing is imported until you confirm.</p>
        )}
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
              <button type="button" className="ghost" onClick={handleClose}>Close</button>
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
            {result.stories.map((s) => (
              <ImportWriting key={s.id} story={s} edits={writing[s.id]} change={(next) => setWriting((prev) => ({ ...prev, [s.id]: next }))} />
            ))}
            {!lab && <PolicyOption value={policy} onChange={setPolicy} unencrypted={protectionMode === 'local' && !!importLocal} />}
            {!lab && <ProtagonistOption value={protagonist} onChange={setProtagonist} many={result.stories.length > 1} />}
            {hasProtagonistConflict && protagonist.on && (
              <div className="protag-reconcile" data-testid="protagonist-reconcile">
                <div className="protag-reconcile-head">
                  <strong>Protagonist conflict</strong>
                  <span className="hint">
                    {conflictStories.length === 1
                      ? `This story already defines ${conflictStories[0]!.players.map((p) => p.name).join(', ')}. Changes apply only to this imported story — your saved protagonist on the server stays untouched.`
                      : `${conflictStories.length} stories already define their own protagonist. Changes apply only to these imported stories — your saved protagonist stays untouched.`}
                  </span>
                </div>
                <div className="protag-reconcile-modes" role="radiogroup" aria-label="How to resolve protagonist conflict">
                  <label className={`protag-mode-opt${protagMode === 'reconcile' ? ' is-active' : ''}`}>
                    <input type="radio" name={`${id}-pmode`} checked={protagMode === 'reconcile'} onChange={() => setProtagMode('reconcile')} />
                    <span>
                      <strong>Reconcile for this story</strong>
                      <small>Use your saved name &amp; traits and keep the story&apos;s original protagonist details in Notes.</small>
                    </span>
                  </label>
                  <label className={`protag-mode-opt${protagMode === 'replace' ? ' is-active' : ''}`}>
                    <input type="radio" name={`${id}-pmode`} checked={protagMode === 'replace'} onChange={() => setProtagMode('replace')} />
                    <span>
                      <strong>Replace completely</strong>
                      <small>Overwrite the story&apos;s protagonist fields with your saved protagonist.</small>
                    </span>
                  </label>
                </div>

                {protagMode === 'reconcile' && (
                  <div className="protag-reconcile-opts">
                    <label className="switch">
                      <input type="checkbox" checked={archiveInNotes} onChange={(e) => updateArchiveFlag(e.target.checked)} />
                      <span>Save replaced story protagonist info in Notes (this story only)</span>
                    </label>
                    {conflictStories.some(({ story }) => !!story.sheets?.list.some((sh) => sh.isProtagonist)) && (
                      <>
                        <label className="switch">
                          <input type="checkbox" checked={keepOldAlias} onChange={(e) => setKeepOldAlias(e.target.checked)} />
                          <span>Keep original protagonist name as a sheet alias</span>
                        </label>
                        <div className="protag-sheet-choice">
                          <span className="label">Character sheet</span>
                          <div className="row tight wrap">
                            <button type="button" className={sheetSource === 'story' ? 'small-btn' : 'ghost small-btn'} aria-pressed={sheetSource === 'story'} onClick={() => setSheetSource('story')}>
                              Keep story sheet (renamed)
                            </button>
                            <button type="button" className={sheetSource === 'saved' ? 'small-btn' : 'ghost small-btn'} aria-pressed={sheetSource === 'saved'} onClick={() => setSheetSource('saved')}>
                              Use saved sheet
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                    {!unlockedSaved && (
                      <div className="row tight wrap">
                        <button
                          type="button"
                          className="ghost small-btn"
                          data-testid="protagonist-reconcile-unlock"
                          disabled={!protagonist.password || unlockingSaved || busy}
                          onClick={() => void unlockForReconcile()}
                        >
                          {unlockingSaved ? 'Unlocking…' : 'Preview & customize fields…'}
                        </button>
                        {!protagonist.password && <span className="hint">Enter your protagonist password above to preview &amp; edit fields.</span>}
                      </div>
                    )}
                    {unlockedSaved && (
                      <div className="protag-reconcile-editor" data-testid="protagonist-reconcile-editor">
                        {conflictStories.map(({ idx, story, players }) => {
                          const player = targetPlayerFor(idx, story);
                          if (!player) return null;
                          const sources = fieldSources[idx] ?? defaultReconcileFields(player, unlockedSaved.profile);
                          const current = customOverrides[idx] ?? recomputeOverride(idx, story, unlockedSaved.profile, sources, archiveInNotes);
                          const nameCollision = story.cast.some(
                            (c) => c.id !== player.id && c.name.trim().toLowerCase() === current.name.trim().toLowerCase(),
                          );
                          return (
                            <div key={idx} className="protag-reconcile-story">
                              {conflictStories.length > 1 && <strong className="protag-reconcile-story-title">{story.title}</strong>}
                              {players.length > 1 && (
                                <label className="field">
                                  <span className="label">Which protagonist to reconcile</span>
                                  <select
                                    value={player.id}
                                    onChange={(e) => {
                                      const nextId = e.target.value;
                                      setTargetCastIds((prev) => ({ ...prev, [idx]: nextId }));
                                      const nextPlayer = players.find((p) => p.id === nextId) ?? players[0]!;
                                      const defs = defaultReconcileFields(nextPlayer, unlockedSaved.profile);
                                      setFieldSources((prev) => ({ ...prev, [idx]: defs }));
                                      setCustomOverrides((prev) => ({
                                        ...prev,
                                        [idx]: recomputeOverride(idx, story, unlockedSaved.profile, defs, archiveInNotes, nextId),
                                      }));
                                    }}
                                  >
                                    {players.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
                                  </select>
                                </label>
                              )}
                              {PROTAGONIST_FIELDS.map((fk) => {
                                const src = sources[fk];
                                const setSrc = (nextSrc: ProtagonistFieldSource) => {
                                  const nextFields = { ...sources, [fk]: nextSrc };
                                  setFieldSources((prev) => ({ ...prev, [idx]: nextFields }));
                                  setCustomOverrides((prev) => ({
                                    ...prev,
                                    [idx]: recomputeOverride(idx, story, unlockedSaved.profile, nextFields, archiveInNotes),
                                  }));
                                };
                                const isMulti = fk !== 'name' && fk !== 'role';
                                return (
                                  <div key={fk} className="protag-field-card">
                                    <div className="protag-field-top">
                                      <span className="label">{fieldLabel[fk]}</span>
                                      <div className="protag-src-pills" role="group" aria-label={`${fieldLabel[fk]} source`}>
                                        <button type="button" className={src === 'saved' ? 'protag-pill is-on' : 'protag-pill'} onClick={() => setSrc('saved')}>Saved</button>
                                        <button type="button" className={src === 'story' ? 'protag-pill is-on' : 'protag-pill'} onClick={() => setSrc('story')}>Story</button>
                                        {fk !== 'name' && (
                                          <button type="button" className={src === 'merge' ? 'protag-pill is-on' : 'protag-pill'} onClick={() => setSrc('merge')}>Both</button>
                                        )}
                                      </div>
                                    </div>
                                    {isMulti ? (
                                      <textarea
                                        rows={fk === 'notes' ? 4 : 2}
                                        maxLength={PROTAGONIST_LIMITS[fk]}
                                        aria-label={`Reconciled ${fieldLabel[fk]}`}
                                        value={current[fk]}
                                        onChange={(e) => setCustomOverrides((prev) => ({ ...prev, [idx]: { ...current, [fk]: e.target.value } }))}
                                      />
                                    ) : (
                                      <input
                                        maxLength={PROTAGONIST_LIMITS[fk]}
                                        aria-label={`Reconciled ${fieldLabel[fk]}`}
                                        value={current[fk]}
                                        onChange={(e) => setCustomOverrides((prev) => ({ ...prev, [idx]: { ...current, [fk]: e.target.value } }))}
                                      />
                                    )}
                                    {fk === 'name' && nameCollision && (
                                      <p className="warn" role="alert">Another cast member is already named &ldquo;{current.name}&rdquo;. Adjust the name here for this story.</p>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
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
              <div className="stack tight">
                <label className="switch">
                  <input type="checkbox" checked={importCastToLib} onChange={(e) => setImportCastToLib(e.target.checked)} />
                  <span>Also save cast ({result.stories.reduce((n, s) => n + s.cast.length, 0)}) &amp; linked sprites to Character Library</span>
                </label>
                {importCastToLib && <p className="hint">If two profiles share a name and both have context rules, the library keeps its own profile. The story keeps the imported one.</p>}
              </div>
            )}
            {error && <p className="warn" role="alert">{error}</p>}
            <div className="row tight wrap vault-actions">
              <button type="submit" disabled={busy || (!lab && (!protectionReady(importLocal ? protectionMode : (protectionMode === 'local' ? 'password' : protectionMode), masterUnlocked, secret) || (protagonist.on && !protagonist.password) || !policyChoiceReady(policy)))}>{busy ? 'Importing…' : lab ? 'Import into lab' : protectionMode === 'local' && importLocal ? 'Import story' : 'Import and protect'}</button>
              <button type="button" className="ghost" disabled={busy} onClick={handleClose}>Cancel</button>
            </div>
          </form>
        )}
        {result?.ok && stage === 'form' && <LinksList links={links} verified={false} />}
        {(!result || !result.ok) && (
          <div className="row tight wrap vault-actions">
            <button type="button" className="ghost" onClick={handleClose}>{result ? 'Close' : 'Cancel'}</button>
          </div>
        )}
      </div>
    </VaultDialog>
  );
}
