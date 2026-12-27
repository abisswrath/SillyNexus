import type { PackageLink, PackageProgress } from '../core/storyPackage.ts';
import type { ImportedVaults, ImportProgress as ImportEvent, ImportStepId } from '../core/vaultTypes.ts';
import './ImportProgress.css';

export type StepStatus = 'pending' | 'running' | 'done' | 'warning' | 'failed' | 'skipped';
export type StepId = 'open' | 'manifest' | 'validate' | 'images' | 'link' | ImportStepId;

export interface Step {
  id: StepId;
  label: string;
  status: StepStatus;
  done?: number;
  total?: number;
  message?: string;
}

export interface RunState {
  steps: Step[];
  /** The item being worked on now (a package path or a stage), never story text. */
  now: string;
  /** Set when the 'verify' step finished: the links list is then shown as verified. */
  verified: boolean;
  story: number;
  stories: number;
}

const PACKAGE_STEPS: Array<[StepId, string]> = [
  ['open', 'Open the package'],
  ['manifest', 'Read story.json'],
  ['validate', 'Validate the story'],
  ['images', 'Check images'],
  ['link', 'Link images'],
];
const IMPORT_STEPS: Array<[StepId, string]> = [
  ['encrypt', 'Encrypt images and story'],
  ['save-images', 'Save images on this device'],
  ['verify', 'Verify the saved copy'],
  ['save-story', 'Save the story record'],
  ['upload', 'Upload to the server'],
  ['confirm', 'Confirm on the server'],
];
const LAB_IMPORT_STEPS: Array<[StepId, string]> = [
  ['save-images', 'Upload images to the lab'],
  ['save-story', 'Save the story in the lab'],
  ['verify', 'Read it back from the server'],
];
const PLAIN_IMPORT_STEPS: Array<[StepId, string]> = [
  ['save-images', 'Save images on this device'],
  ['save-story', 'Save the story on this device'],
  ['upload', 'Copy to your server'],
];
const STEPS = { vault: IMPORT_STEPS, lab: LAB_IMPORT_STEPS, plain: PLAIN_IMPORT_STEPS };
const SIGNED_OUT = 'Not signed in: it will sync when you sign in.';

export const newRun = (withPackage: boolean, target: keyof typeof STEPS = 'vault'): RunState => ({
  steps: [...(withPackage ? PACKAGE_STEPS : []), ...STEPS[target]].map(([id, label]) => ({ id, label, status: 'pending' as const })),
  now: '',
  verified: false,
  story: 1,
  stories: 1,
});

const patch = (run: RunState, id: StepId, p: Partial<Step>): RunState => ({
  ...run,
  steps: run.steps.map((s) => (s.id === id ? { ...s, ...p } : s)),
});

const finishBefore = (run: RunState, id: StepId): RunState => {
  const at = run.steps.findIndex((s) => s.id === id);
  return { ...run, steps: run.steps.map((s, i) => (i < at && (s.status === 'pending' || s.status === 'running') ? { ...s, status: 'done' as const } : s)) };
};

export function applyPackage(run: RunState, p: PackageProgress): RunState {
  const id: StepId = p.phase === 'opening' ? 'open' : p.phase === 'manifest' ? 'manifest' : p.phase === 'validate' ? 'validate' : p.phase === 'images' ? 'images' : 'link';
  let next = finishBefore(run, id);
  if (p.phase === 'images') {
    const finished = p.done >= p.total && p.path === undefined;
    next = patch(next, id, { status: finished ? 'done' : 'running', done: p.done, total: p.total });
    return { ...next, now: p.path ?? '' };
  }
  if (p.phase === 'link') return { ...patch(next, id, { status: 'done' }), now: '' };
  return { ...patch(next, id, { status: 'running' }), now: '' };
}

/** The package check ended: everything is done, or the running step failed. */
export function endPackage(run: RunState, ok: boolean, message?: string): RunState {
  const steps = run.steps.map((s) => {
    if (!PACKAGE_STEPS.some(([id]) => id === s.id)) return s;
    if (ok) return s.status === 'done' ? s : { ...s, status: 'done' as const };
    if (s.status === 'running' || (s.id === 'validate' && s.status === 'pending')) return { ...s, status: 'failed' as const, ...(message ? { message } : {}) };
    return s;
  });
  return { ...run, steps, now: '' };
}

export function applyImport(run: RunState, e: ImportEvent): RunState {
  let next = run;
  if (e.story !== run.story || e.stories !== run.stories) {
    next = { ...run, story: e.story, stories: e.stories, verified: false, steps: run.steps.map((s) => (IMPORT_STEPS.some(([id]) => id === s.id) ? { id: s.id, label: s.label, status: 'pending' as const } : s)) };
  }
  if (e.step === 'upload' && e.status === 'skipped') {
    return { ...patch(patch(next, 'upload', { status: 'skipped', label: SIGNED_OUT }), 'confirm', { status: 'skipped' }), now: '' };
  }
  if (e.status === 'running') return { ...patch(next, e.step, { status: 'running', done: e.done, total: e.total }), now: e.step };
  if (e.status === 'done') {
    const out = patch(next, e.step, { status: 'done', done: e.done, total: e.total });
    return { ...out, verified: out.verified || e.step === 'verify', now: '' };
  }
  return { ...patch(next, e.step, { status: e.status, message: e.message }), now: '' };
}

const icon: Record<StepStatus, string> = { pending: '○', running: '…', done: '✓', warning: '⚠', failed: '✗', skipped: '–' };
const word: Record<StepStatus, string> = { pending: 'Waiting', running: 'In progress', done: 'Done', warning: 'Warning', failed: 'Failed', skipped: 'Skipped' };

export function importMessage(r: ImportedVaults): string {
  const o = r.outcomes ?? [];
  const n = r.ids.length;
  const images = o.reduce((a, x) => a + x.images, 0);
  const head = images === 0 ? 'Imported and verified (no images)' : `Imported and verified: ${images} image${images === 1 ? '' : 's'} linked`;
  if (o.some((x) => x.upload === 'warning')) {
    return `${head}; the server upload did not finish${o.find((x) => x.message)?.message ? ` (${o.find((x) => x.message)?.message})` : ''}. The ${n === 1 ? 'story is' : 'stories are'} safe on this device.`;
  }
  if (o.length > 0 && o.every((x) => x.upload === 'local-only')) {
    return `${head}; stored locally in this browser only (not encrypted and not synced to the server).`;
  }
  if (o.length > 0 && o.every((x) => x.upload === 'signed-out')) return `${head}; not signed in, so it will sync when you sign in.`;
  if (o.length > 0) return `${head}; synced to the server.`;
  return `Imported ${n} stor${n === 1 ? 'y' : 'ies'}.`;
}

/** Share of steps finished, counting partial progress of the running one. Counts only; never a time estimate. */
export function fraction(run: RunState): number {
  const shown = run.steps.filter((s) => s.status !== 'skipped' || s.id === 'upload');
  if (shown.length === 0) return 0;
  let sum = 0;
  for (const s of shown) {
    if (s.status === 'done' || s.status === 'warning' || s.status === 'skipped' || s.status === 'failed') sum += 1;
    else if (s.status === 'running' && s.total) sum += Math.min(s.done ?? 0, s.total) / s.total;
  }
  return Math.min(1, sum / shown.length);
}

export const STAGES: Record<string, string> = {
  encrypt: 'Encrypting', 'save-images': 'Saving images', verify: 'Verifying', 'save-story': 'Saving the story', upload: 'Uploading', confirm: 'Confirming',
};

export function ImportSteps({ run, label }: { run: RunState; label: string }) {
  const visible = run.steps.filter((s) => !(s.id === 'confirm' && s.status === 'skipped'));
  const pct = fraction(run);
  const failed = visible.filter((s) => s.status === 'failed' || s.status === 'warning');
  const now = run.now && (STAGES[run.now] ?? run.now);
  return (
    <div className="import-progress" data-testid="import-progress">
      <div className="import-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}>
        <div className="import-bar-fill" style={{ transform: `scaleX(${pct})` }} />
      </div>
      {run.stories > 1 && <p className="hint" data-testid="import-story">Story {run.story} of {run.stories}</p>}
      <p className="hint import-now" data-testid="import-now">{now ? `Now: ${now}` : '\u00a0'}</p>
      <ol className="import-steps" aria-live="polite" data-testid="import-steps">
        {visible.map((s) => (
          <li key={s.id} className={`import-step import-${s.status}`} data-testid={`step-${s.id}`} data-status={s.status}>
            <span className="import-icon" aria-hidden="true">{icon[s.status]}</span>
            <span className="import-label">{s.label}</span>
            {s.status === 'running' && s.total ? <span className="import-count">{Math.min((s.done ?? 0) + 1, s.total)} of {s.total}</span> : null}
            {s.status === 'done' && s.total && s.total > 1 ? <span className="import-count">{s.total} of {s.total}</span> : null}
            <span className="import-sr">{word[s.status]}</span>
          </li>
        ))}
      </ol>
      {failed.map((s) => s.message && (
        <p key={s.id} role={s.status === 'failed' ? 'alert' : 'status'} className="warn" data-testid={`step-message-${s.id}`}>{s.label}: {s.message}</p>
      ))}
    </div>
  );
}

const COLLAPSE_AFTER = 12;
const KINDS: Array<[PackageLink['kind'], string]> = [['cover', 'cover'], ['character', 'character cover'], ['background', 'background'], ['foreground', 'foreground']];

export function LinksList({ links, verified }: { links: PackageLink[]; verified: boolean }) {
  if (links.length === 0) return null;
  const counts = KINDS.map(([k, n]) => [links.filter((l) => l.kind === k).length, n] as const).filter(([c]) => c > 0)
    .map(([c, n]) => `${c} ${n}${c === 1 ? '' : 's'}`).join(' · ');
  const bad = links.filter((l) => l.status === 'problem').length;
  const rows = (
    <ul className="import-links" data-testid="import-links">
      {links.map((l, i) => (
        <li key={i} className={l.status === 'problem' ? 'import-bad' : ''} data-status={l.status}>
          <span className="import-icon" aria-hidden="true">{l.status === 'ok' ? '✓' : '✗'}</span>
          <span className="import-slot">{l.slot}</span>
          <span className="import-arrow" aria-hidden="true">→</span>
          <code className="import-path">{l.path}</code>
          <span className="import-sr">{l.status === 'ok' ? 'linked' : 'problem'}</span>
          {l.message && <span className="import-why"> {l.message}</span>}
        </li>
      ))}
    </ul>
  );
  const head = `${verified ? 'Images linked and verified' : 'Images linked'}: ${links.length} (${counts})${bad ? `, ${bad} with problems` : ''}`;
  return links.length > COLLAPSE_AFTER && bad === 0 ? (
    <details className="import-links-box" data-testid="import-links-box">
      <summary>{head}</summary>
      {rows}
    </details>
  ) : (
    <div className="import-links-box" data-testid="import-links-box">
      <p className="import-links-head">{head}</p>
      {rows}
    </div>
  );
}
