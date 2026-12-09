import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Character, Story } from '../core/types.ts';
import { MAX_CAST, newCharacter } from '../core/factory.ts';
import { mechanicsOn } from '../core/mechanics/index.ts';
import { mediaUrl, putImage } from '../core/media.ts';
import { characterLibrary, newLibraryCharacter, type LibraryCharacter } from '../core/characterLibrary.ts';
import { masterVault } from '../core/masterVault.ts';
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
  const master = useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const libSnap = useSyncExternalStore(characterLibrary.subscribe, characterLibrary.getSnapshot);
  const [libNotice, setLibNotice] = useState<string | null>(null);
  const [libBusy, setLibBusy] = useState(false);

  useEffect(() => {
    if (master.unlocked) void characterLibrary.ensureUnlocked(false);
  }, [master.unlocked]);

  const patch = (id: string, p: Partial<Character>) => update((s) => ({ ...s, cast: s.cast.map((c) => (c.id === id ? { ...c, ...p } : c)) }));
  const sheets = story.mechanics?.sheets ?? [];
  const playerSheet = sheets.find((s) => s.kind === 'protagonist');

  const linkFromLibrary = async (lc: LibraryCharacter) => {
    if (story.cast.length >= MAX_CAST) return;
    setLibBusy(true);
    setLibNotice(null);
    try {
      const storeSlot = async (mid?: string): Promise<string | undefined> => {
        if (!mid) return undefined;
        const raw = characterLibrary.getImageBytes(mid);
        if (!raw) return undefined;
        const put = await putImage(new Blob([raw.bytes as BlobPart], { type: raw.type }));
        return put.ok ? put.id : undefined;
      };
      const portrait = await storeSlot(lc.cover ?? lc.illustrations[0]?.media ?? lc.foregrounds[0]?.media);
      const addedFg: { label: string; media: string; character: string }[] = [];
      for (const fg of lc.foregrounds) {
        const sid = await storeSlot(fg.media);
        if (sid) addedFg.push({ label: fg.label, media: sid, character: lc.name });
      }
      const addedBg: { label: string; media: string }[] = [];
      for (const bg of lc.backgrounds) {
        const sid = await storeSlot(bg.media);
        if (sid) addedBg.push({ label: bg.label, media: sid });
      }
      const notes = [lc.description, lc.notes].filter(Boolean).join('\n\n').slice(0, 6000);
      update((s) => {
        const hasPlayer = s.cast.some((x) => x.isPlayer);
        const char = newCharacter({
          name: lc.name,
          role: lc.role,
          appearance: lc.appearance,
          personality: lc.personality,
          notes,
          hue: lc.hue,
          portrait,
          isPlayer: lc.isPersona && !hasPlayer,
          present: true,
        });
        return {
          ...s,
          cast: [...s.cast, char],
          foregrounds: [...s.foregrounds, ...addedFg],
          backgrounds: [...s.backgrounds, ...addedBg],
        };
      });
      setLibNotice(`Linked “${lc.name}” (+${addedFg.length} sprites, +${addedBg.length} backgrounds).`);
    } finally {
      setLibBusy(false);
    }
  };

  const saveToLibrary = async (c: Character) => {
    setLibBusy(true);
    setLibNotice(null);
    try {
      const ok = await characterLibrary.ensureUnlocked(false);
      if (!ok) { setLibNotice('Unlock your Master Vault first to save characters.'); return; }
      const readBlob = async (id?: string): Promise<string | undefined> => {
        if (!id) return undefined;
        const url = await mediaUrl(id);
        if (!url) return undefined;
        const resp = await fetch(url);
        const blob = await resp.blob();
        const stored = await characterLibrary.putImage(blob);
        return stored.ok ? stored.id : undefined;
      };
      const cover = await readBlob(c.portrait);
      const linkedFgs = story.foregrounds.filter((f) => f.character?.toLowerCase() === c.name.toLowerCase());
      const foregrounds: { label: string; media: string }[] = [];
      for (const fg of linkedFgs) {
        const lid = await readBlob(fg.media);
        if (lid) foregrounds.push({ label: fg.label, media: lid });
      }
      await characterLibrary.upsert(newLibraryCharacter({
        name: c.name || 'Unnamed character',
        role: c.role,
        summary: c.role || c.personality.slice(0, 140),
        appearance: c.appearance,
        personality: c.personality,
        description: c.notes,
        isPersona: c.isPlayer,
        hue: c.hue,
        cover,
        foregrounds,
      }));
      setLibNotice(`Saved “${c.name}” (+${foregrounds.length} sprites) to Character Library.`);
    } catch {
      setLibNotice('Could not save character to Character Library.');
    } finally {
      setLibBusy(false);
    }
  };

  return (
    <aside className="wing" aria-label="Cast">
      <h2>Cast</h2>
      <p className="hint">Character profiles are part of the story context. Use Gallery for foreground images, or link reusable characters from your Character Library.</p>
      {libNotice && <p className="note" role="status">{libNotice}</p>}
      {master.unlocked && libSnap.characters.length > 0 && (
        <details className="sheet">
          <summary><span>Link from Character Library ({libSnap.characters.length})</span></summary>
          <div className="stack" style={{ paddingTop: 6 }}>
            {libSnap.characters.map((lc) => (
              <div key={lc.id} className="row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.86rem' }}>
                  <span className="swatch" style={{ background: `hsl(${lc.hue} 75% 60%)` }} aria-hidden="true" />
                  <strong>{lc.name}</strong>
                  <span className="hint">({lc.foregrounds.length} sprites)</span>
                </span>
                <button type="button" className="ghost small-btn" disabled={libBusy || story.cast.length >= MAX_CAST} onClick={() => void linkFromLibrary(lc)}>
                  + Link
                </button>
              </div>
            ))}
          </div>
        </details>
      )}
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
            {master.unlocked && (
              <button type="button" className="ghost small-btn" disabled={libBusy} onClick={() => void saveToLibrary(c)}>
                Save to Character Library
              </button>
            )}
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
