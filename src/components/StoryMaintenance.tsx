import { Fragment, useEffect, useRef, useState } from 'react';
import type { PlayStyle, Story } from '../core/types.ts';
import type { MediaExport } from '../core/storage.ts';
import { MAX_IMPORT_BYTES } from '../core/storage.ts';
import { parseStoryImport } from '../core/storyImport.ts';
import { readStoryPackage } from '../core/storyPackage.ts';
import { planStoryUpdate, UPDATE_GROUPS, type StoryUpdatePlan, type UpdateGroup } from '../core/storyUpdate.ts';
import { reconciliationPages, sheetDifferences, type SheetReconciliation } from '../core/sheetReconcile.ts';
import { sheetAiModel } from '../core/sheetAi.ts';
import { resolveStoryPacks, EXPANSION_PACKS } from '../core/packs.ts';
import { PROMPT_LABELS } from '../core/defaults.ts';
import { Icon } from './icons.tsx';
import { VaultDialog } from './VaultDialog.tsx';
import './StoryMaintenance.css';

interface Props {
  story: Story;
  endpoint: string;
  onClose: () => void;
}

function SheetComparison({ name, before, after = '', open }: { name: string; before?: string; after?: string; open?: boolean }) {
  const rows = before ? sheetDifferences(before, after) : [];
  const detail = before === undefined ? 'New sheet' : rows.length ? `${rows.length} ${rows.length === 1 ? 'change' : 'changes'}` : 'Updated';
  return (
    <details className="settings-section" open={open}>
      <summary>{name}<span className="section-detail">{detail}</span></summary>
      <div className="maintenance-compare">
        {rows.length > 0 && <table aria-label={`Changes to ${name}`}>
          <thead><tr><th scope="col">Current</th><th scope="col">Proposed</th></tr></thead>
          <tbody>
            {rows.map((row, index) => (
              <Fragment key={index}>
                {row.section !== rows[index - 1]?.section && <tr><th colSpan={2}>{row.section}</th></tr>}
                <tr>
                  <td>{row.before || <span>Not listed</span>}</td>
                  <td>{row.after || <span className="warn-text">Removed</span>}</td>
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>}
        {before !== undefined ? (
          <details className="maintenance-full" open={!rows.length || undefined}>
            <summary>Full sheets</summary>
            <div>
              <div><strong>Current</strong><pre>{before || 'No entries'}</pre></div>
              <div><strong>Proposed</strong><pre>{after || 'No entries'}</pre></div>
            </div>
          </details>
        ) : <pre>{after}</pre>}
      </div>
    </details>
  );
}

export function ReconcileDialog({ story, endpoint, fallbackModel, onClose, run, apply }: Props & {
  fallbackModel: string;
  run: (signal: AbortSignal, progress: (page: number, total: number) => void) => Promise<{ preview: SheetReconciliation; base: Story }>;
  apply: (base: Story, preview: SheetReconciliation) => void;
}) {
  const [count] = useState(() => reconciliationPages(story).length);
  const [review, setReview] = useState<Awaited<ReturnType<typeof run>> | null>(null);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const reviewStart = useRef<HTMLParagraphElement>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => { if (review) reviewStart.current?.focus(); }, [review]);
  const start = async () => {
    if (active.current) return;
    const ac = new AbortController();
    active.current = ac;
    setError('');
    try {
      setReview(await run(ac.signal, (page, total) => setProgress(`Reading the story · ${page} of ${total}`)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sheet reconciliation failed. Your sheets were not changed.');
    } finally {
      active.current = null;
      setProgress('');
    }
  };
  return (
    <VaultDialog title="Reconcile sheets" onClose={onClose} dismissible={!progress} wide>
      <div className="maintenance">
        <div className="stack maintenance-body">
          {!review && <>
            <p>Compare your sheets with <strong>{story.turns.length} {story.turns.length === 1 ? 'turn' : 'turns'}</strong>, including the opening and earlier chapters. Only selected replies count.</p>
            <p className="maintenance-cost"><strong>{count} billable {count === 1 ? 'request' : 'requests'}</strong> · {sheetAiModel(story, endpoint, fallbackModel)}</p>
            <p className="note">Sheet AI reads the saved passages and eligible sheets. Locked fields, archived sheets and sheets with AI updates off are protected. You review changes before applying them.</p>
          </>}
          {progress && <p role="status">{progress}</p>}
          {review && <>
            <p role="status" ref={reviewStart} tabIndex={-1}>{review.preview.changes.length
              ? `Review the proposed changes to ${review.preview.changes.length} ${review.preview.changes.length === 1 ? 'sheet' : 'sheets'} before applying them.`
              : 'No corrections proposed. You can mark these turns as read.'}</p>
            {review.preview.incomplete && <p className="warn" role="alert">
              Read {review.preview.incomplete.done} of {review.preview.incomplete.total} parts. {review.preview.incomplete.reason} You can apply what was found; the remaining turns stay unread.
            </p>}
            {review.preview.changes.map(change => (
              <SheetComparison key={change.id} name={change.sheetName} before={change.before} after={change.after}
                open={review.preview.changes.length === 1 || undefined} />
            ))}
            {review.preview.skipped.length > 0 && <details className="settings-section">
              <summary>Skipped edits: {review.preview.skipped.length}</summary>
              <div className="settings-section-body"><pre>{review.preview.skipped.join('\n')}</pre></div>
            </details>}
            {story !== review.base && <p role="alert" className="warn">The story changed. Discard this review and run Reconcile again.</p>}
          </>}
          {error && <p className="warn" role="alert">{error}</p>}
        </div>
        <div className="row tight maintenance-actions">
          {progress ? <button type="button" onClick={() => active.current?.abort()}>Stop reconciliation</button>
            : review ? <button type="button" disabled={story !== review.base} onClick={() => {
              try { apply(review.base, review.preview); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the corrections.'); }
            }}>{review.preview.changes.length ? 'Apply corrections' : review.preview.incomplete ? 'Close' : 'Mark as read'}</button>
              : <button type="button" onClick={() => void start()}>Review all turns</button>}
          {!progress && <button type="button" className="ghost" onClick={onClose}>{review ? 'Discard' : 'Cancel'}</button>}
        </div>
      </div>
    </VaultDialog>
  );
}

const KEEP_LABELS: Record<UpdateGroup, string> = {
  writing: 'Writing', characters: 'Character profiles', rules: 'Local rules', codex: 'Codex entries', settings: 'Settings and packs', images: 'Images',
};

export function UpdateStoryDialog({ story, endpoint, playStyle, onClose, apply }: Props & {
  playStyle: PlayStyle;
  apply: (base: Story, incoming: Story, media: MediaExport[], keep: ReadonlySet<UpdateGroup>) => Promise<void>;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [filename, setFilename] = useState('');
  const [input, setInput] = useState<{ base: Story; incoming: Story; media: MediaExport[]; plan: StoryUpdatePlan; notices: string[] } | null>(null);
  const [keep, setKeep] = useState<ReadonlySet<UpdateGroup>>(new Set());
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const read = async (file: File) => {
    setStatus('Checking the package…');
    setFilename(file.name);
    setInput(null);
    setError('');
    try {
      const zip = /\.zip$/i.test(file.name);
      if (!zip && file.size > MAX_IMPORT_BYTES) throw new Error('Choose a JSON file under 64 MB.');
      const result = zip ? await readStoryPackage(file, { endpoint, playStyle, onProgress: p => {
        if (p.phase === 'images') setStatus(`Checking artwork · ${p.done} of ${p.total}`);
      } }) : parseStoryImport(await file.text(), undefined, endpoint, playStyle);
      if (!result.ok) throw new Error([result.reason, ...result.errors.slice(0, 5)].join('\n'));
      const [incoming] = result.stories;
      if (result.stories.length !== 1 || !incoming) throw new Error('Choose a package containing exactly one story.');
      setKeep(new Set());
      setInput({ base: story, incoming, media: result.media, plan: planStoryUpdate(story, incoming), notices: result.warnings });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the package. Choose a valid story JSON or ZIP.');
    } finally {
      setStatus('');
    }
  };
  const toggleKeep = (group: UpdateGroup, on: boolean) => {
    if (!input) return;
    const next = new Set(keep);
    if (on) next.add(group); else next.delete(group);
    try {
      setInput({ ...input, plan: planStoryUpdate(input.base, input.incoming, next) });
      setKeep(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The story could not be compared.');
    }
  };
  const submit = async () => {
    if (status || !input) return;
    setStatus('Saving this story…');
    setError('');
    try {
      await apply(input.base, input.incoming, input.media, keep);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The story could not be updated.');
    } finally {
      setStatus('');
    }
  };
  const preview = input?.plan;
  const next = preview?.story;
  const groups = preview ? UPDATE_GROUPS.filter(g => preview.unknown[g]?.length) : [];
  const notices = input ? [...input.plan.warnings, ...input.notices] : [];
  const changedPrompts = next && input ? (Object.keys(next.prompts) as (keyof Story['prompts'])[]).filter(k => next.prompts[k] !== input.base.prompts[k]) : [];
  const packs = next && resolveStoryPacks(next);
  const schedule = next?.sheets?.settings;
  const frequency = !packs?.sheets || !schedule ? 'Off' : {
    direct: 'Direct narrator edits', narrator: 'Narrator calls Sheet AI', manual: 'Manual', every: 'After every reply', interval: `Every ${schedule.every} replies`,
  }[schedule.updates];
  return (
    <VaultDialog title="Update from package" onClose={onClose} dismissible={!status} wide>
      <div className="maintenance">
        <div className="stack maintenance-body">
          <p>Update <strong>{story.title}</strong> without restarting. Keep your turns, alternatives, chapters, scene, models and spending.</p>
          <div className="maintenance-file">
            <button type="button" className="ghost" disabled={!!status} onClick={() => picker.current?.click()}>
              <Icon kind="import" size={18} />{filename ? 'Change file' : 'Choose package'}
            </button>
            <input type="file" ref={picker} hidden accept=".json,.zip,application/json,application/zip" onChange={e => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void read(file);
            }} />
            <span className="note">{filename || 'Story JSON or ZIP'}</span>
          </div>
          {status && <p role="status">{status}</p>}
          {input && preview && next && packs && <>
            <div className="maintenance-edition">
              <h3>{next.title}</h3>
              <p className="note">Cast: {next.cast.length} · Codex: {next.codex.length} · Rules: {next.localRules?.length ?? 0} · Images: {input.media.length}</p>
            </div>
            <p className="note"><strong>Active packs:</strong> {EXPANSION_PACKS.filter(p => packs[p.id]).map(p => p.shortName).join(', ') || 'None'}<br />
              <strong>Sheet updates:</strong> {frequency}</p>
            {groups.length > 0 && <fieldset className="maintenance-keep">
              <legend>Keep your version of…</legend>
              <p className="note">SillyNexus has no record of the package you started from for these, so it cannot tell which changes are yours. Anything left unticked will follow the new package.</p>
              {groups.map(group => {
                const labels = preview.unknown[group]!;
                return <label key={group}>
                  <input type="checkbox" checked={keep.has(group)} onChange={e => toggleKeep(group, e.target.checked)} />
                  <span><strong>{KEEP_LABELS[group]}</strong> <span className="note">{labels.slice(0, 8).join(', ')}{labels.length > 8 ? ` and ${labels.length - 8} more` : ''}</span></span>
                </label>;
              })}
            </fieldset>}
            {preview.addedCast.length > 0 && <p>New cast: {preview.addedCast.join(', ')}</p>}
            {next.sheets?.list.map(sheet => {
              const previous = input.base.sheets?.list.find(s => s.id === sheet.id);
              return previous?.text === sheet.text ? null
                : <SheetComparison key={sheet.id} name={sheet.name} before={previous?.text} after={sheet.text} />;
            })}
            {preview.protectedSheets.length > 0 && <p>Kept current values: {preview.protectedSheets.join(', ')}</p>}
            {preview.protectedRecords.length > 0 && <p>Kept Codex text: {preview.protectedRecords.join(', ')}</p>}
            <details className="settings-section">
              <summary>Premise and writing{changedPrompts.length > 0 && <span className="section-detail">{changedPrompts.length} edited</span>}</summary>
              <div className="stack settings-section-body">
                <pre>{next.premise}</pre>
                {changedPrompts.map(k => <div key={k}><strong>{PROMPT_LABELS[k].label}</strong><pre>{next.prompts[k]}</pre></div>)}
              </div>
            </details>
            {notices.length > 0 && <ul className="maintenance-notices note">
              {notices.map((w, i) => <li key={i}>{w}</li>)}
            </ul>}
            {story !== input.base && !status && <p className="warn" role="alert">The story changed. Select the file again to refresh the comparison.</p>}
          </>}
          {error && <p className="warn" role="alert">{error}</p>}
        </div>
        <div className="row tight maintenance-actions">
          {input && <button type="button" disabled={!!status || story !== input.base} onClick={() => void submit()}>Apply update</button>}
          <button type="button" className="ghost" disabled={!!status} onClick={onClose}>Cancel</button>
          <span className="hint">No AI calls</span>
        </div>
      </div>
    </VaultDialog>
  );
}
