import { useEffect, useRef, useState } from 'react';
import { attachPolicy, resolvePolicy } from '../core/appPolicy.ts';
import { castToLibrary, characterLibrary } from '../core/characterLibrary.ts';
import { checkBulkItem, importBulkItem, newBulkItem, sameTitle, type BulkItem, type BulkSaved, type BulkTarget } from '../core/importFile.ts';
import { generateStorySecret, masterVault } from '../core/masterVault.ts';
import { applyProtagonist, protagonistPreset } from '../core/protagonist.ts';
import type { MediaExport } from '../core/storage.ts';
import { writeNames } from '../core/storyUpdate.ts';
import type { PlayStyle, Story } from '../core/types.ts';
import type { ImportedVaults, ImportInput, ImportOptions, VaultResult } from '../core/vaultTypes.ts';
import { whenFree } from '../core/whenFree.ts';
import { noPolicy, policyChoiceReady, PolicyOption, type PolicyChoice } from './AppPolicyPanel.tsx';
import { STAGES } from './ImportProgress.tsx';
import { defaultConflict, ProtagonistConflict } from './ProtagonistConflict.tsx';
import { noProtagonist, ProtagonistOption, type ProtagonistChoice } from './ProtagonistPanel.tsx';
import { initialProtectionMode, ProtectionChoice, protectionReady, type ProtectionMode } from './ProtectionChoice.tsx';
import { emptySecret, VaultDialog } from './VaultDialog.tsx';
import './BulkImportDialog.css';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const stories = (n: number) => count(n, 'story', 'stories');
const left = (it: BulkItem) => it.titles.length - it.saved.length;
const open = (it: BulkItem) => it.state === 'ready' || it.state === 'failed';

const STATE: Record<BulkItem['state'], [icon: string, word: string]> = {
  checking: ['…', 'Checking'], ready: ['○', 'Ready'], problem: ['✗', 'Cannot be imported'], skipped: ['–', 'Not a story'],
  working: ['…', 'Importing'], done: ['✓', 'Imported'], failed: ['✗', 'Not imported'],
};

function Row({ item, twin, locked, onChoose }: { item: BulkItem; twin?: string; locked: boolean; onChoose: (on: boolean) => void }) {
  const ref = useRef<HTMLLIElement>(null);
  const working = item.state === 'working';
  useEffect(() => { if (working) ref.current?.scrollIntoView({ block: 'nearest' }); }, [working]);
  const [icon, word] = item.state === 'ready' && !item.chosen ? ['–', 'Left out'] : STATE[item.state];
  const title = item.titles.length > 1 ? `${item.titles[0]} and ${item.titles.length - 1} more` : item.titles[0] ?? item.file.name;
  const facts = [
    ...(item.titles.length ? [item.file.name] : []),
    ...(item.titles.length > 1 ? [stories(item.titles.length)] : []),
    ...(item.sealed ? ['encrypted, keeps its own password'] : []),
    ...(item.characters ? [count(item.characters, 'character')] : []),
    ...(item.images ? [count(item.images, 'image')] : []),
  ];
  // The first line is a general reason; the second usually names the exact fault.
  const [main, more] = [item.problems.slice(0, 2), item.problems.slice(2)];
  return (
    <li ref={ref} className={`bulk-row bulk-${item.state}`} data-testid="bulk-row" data-state={item.state}>
      {!locked && open(item)
        ? <label className="switch bulk-title"><input type="checkbox" checked={item.chosen} onChange={(e) => onChoose(e.target.checked)} /><strong>{title}</strong></label>
        : <strong className="bulk-title">{title}</strong>}
      <span className="bulk-state"><span aria-hidden="true">{icon}</span> {word}</span>
      <div className="bulk-detail">
        {facts.length > 0 && <p className="hint">{facts.join(' · ')}</p>}
        {working && item.now && <p className="hint">{item.now}</p>}
        {item.exists && open(item) && <p className="hint">A story with this title is already in your library. To play it again, open it and start a new playthrough. Tick it only if you want a separate copy.</p>}
        {twin && open(item) && <p className="hint">Same title as {twin}.</p>}
        {item.state === 'failed' && item.saved.length > 0 && <p className="hint">{stories(item.saved.length)} of {item.titles.length} from this file already imported.</p>}
        {main.map((x, i) => <p key={i} className="warn-text">{x}</p>)}
        {more.length > 0 && <details><summary>{count(more.length, 'more detail')}</summary><ul>{more.map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
        {item.notes.length > 0 && <details><summary>{count(item.notes.length, 'note')}</summary><ul>{item.notes.map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
      </div>
    </li>
  );
}

interface Props {
  files: File[];
  endpoint: string;
  playStyle?: PlayStyle;
  /** Titles already in the library. */
  library: readonly string[];
  masterUnlocked: boolean;
  encryptByDefault?: boolean;
  remoteOn: boolean;
  secure: boolean;
  importStories: (input: ImportInput, opts?: ImportOptions) => Promise<VaultResult<ImportedVaults>>;
  importLocal: (stories: Story[], media: MediaExport[]) => Promise<VaultResult<ImportedVaults>>;
  importEncrypted: (text: string) => Promise<VaultResult<{ id: string; title: string }>>;
  remove: (id: string) => Promise<VaultResult<unknown>>;
  showRecoveryKey: (key: string, label: string) => void;
  /** `report` sums up the import, or is null when nothing was imported. */
  onClose: (report: string | null) => void;
}

/** Checks many files (nothing is created), then imports the chosen ones one by one under the same options. */
export function BulkImportDialog(p: Props) {
  const [items, setItems] = useState<BulkItem[]>(() => p.files.map(newBulkItem));
  const [stage, setStage] = useState<'check' | 'form' | 'import' | 'done'>('check');
  const [mode, setMode] = useState<ProtectionMode>(() => initialProtectionMode(p.masterUnlocked, p.encryptByDefault));
  const [secret, setSecret] = useState({ ...emptySecret });
  const [policy, setPolicy] = useState<PolicyChoice>(noPolicy);
  const [protagonist, setProtagonist] = useState<ProtagonistChoice>(noProtagonist);
  const [conflict, setConflict] = useState(defaultConflict);
  const libraryReady = p.masterUnlocked || characterLibrary.getSnapshot().unlocked;
  const [castToo, setCastToo] = useState(libraryReady);
  const [characters, setCharacters] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState({ done: 0, total: 0 });
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const mounted = useRef(true);
  const update = (id: number, next: Partial<BulkItem>) => { if (mounted.current) setItems((all) => all.map((x) => (x.id === id ? { ...x, ...next } : x))); };
  const options = { endpoint: p.endpoint, playStyle: p.playStyle };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      const known = new Set(p.library.map(sameTitle));
      for (const it of p.files.map(newBulkItem)) {
        const checked = await checkBulkItem(it, known, options);
        if (!live) return;
        update(it.id, checked);
      }
      setStage('form');
    })();
    return () => { live = false; };
  }, [p.files]);

  useEffect(() => {
    setMode((prev) => {
      if (p.masterUnlocked && prev !== 'master') return 'master';
      if (!p.masterUnlocked && prev === 'master') return p.encryptByDefault && p.secure ? 'password' : 'local';
      return prev;
    });
  }, [p.masterUnlocked, p.encryptByDefault, p.secure]);

  // Closing the tab halfway would leave the rest of the list unimported without a word.
  useEffect(() => {
    if (stage !== 'import') return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [stage]);

  const bad = (x: BulkItem) => x.state === 'failed' || x.state === 'problem';
  const listed = items.filter((x) => x.state !== 'skipped');
  // Once finished, what needs attention comes first.
  const shown = stage === 'done' ? [...listed.filter(bad), ...listed.filter((x) => !bad(x))] : listed;
  const skipped = items.filter((x) => x.state === 'skipped');
  const selectable = items.filter(open);
  const chosen = selectable.filter((x) => x.chosen);
  const total = chosen.reduce((n, x) => n + left(x), 0);
  const plain = chosen.filter((x) => !x.sealed);
  const conflicts = plain.reduce((n, x) => n + x.protagonists, 0);
  const cast = plain.reduce((n, x) => n + x.characters, 0);
  const twinOf = (it: BulkItem) => items.find((x) => x.id < it.id && open(x) && !x.sealed && !it.sealed && x.titles.some((t) => it.titles.some((u) => sameTitle(u) === sameTitle(t))))?.file.name;
  const ready = total > 0 && (plain.length === 0 || (protectionReady(mode, p.masterUnlocked, secret) && !(protagonist.on && !protagonist.password) && policyChoiceReady(policy)));

  const start = async () => {
    if (!ready || stage !== 'form') return;
    setError(null);
    setStage('import');
    let rules: Awaited<ReturnType<typeof resolvePolicy>> | null = null;
    let profile: Awaited<ReturnType<typeof protagonistPreset.read>> | null = null;
    try {
      if (policy.on && plain.length) rules = await resolvePolicy(policy.password);
      if (protagonist.on && plain.length) profile = await protagonistPreset.read(protagonist.password);
    } catch (e) {
      if (!mounted.current) return;
      setStage('form');
      return setError(e instanceof Error ? e.message : 'The app global policy or the saved protagonist could not be read.');
    }

    const target: BulkTarget = {
      async sealed(text) {
        const r = await whenFree(() => p.importEncrypted(text));
        return r.ok ? {} : { error: r.message };
      },
      async story(source, media, say) {
        let story = source;
        if (rules) story = attachPolicy(story, rules);
        if (profile) {
          const players = story.cast.filter((c) => c.isPlayer);
          const pick = players.length > 1 ? { targetCastId: players[0]!.id } : {};
          story = applyProtagonist(story, profile, conflict.mode === 'reconcile' && players.length
            ? { mode: 'reconcile', archiveOriginalInNotes: conflict.archive, keepOldNameAsAlias: conflict.alias, sheetSource: conflict.sheet, ...pick }
            : { mode: 'replace', ...pick });
        }
        story = writeNames(story);
        const auto = mode === 'master';
        if (auto && !masterVault.getSnapshot().unlocked) return { error: 'Your Master Vault was locked, so the import stopped here. Unlock it and import the rest.', stop: true };
        const password = auto ? generateStorySecret() : secret.password;
        say('Saving');
        const r = mode === 'local'
          ? await p.importLocal([story], media)
          : await whenFree(() => p.importStories({ stories: [story], media, password, recovery: false }, {
              onProgress: (e) => { if (e.status === 'running') say(`${STAGES[e.step]}${e.total ? ` · ${Math.min((e.done ?? 0) + 1, e.total)} of ${e.total}` : ''}`); },
            }));
        if (!r.ok) return { error: r.message };
        const out: BulkSaved = {};
        if (auto) {
          for (const id of r.value.ids) {
            try { await masterVault.putStorySecret(id, password, 'password'); } catch {
              // Without its random key in the vault the copy could never be opened: take it back, or show the key.
              const back = await whenFree(() => p.remove(id));
              if (back.ok) return { error: 'Its key could not be stored in your Master Vault, so it was not kept.', stop: true };
              p.showRecoveryKey(password, `Could not register this key in your Master Vault. Save this password to unlock “${story.title}”!`);
              out.stop = true;
            }
          }
        }
        const warned = r.value.outcomes?.find((o) => o.upload === 'warning');
        if (warned) out.note = `Saved on this device, but the server copy did not finish${warned.message ? `: ${warned.message}` : ''}. It will sync later.`;
        if (castToo && libraryReady && source.cast.length) {
          try {
            const added = await castToLibrary([source], media);
            if (mounted.current) setCharacters((n) => n + added.count);
            if (added.notes.length) out.note = [out.note, ...added.notes].filter(Boolean).join(' ');
          } catch {
            out.note = [out.note, 'Its characters could not be added to your Character Library.'].filter(Boolean).join(' ');
          }
        }
        return out;
      },
    };

    stop.current = false;
    setStopping(false);
    setRun({ done: 0, total: chosen.length });
    for (const [i, it] of chosen.entries()) {
      if (stop.current || !mounted.current) break;
      update(it.id, { state: 'working', problems: [], now: '' });
      const r = await importBulkItem(it, target, options, (now) => update(it.id, { now }));
      update(it.id, r.item);
      if (mounted.current) setRun({ done: i + 1, total: chosen.length });
      if (r.stop) stop.current = true;
    }
    if (mounted.current) setStage('done');
  };

  const saved = items.reduce((n, x) => n + x.saved.length, 0);
  const failed = items.filter((x) => x.state === 'failed').length;
  const waiting = items.filter((x) => x.state === 'ready' && x.chosen).length;
  const report = saved === 0 ? null : `Imported ${stories(saved)}.${characters ? ` Added ${count(characters, 'character')} to your Character Library.` : ''}${failed ? ` ${count(failed, 'file')} could not be imported completely.` : ''}${waiting ? ` ${count(waiting, 'file')} left without importing.` : ''}`;
  const close = () => {
    if (stage === 'import') return;
    setSecret({ ...emptySecret });
    p.onClose(report);
  };
  const checkedCount = items.filter((x) => x.state !== 'checking').length;
  const bar = stage === 'check' ? { done: checkedCount, total: items.length } : run;
  const working = items.find((x) => x.state === 'working');

  return (
    <VaultDialog title="Import several stories" wide onClose={stage === 'import' ? undefined : close} dismissible={stage === 'check' || stage === 'form'}>
      <form className="stack package-import bulk-import" data-testid="bulk-import" data-stage={stage} onSubmit={(e) => { e.preventDefault(); if (e.target === e.currentTarget) void start(); }}>
        {(stage === 'check' || stage === 'import') && (
          <div className="stack tight">
            <div className="import-bar" role="progressbar" aria-label={stage === 'check' ? 'Checking files' : 'Importing files'} aria-valuemin={0} aria-valuemax={bar.total} aria-valuenow={bar.done}>
              <div className="import-bar-fill" style={{ transform: `scaleX(${bar.total ? bar.done / bar.total : 0})` }} />
            </div>
            <p className="hint" role="status">
              {stage === 'check' ? `Checking ${Math.min(bar.done + 1, bar.total)} of ${bar.total}. Nothing is imported yet.`
                : `Importing ${Math.min(bar.done + 1, bar.total)} of ${bar.total}${working ? `: ${working.titles[0] ?? working.file.name}` : ''}${stopping ? '. Stopping after this file…' : ''}`}
            </p>
          </div>
        )}
        {stage === 'done' && (
          <p role="status" className={failed || waiting ? 'warn' : undefined} data-testid="bulk-result">{report ?? 'Nothing was imported.'}</p>
        )}
        {stage === 'form' && selectable.length > 1 && (
          <label className="switch">
            <input type="checkbox" checked={chosen.length === selectable.length} onChange={(e) => setItems((all) => all.map((x) => (open(x) ? { ...x, chosen: e.target.checked } : x)))} />
            <span>Select all ({selectable.length})</span>
          </label>
        )}
        {shown.length > 0 && (
          <ul className="bulk-list" tabIndex={0} aria-label="Files to import">
            {shown.map((it) => <Row key={it.id} item={it} twin={twinOf(it)} locked={stage !== 'form'} onChoose={(on) => update(it.id, { chosen: on })} />)}
          </ul>
        )}
        {stage !== 'check' && shown.length === 0 && <p className="warn" role="alert">None of these files holds a story. Choose .zip packages, .json stories or character cards (.png or .json).</p>}
        {skipped.length > 0 && <p className="hint" data-testid="bulk-skipped">{count(skipped.length, 'file')} left out because {skipped.length === 1 ? 'it holds' : 'they hold'} no story: {skipped.slice(0, 5).map((x) => x.file.name).join(', ')}{skipped.length > 5 ? '…' : ''}</p>}
        {stage === 'form' && plain.length > 0 && (
          <>
            <p className="note">These options apply to every story you import now. You can change each one later in its settings.</p>
            <PolicyOption value={policy} onChange={setPolicy} unencrypted={mode === 'local'} />
            <ProtagonistOption value={protagonist} onChange={setProtagonist} many />
            {protagonist.on && conflicts > 0 && (
              <ProtagonistConflict
                many
                intro={`${stories(conflicts)} already ${conflicts === 1 ? 'defines its' : 'define their'} own protagonist. Changes apply only to the imported copies — your saved protagonist stays untouched.`}
                hasSheet={plain.some((x) => x.protagonistSheet)}
                value={conflict}
                onChange={setConflict}
              />
            )}
            <ProtectionChoice mode={mode} onModeChange={setMode} secret={secret} onSecretChange={setSecret} secure={p.secure} remoteOn={p.remoteOn} showRecovery={false} />
            {mode === 'password' && <p className="hint">All of them share this password. You can change it for each story later.</p>}
            {libraryReady && cast > 0 && (
              <label className="switch">
                <input type="checkbox" checked={castToo} onChange={(e) => setCastToo(e.target.checked)} />
                <span>Also save cast ({cast}) &amp; linked sprites to Character Library</span>
              </label>
            )}
          </>
        )}
        {error && <p className="warn" role="alert">{error}</p>}
        <div className="row tight wrap vault-actions">
          {stage === 'form' && shown.length > 0 && <button type="submit" disabled={!ready}>{total ? `Import ${stories(total)}` : 'Import'}</button>}
          {stage === 'import' && <button type="button" className="ghost" disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>Stop after this file</button>}
          {stage === 'done' && failed + waiting > 0 && <button type="button" className="ghost" onClick={() => setStage('form')}>Import the rest…</button>}
          {stage === 'done' && <button type="button" onClick={close}>Done</button>}
          {(stage === 'check' || stage === 'form') && <button type="button" className="ghost" onClick={close}>{saved ? 'Close' : 'Cancel'}</button>}
        </div>
      </form>
    </VaultDialog>
  );
}
