import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Character, Story } from '../core/types.ts';
import { MAX_CAST, newCharacter } from '../core/factory.ts';
import { fold } from '../core/lines.ts';
import { defaultStorySheets, sheetContent, syncCastRenameInSheets } from '../core/sheets.ts';
import { newId } from '../core/ids.ts';
import { mediaUrl, putImage } from '../core/media.ts';
import { characterLibrary, libraryBlurb, newLibraryCharacter, reusableSheet, type LibraryCharacter } from '../core/characterLibrary.ts';
import { masterVault } from '../core/masterVault.ts';
import { Thumb, UploadButton } from './common.tsx';
import type { SheetDestination } from './SheetsPanel.tsx';
import { CharacterContextControls } from './ContextControls.tsx';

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

export function CastWing({ story, update, remoteOn, onRemove, onSheet }: { story: Story; update: Update; remoteOn: boolean; onRemove: (c: Character) => void;
  onSheet?: (where: SheetDestination) => void }) {
  const master = useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const libSnap = useSyncExternalStore(characterLibrary.subscribe, characterLibrary.getSnapshot);
  const [libNotice, setLibNotice] = useState<string | null>(null);
  const [libBusy, setLibBusy] = useState(false);
  const [includeSheetIds, setIncludeSheetIds] = useState<Record<string, boolean>>({});

  // On a new device the library may still be only on the server.
  const libraryOpens = master.unlocked || !master.configured;
  useEffect(() => {
    if (libraryOpens) void characterLibrary.ensureUnlocked(remoteOn).catch(() => {});
  }, [libraryOpens, master.unlocked, remoteOn]);

  const patch = (id: string, p: Partial<Character>) => update((s) => {
    const oldChar = s.cast.find((c) => c.id === id);
    const nextCast = s.cast.map((c) => (c.id === id ? { ...c, ...p } : c));
    // FIC-19: Renaming a cast member keeps the linked sheet's name in sync and saves the old name as an alias.
    const nextSheets = p.name !== undefined && oldChar
      ? syncCastRenameInSheets(s.sheets, id, oldChar.name, p.name)
      : s.sheets;
    return { ...s, cast: nextCast, ...(nextSheets ? { sheets: nextSheets } : {}) };
  });

  const sheetsOn = story.sheets?.settings.enabled === true;
  const textSheets = story.sheets?.list ?? [];
  const excludedSet = new Set((story.sheets?.excluded ?? []).map(fold));

  const toggleExcluded = (c: Character, dontKeep: boolean) => {
    update((s) => {
      const st = s.sheets ?? defaultStorySheets(false);
      const ex = dontKeep
        ? [...new Set([...st.excluded, c.id, c.name])]
        : st.excluded.filter((x) => fold(x) !== fold(c.id) && fold(x) !== fold(c.name));
      return { ...s, sheets: { ...st, excluded: ex } };
    });
  };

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
      const notes = [lc.description, lc.notes].filter(Boolean).join('\n\n');
      update((s) => {
        const hasPlayer = s.cast.some((x) => x.isPlayer);
        const isHero = lc.isPersona && !hasPlayer;
        const char = newCharacter({
          name: lc.name,
          role: lc.role,
          appearance: lc.appearance,
          personality: lc.personality,
          notes,
          ...(lc.context ? { context: structuredClone(lc.context) } : {}),
          hue: lc.hue,
          portrait,
          isPlayer: isHero,
          present: isHero || !s.packs?.dynamicCast,
        });
        // IMP-8: Copy library character's optional sheet as waiting (or active if protagonist).
        let nextSheets = s.sheets;
        if (lc.sheet !== undefined) {
          const st = s.sheets ?? defaultStorySheets(false);
          nextSheets = {
            ...st,
            list: [...st.list, {
              id: newId('sh'),
              name: char.name,
              aliases: [],
              castId: char.id,
              ...(isHero ? { isProtagonist: true } : {}),
              ...sheetContent(lc.sheet),
              status: isHero ? 'active' : 'waiting',
              send: 'auto',
              aiUpdates: true,
              ...structuredClone(lc.sheetOptions ?? {}),
              origin: 'imported',
              updatedAt: Date.now(),
            }],
          };
        }
        return {
          ...s,
          cast: [...s.cast, char],
          foregrounds: [...s.foregrounds, ...addedFg],
          backgrounds: [...s.backgrounds, ...addedBg],
          ...(nextSheets ? { sheets: nextSheets } : {}),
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
      if (!libraryOpens || !(await characterLibrary.ensureUnlocked(remoteOn))) { setLibNotice('Unlock your Master Vault first to save characters.'); return; }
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
      const linkedSheet = includeSheetIds[c.id] ? textSheets.find((sh) => sh.castId === c.id) : undefined;
      await characterLibrary.upsert(newLibraryCharacter({
        name: c.name || 'Unnamed character',
        role: c.role,
        summary: libraryBlurb(c),
        appearance: c.appearance,
        personality: c.personality,
        description: c.notes,
        ...(c.context ? { context: structuredClone(c.context) } : {}),
        isPersona: c.isPlayer,
        hue: c.hue,
        cover,
        foregrounds,
        ...(linkedSheet ? reusableSheet(linkedSheet) : {}),
      }));
      setLibNotice(`Saved “${c.name}” (+${foregrounds.length} sprites${linkedSheet ? ', with sheet' : ''}) to Character Library.`);
    } catch (e) {
      setLibNotice(`“${c.name}” was not saved to your Character Library. ${e instanceof Error ? e.message : ''}`.trim());
    } finally {
      setLibBusy(false);
    }
  };

  return (
    <aside className="wing" aria-label="Cast">
      <h2>Cast</h2>
      <p className="hint">{story.packs?.dynamicCast
        ? 'Dynamic Cast is on. Choose what stays in the roster and what appears on a mention. Inspect request shows the next selection.'
        : 'Dynamic Cast is off. Turn it on in Story settings → Packs to load details by name, alias or keyword.'}</p>
      {libNotice && <p className="note" role="status">{libNotice}</p>}
      {libSnap.unlocked && libSnap.characters.length > 0 && (
        <details className="sheet">
          <summary><span>Link from Character Library ({libSnap.characters.length})</span></summary>
          <div className="stack" style={{ paddingTop: 6 }}>
            {libSnap.characters.map((lc) => (
              <div key={lc.id} className="row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.86rem', overflowWrap: 'anywhere' }}>
                  <span className="swatch" style={{ background: `hsl(${lc.hue} 75% 60%)` }} aria-hidden="true" />
                  <strong>{lc.name}</strong>
                  <span className="hint" style={{ flex: 'none' }}>({lc.foregrounds.length} sprites)</span>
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
        const sheet = textSheets.find((s) => s.castId === c.id);
        const isExcluded = excludedSet.has(fold(c.id)) || excludedSet.has(fold(c.name));
        return (
        <details key={c.id} className="sheet">
          <summary>
            <Thumb id={c.portrait} alt="" className="avatar" />
            <span className="swatch" style={{ background: `hsl(${c.hue} 75% 60%)` }} aria-hidden="true" />
            <span className="cast-name">{c.name || 'Unnamed'}</span>
            {c.isPlayer && <span className="tag you">you</span>}
            {onSheet && sheetsOn && sheet && <button type="button" className="ghost mech-badge" aria-label={`Open linked sheet: ${sheet.name}`} onClick={(e) => {
              e.preventDefault(); e.stopPropagation(); onSheet({ sheetId: sheet.id });
            }}>Sheet ›</button>}
          </summary>
          <div className="stack">
            <div className="row tight">
              <label className="check">
                <input
                  type="checkbox"
                  checked={c.isPlayer}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    update((s) => {
                      const nextCast = s.cast.map((x) => ({ ...x, isPlayer: x.id === c.id ? checked : checked ? false : x.isPlayer }));
                      const nextSheets = s.sheets
                        ? {
                            ...s.sheets,
                            pendingActions: [],
                            list: s.sheets.list.map((sh) => {
                              const matches = sh.castId === c.id || (!sh.castId && fold(sh.name) === fold(c.name));
                              if (matches) return { ...sh, isProtagonist: checked || undefined, ...(checked ? { status: 'active' as const } : {}) };
                              if (checked && sh.isProtagonist) return { ...sh, isProtagonist: undefined };
                              return sh;
                            }),
                          }
                        : s.sheets;
                      return { ...s, cast: nextCast, ...(nextSheets ? { sheets: nextSheets } : {}) };
                    });
                  }}
                /> Protagonist (you)
              </label>
              {story.packs?.dynamicCast && !story.turns.length && !c.isPlayer && (
                <label className="check">
                  <input type="checkbox" checked={c.present} onChange={(e) => patch(c.id, { present: e.target.checked })} /> Present in the opening
                </label>
              )}
            </div>
            {sheetsOn && !c.isPlayer && (
              <label className="check">
                <input type="checkbox" checked={isExcluded} onChange={(e) => toggleExcluded(c, e.target.checked)} /> Don't keep a sheet for this character
              </label>
            )}
            {sheetsOn && onSheet && !sheet && !isExcluded && <button type="button" className="ghost small-btn" onClick={() => onSheet({ castId: c.id })}>Create sheet</button>}
            <label className="field"><span className="label">Name</span><input value={c.name} maxLength={120} onChange={(e) => patch(c.id, { name: e.target.value })} /></label>
            <label className="field"><span className="label">Role</span><input value={c.role} maxLength={200} onChange={(e) => patch(c.id, { role: e.target.value })} /></label>
            <label className="field"><span className="label">Appearance</span><textarea rows={2} value={c.appearance} onChange={(e) => patch(c.id, { appearance: e.target.value })} /></label>
            <label className="field"><span className="label">Personality</span><textarea rows={2} value={c.personality} onChange={(e) => patch(c.id, { personality: e.target.value })} /></label>
            <label className="field"><span className="label">Notes</span><textarea rows={2} value={c.notes} onChange={(e) => patch(c.id, { notes: e.target.value })} /></label>
            <CharacterContextControls enabled={!!story.packs?.dynamicCast} name={c.name} isPlayer={c.isPlayer} context={c.context} onChange={(context) => patch(c.id, { context })} />
            <label className="field"><span className="label">Hue</span><input type="range" min={0} max={359} value={c.hue} onChange={(e) => patch(c.id, { hue: Number(e.target.value) })} /></label>
            <CoverEditor c={c} patch={(p) => patch(c.id, p)} />
            {libSnap.unlocked && (
              <div className="stack tight">
                {sheet && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!includeSheetIds[c.id]}
                      onChange={(e) => setIncludeSheetIds((prev) => ({ ...prev, [c.id]: e.target.checked }))}
                    /> Include the current sheet
                  </label>
                )}
                <button type="button" className="ghost small-btn" disabled={libBusy} onClick={() => void saveToLibrary(c)}>
                  Save to Character Library
                </button>
              </div>
            )}
            <button type="button" className="ghost danger" onClick={() => onRemove(c)}>Remove {c.name || 'character'}</button>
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
            cast: [...s.cast, newCharacter({ name: 'New character', present: !s.packs?.dynamicCast, hue: Math.floor(Math.random() * 360) })],
          }))
        }
      >
        Add character
      </button>
    </aside>
  );
}
