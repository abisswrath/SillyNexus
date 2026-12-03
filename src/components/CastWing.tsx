import type { Character, Story } from '../core/types.ts';
import { MAX_CAST, newCharacter } from '../core/factory.ts';
import { mechanicsOn } from '../core/mechanics/index.ts';
import { Thumb, UploadButton } from './common.tsx';
import type { SheetDestination } from './SheetsPanel.tsx';

type Update = (f: (s: Story) => Story) => void;

function CoverEditor({ c, patch }: { c: Character; patch: (p: Partial<Character>) => void }) {
  return (
    <div className="stack">
      <h4>Cover</h4>
      <div className="row tight media-row">
        <Thumb id={c.portrait} alt={`${c.name} cover`} />
        <UploadButton label={c.portrait ? 'Replace cover' : 'Upload cover'} onStored={(id) => patch({ portrait: id })} />
        {c.portrait && <button type="button" className="ghost small-btn" onClick={() => patch({ portrait: undefined })}>Clear</button>}
      </div>
      <p className="hint">Shown on the cast card. Scene foregrounds live in the Gallery, where each can be linked to this character.</p>
    </div>
  );
}

export function CastWing({ story, update, onRemove, onSheet, onPresence }: { story: Story; update: Update; onRemove: (c: Character) => void;
  onSheet?: (where: SheetDestination) => void; onPresence?: (id: string, present: boolean) => void }) {
  const patch = (id: string, p: Partial<Character>) => update((s) => ({ ...s, cast: s.cast.map((c) => (c.id === id ? { ...c, ...p } : c)) }));
  const sheets = story.mechanics?.sheets ?? [];
  const playerSheet = sheets.find((s) => s.kind === 'protagonist');
  return (
    <aside className="wing" aria-label="Cast">
      <h2>Cast</h2>
      <p className="hint">Character profiles are part of the story context. Use Gallery for foreground images.</p>
      {story.cast.map((c) => {
        const sheet = sheets.find((s) => s.castId === c.id);
        const lockRole = !!playerSheet?.castId || !!sheet;
        return (
        <details key={c.id} className="sheet">
          <summary>
            <Thumb id={c.portrait} alt="" className="avatar" />
            <span className="swatch" style={{ background: `hsl(${c.hue} 75% 60%)` }} aria-hidden="true" />
            <span className="cast-name">{c.name || 'Unnamed'}</span>
            {c.isPlayer && <span className="tag you">you</span>}
            {onSheet && mechanicsOn(story) && sheet && <button type="button" className="ghost mech-badge" aria-label={`Open linked sheet: ${sheet.name}`} onClick={(e) => {
              e.preventDefault(); e.stopPropagation(); onSheet({ sheetId: sheet.id });
            }}>Sheet ›</button>}
          </summary>
          <div className="stack">
            <div className="row tight">
              <label className="check">
                <input type="checkbox" checked={c.isPlayer} disabled={lockRole} onChange={(e) => update((s) => ({ ...s, cast: s.cast.map((x) => ({ ...x, isPlayer: x.id === c.id ? e.target.checked : e.target.checked ? false : x.isPlayer })) }))} /> Protagonist (you)
              </label>
            </div>
            {lockRole && <p className="hint">Change or unlink the associated sheet before changing the protagonist.</p>}
            {mechanicsOn(story) && onPresence && !c.isPlayer && <label className="check"><input type="checkbox" checked={!!c.present} onChange={(e) => onPresence(c.id, e.target.checked)} /> Present in scene</label>}
            {mechanicsOn(story) && onSheet && !sheet && <button type="button" className="ghost small-btn" onClick={() => onSheet({ castId: c.id })}>Create linked sheet</button>}
            <label className="field"><span className="label">Name</span><input value={c.name} maxLength={120} onChange={(e) => patch(c.id, { name: e.target.value })} /></label>
            <label className="field"><span className="label">Role</span><input value={c.role} maxLength={200} onChange={(e) => patch(c.id, { role: e.target.value })} /></label>
            <label className="field"><span className="label">Appearance</span><textarea rows={2} value={c.appearance} onChange={(e) => patch(c.id, { appearance: e.target.value })} /></label>
            <label className="field"><span className="label">Personality</span><textarea rows={2} value={c.personality} onChange={(e) => patch(c.id, { personality: e.target.value })} /></label>
            <label className="field"><span className="label">Notes</span><textarea rows={2} value={c.notes} onChange={(e) => patch(c.id, { notes: e.target.value })} /></label>
            <label className="field"><span className="label">Hue</span><input type="range" min={0} max={359} value={c.hue} onChange={(e) => patch(c.id, { hue: Number(e.target.value) })} /></label>
            {!c.isPlayer && <CoverEditor c={c} patch={(p) => patch(c.id, p)} />}
            <button type="button" className="ghost danger" disabled={!!sheet} onClick={() => onRemove(c)}>Remove {c.name || 'character'}</button>
            {sheet && <p className="hint">To remove this cast profile, first unlink or delete its sheet.</p>}
          </div>
        </details>
      ); })}
      <button
        type="button"
        className="ghost"
        disabled={story.cast.length >= MAX_CAST}
        onClick={() =>
          update((s) => ({
            ...s,
            cast: [...s.cast, newCharacter({ name: 'New character', present: true, hue: Math.floor(Math.random() * 360), sheet: { stats: [], inventory: [], skills: [], custom: '' } })],
          }))
        }
      >
        Add character
      </button>
    </aside>
  );
}
