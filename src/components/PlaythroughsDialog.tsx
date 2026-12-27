import { useMemo, useState } from 'react';
import { freshStart, nextPlaythroughName, PLAYTHROUGH_NAME_MAX, playthroughList, type PlaythroughInfo } from '../core/playthroughs.ts';
import { applyProtagonist, protagonistPreset } from '../core/protagonist.ts';
import type { Story } from '../core/types.ts';
import { defaultConflict, ProtagonistConflict } from './ProtagonistConflict.tsx';
import { noProtagonist, ProtagonistOption, type ProtagonistChoice } from './ProtagonistPanel.tsx';
import { VaultDialog } from './VaultDialog.tsx';
import './PlaythroughsDialog.css';

const turns = (n: number) => `${n} ${n === 1 ? 'turn' : 'turns'}`;
const date = (t: number) => new Date(t).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

export interface AbsorbSource { id: string; title: string; updatedAt: number; detail: string; readable: boolean; needsPassword: boolean }

interface Props {
  story: Story;
  /** Why playthroughs cannot change right now. */
  blocked: string | null;
  /** Other stories in the library that could become playthroughs of this one. */
  sources: readonly AbsorbSource[];
  /** This story has no password, so what moves in loses its own. */
  readable: boolean;
  onOpen: (id: string) => Promise<void>;
  onCreate: (content: Story, name: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  /** Resolves to a warning when the story moved in but its old copy could not be deleted. */
  onAbsorb: (id: string, password: string) => Promise<string | null>;
  onClose: () => void;
}

type View = { at: 'list' } | { at: 'new' } | { at: 'absorb' } | { at: 'rename' | 'delete'; run: PlaythroughInfo };

/** Lists the runs of the open story: open, start, rename, delete, or bring in a duplicated story. */
export function PlaythroughsDialog(p: Props) {
  const [view, setView] = useState<View>({ at: 'list' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [keepAdded, setKeepAdded] = useState(false);
  const [protagonist, setProtagonist] = useState<ProtagonistChoice>(noProtagonist);
  const [conflict, setConflict] = useState(defaultConflict);
  const [source, setSource] = useState('');
  const [password, setPassword] = useState('');
  const runs = playthroughList(p.story);
  const many = runs.length > 1;
  const start = useMemo(() => {
    if (view.at !== 'new') return null;
    const bare = freshStart(p.story), full = freshStart(p.story, true);
    return { bare, full, added: full.story.cast.length > bare.story.cast.length || full.story.codex.length > bare.story.codex.length || (full.story.coreMemories?.length ?? 0) > (bare.story.coreMemories?.length ?? 0) };
  }, [view.at, p.story]);

  const go = (next: View) => { setError(null); setNote(null); setPassword(''); setView(next); };
  const act = async (run: () => Promise<string | null | void>, after?: () => void) => {
    if (busy) return;
    setBusy(true); setError(null); setNote(null);
    try {
      const said = await run();
      if (said) setNote(said);
      after?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Nothing was changed.');
    } finally { setBusy(false); }
  };
  const close = () => { if (!busy) p.onClose(); };
  const off = busy || !!p.blocked;
  const back = <button type="button" className="ghost" disabled={busy} onClick={() => go({ at: 'list' })}>Back</button>;
  const problem = error && <p className="warn" role="alert">{error}</p>;

  if (view.at === 'new' && start) {
    const players = p.story.cast.filter((c) => c.isPlayer);
    const create = async () => {
      let content = (keepAdded ? start.full : start.bare).story;
      if (protagonist.on) {
        const profile = await protagonistPreset.read(protagonist.password);
        const pick = players.length > 1 ? { targetCastId: players[0]!.id } : {};
        content = applyProtagonist(content, profile, conflict.mode === 'reconcile' && players.length
          ? { mode: 'reconcile', archiveOriginalInNotes: conflict.archive, keepOldNameAsAlias: conflict.alias, sheetSource: conflict.sheet, ...pick }
          : { mode: 'replace', ...pick });
      }
      await p.onCreate(content, name);
    };
    return (
      <VaultDialog key="new" title="New playthrough" onClose={busy ? undefined : close} dismissible={!busy}>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (e.target === e.currentTarget) void act(create, p.onClose); }}>
          <p className="note">The story starts again from the beginning, with its current prompts, settings and artwork. The one you are playing now stays in this story, and you can return to it at any time.</p>
          <label className="field"><span className="label">Name</span>
            <input value={name} maxLength={PLAYTHROUGH_NAME_MAX} placeholder={nextPlaythroughName(p.story)} data-autofocus onChange={(e) => setName(e.target.value)} />
          </label>
          <ProtagonistOption value={protagonist} onChange={setProtagonist} disabled={busy} />
          {protagonist.on && players.length > 0 && (
            <ProtagonistConflict many={false} value={conflict} onChange={setConflict}
              intro={`This story already defines ${players.map((c) => c.name).join(', ')}. Changes apply only to the new playthrough.`}
              hasSheet={!!p.story.sheets?.list.some((s) => s.isProtagonist)} />
          )}
          {start.added && (
            <label className="switch"><input type="checkbox" checked={keepAdded} onChange={(e) => setKeepAdded(e.target.checked)} />
              <span>Keep characters, Codex entries and core memories added while playing</span></label>
          )}
          {!start.bare.exact && <p className="warn">An older version trimmed this story, so its exact beginning is unknown. Check the scene, who is present and the character sheets before you play.</p>}
          {problem}
          <div className="row tight wrap vault-actions">
            <button type="submit" disabled={off || (protagonist.on && !protagonist.password)}>{busy ? 'Starting…' : 'Start playthrough'}</button>
            {back}
          </div>
        </form>
      </VaultDialog>
    );
  }

  if (view.at === 'absorb') {
    const chosen = p.sources.find((s) => s.id === source);
    return (
      <VaultDialog key="absorb" title="Bring in another story" onClose={busy ? undefined : close} dismissible={!busy}>
        <form className="stack" onSubmit={(e) => {
          e.preventDefault();
          if (chosen) void act(async () => { const said = await p.onAbsorb(chosen.id, password); setView({ at: 'list' }); setPassword(''); setSource(''); return said ?? `“${chosen.title}” is now a playthrough of this story.`; });
        }}>
          <p className="note">For a story you have twice. It becomes a playthrough of <strong>{p.story.title}</strong> with its turns, sheets and images, and its separate copy leaves the library once everything is saved here.</p>
          <label className="field"><span className="label">Story</span>
            <select value={source} data-autofocus onChange={(e) => { setSource(e.target.value); setPassword(''); setError(null); }}>
              <option value="">Choose a story…</option>
              {p.sources.map((s) => <option key={s.id} value={s.id}>{s.title} · {date(s.updatedAt)}</option>)}
            </select>
            {chosen && <span className="hint">{chosen.detail}</span>}
          </label>
          {chosen?.needsPassword && (
            <label className="field"><span className="label">Its password</span>
              <input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
          )}
          {chosen && p.readable && !chosen.readable && <p className="warn">This story has no password, so what you bring in will be stored without one too.</p>}
          {problem}
          <div className="row tight wrap vault-actions">
            <button type="submit" disabled={off || !chosen || (chosen.needsPassword && !password)}>{busy ? 'Moving…' : 'Move it here'}</button>
            {back}
          </div>
        </form>
      </VaultDialog>
    );
  }

  if (view.at === 'rename') {
    return (
      <VaultDialog key="rename" title="Rename playthrough" onClose={busy ? undefined : close} dismissible={!busy}>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void act(() => p.onRename(view.run.id, name), () => setView({ at: 'list' })); }}>
          <label className="field"><span className="label">Name</span>
            <input value={name} maxLength={PLAYTHROUGH_NAME_MAX} data-autofocus onChange={(e) => setName(e.target.value)} />
          </label>
          {problem}
          <div className="row tight wrap vault-actions"><button type="submit" disabled={off || !name.trim()}>Save</button>{back}</div>
        </form>
      </VaultDialog>
    );
  }

  if (view.at === 'delete') {
    return (
      <VaultDialog key="delete" title={`Delete “${view.run.name}”?`} onClose={busy ? undefined : close} dismissible={!busy}>
        <div className="stack">
          <p className="warn">Its {turns(view.run.turns)}, sheets and chapters are deleted for good. {view.run.active ? 'The playthrough you used most recently opens instead.' : 'Your other playthroughs stay.'}</p>
          {problem}
          <div className="row tight wrap vault-actions">
            <button type="button" className="danger" disabled={off} onClick={() => void act(() => p.onDelete(view.run.id), () => setView({ at: 'list' }))}>{busy ? 'Deleting…' : 'Delete playthrough'}</button>
            {back}
          </div>
        </div>
      </VaultDialog>
    );
  }

  return (
    <VaultDialog key="list" title="Playthroughs" wide onClose={busy ? undefined : close} dismissible={!busy}>
      <div className="stack">
        <p className="note">Each playthrough keeps its own turns, characters, sheets, Codex, memory and settings.</p>
        {p.blocked && <p className="warn" role="status">{p.blocked}</p>}
        {problem}
        {note && <p className="note" role="status">{note}</p>}
        <ul className="playthrough-list" data-testid="playthrough-list">
          {runs.map((r) => (
            <li key={r.id} className={r.active ? 'active' : undefined} data-testid="playthrough">
              <div className="playthrough-text">
                <strong>{r.name}</strong>
                <span className="hint">{r.active ? 'Playing now' : `Played ${date(r.updatedAt)}`} · {turns(r.turns)}</span>
                {r.last && <span className="playthrough-last">{r.last}</span>}
              </div>
              <div className="playthrough-actions">
                {!r.active && <button type="button" disabled={off} aria-label={`Play “${r.name}”`} onClick={() => void act(() => p.onOpen(r.id), p.onClose)}>Play</button>}
                <button type="button" className="ghost" disabled={off} aria-label={`Rename “${r.name}”`} onClick={() => { setName(r.name); go({ at: 'rename', run: r }); }}>Rename</button>
                {many && <button type="button" className="ghost danger" disabled={off} aria-label={`Delete “${r.name}”`} onClick={() => go({ at: 'delete', run: r })}>Delete</button>}
              </div>
            </li>
          ))}
        </ul>
        <div className="row tight wrap vault-actions">
          <button type="button" disabled={off} onClick={() => { setName(''); setKeepAdded(false); go({ at: 'new' }); }}>New playthrough…</button>
          {p.sources.length > 0 && <button type="button" className="ghost" disabled={off} onClick={() => go({ at: 'absorb' })}>Bring in another story…</button>}
          <button type="button" className="ghost" disabled={busy} onClick={close}>Close</button>
        </div>
      </div>
    </VaultDialog>
  );
}
