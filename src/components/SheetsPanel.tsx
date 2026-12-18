import { useState, type CSSProperties } from 'react';
import type { SheetSendMode, Story, TextSheet } from '../core/types.ts';
import { newCharacter } from '../core/factory.ts';
import { newId } from '../core/ids.ts';
import { barColor, fold, iconForLabel, parseLine, pctOf } from '../core/lines.ts';
import {
  defaultStorySheets,
  parseSheet,
  printSheet,
  sceneRoster,
  undoSheetChange,
  WARN_SHEET_CHARS,
} from '../core/sheets.ts';
import { estimateTokens } from '../core/prompts.ts';
import { Field } from './common.tsx';
import { MenuRow } from './MenuCard.tsx';
import { SheetAliases, SheetContextControls, setOpt } from './ContextControls.tsx';
import { GameIcon } from './MenuIcons.tsx';
import './SheetsPanel.css';

export type SheetsTab = 'sheets' | 'changes';
export interface SheetDestination { sheetId?: string; castId?: string; tab?: SheetsTab }

function RenderedTextSheet({ text }: { text: string }) {
  const secs = parseSheet(text);
  if (!secs.some((s) => s.lines.length)) return <p className="hint">(empty sheet)</p>;
  return (
    <div className="sp-sheet-view">
      {secs.map((sec) => {
        if (!sec.lines.length) return null;
        const isGrid = sec.key === 'Attributes' || sec.key === 'Money';
        return (
          <section key={sec.key} className="sp-sec">
            {!sec.implicit && (
              <header className="sp-sec-head">
                <h4>{sec.title}</h4>
                {sec.locked && <GameIcon name="lock" className="sp-lock-ic" />}
              </header>
            )}
            <div className={isGrid ? 'sp-grid' : 'sp-rows'}>
              {sec.lines.map((line, i) => {
                const locked = line.startsWith('!');
                const clean = line.replace(/^!\s*/, '').replace(/^[-*•]\s+/, '');
                const shape = parseLine(clean, 'stats');
                if (shape.kind === 'gauge') {
                  const pct = pctOf(shape.value, shape.max);
                  const fill = barColor(shape.label, pct);
                  return (
                    <div key={i} className="sp-gauge-row">
                      <div className="sp-gauge-top">
                        <span className="sp-gauge-lbl">
                          <GameIcon name={iconForLabel(shape.label)} className="sp-ic" style={{ color: fill }} />
                          <span>{shape.label}</span>
                        </span>
                        <span className="sp-gauge-right">
                          <strong>{`${shape.value}/${shape.max}`}</strong>
                          {locked && <GameIcon name="lock" className="sp-lock-ic" />}
                        </span>
                      </div>
                      <span className="sn-bar sp-bar" aria-hidden="true">
                        <i style={{ transform: `scaleX(${pct / 100})`, '--fill': fill } as CSSProperties} />
                      </span>
                      {shape.note && <span className="sp-subnote">{shape.note}</span>}
                    </div>
                  );
                }
                if (isGrid && (shape.kind === 'stat' || shape.kind === 'key')) {
                  return (
                    <div key={i} className="sp-stat-cell">
                      <span className="sp-stat-lbl">
                        <GameIcon name={iconForLabel(shape.label)} className="sp-ic" />
                        <span>{shape.label}</span>
                        {locked && <GameIcon name="lock" className="sp-lock-ic" />}
                      </span>
                      <strong className="sp-stat-val">{shape.value}</strong>
                    </div>
                  );
                }
                return (
                  <div key={i} className="sp-line-row">
                    <div className="sp-line-body">
                      <MenuRow row={shape} base="status" />
                    </div>
                    {locked && <GameIcon name="lock" className="sp-lock-ic" />}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function SheetsPanel({
  story,
  initial,
  update,
  onUpdateNow,
  onBuildFromStory,
  updatingSheets,
  busy,
}: {
  story: Story;
  initial?: SheetDestination;
  update: (f: (s: Story) => Story) => void;
  onUpdateNow?: () => void;
  onBuildFromStory?: () => void;
  updatingSheets?: boolean;
  busy?: boolean;
}) {
  const [tab, setTab] = useState<SheetsTab>(initial?.tab ?? 'sheets');
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (initial?.sheetId) return initial.sheetId;
    if (initial?.castId) return story.sheets?.list.find((s) => s.castId === initial.castId)?.id ?? null;
    return null;
  });
  const [creating, setCreating] = useState(() => !!initial?.castId && !story.sheets?.list.some((s) => s.castId === initial.castId));
  const [createCastId, setCreateCastId] = useState(initial?.castId ?? '');
  const [createName, setCreateName] = useState(() => story.cast.find((c) => c.id === initial?.castId)?.name ?? '');
  const [createText, setCreateText] = useState('');
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [search, setSearch] = useState('');
  const [deletedUndo, setDeletedUndo] = useState<TextSheet | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const st = story.sheets ?? defaultStorySheets(false);
  const list = st.list;
  const selected = list.find((s) => s.id === selectedId) ?? null;

  const setSheets = (f: (cur: NonNullable<Story['sheets']>) => NonNullable<Story['sheets']>) =>
    update((s) => ({ ...s, sheets: f(s.sheets ?? defaultStorySheets(false)) }));

  const updateSheetOne = (id: string, patch: Partial<TextSheet>, manualFix?: string) => {
    setSheets((cur) => ({
      ...cur,
      list: cur.list.map((sh) => (sh.id === id ? { ...sh, ...patch, updatedAt: Date.now() } : sh)),
      ...(manualFix && !cur.manualFixes.includes(manualFix) ? { manualFixes: [...cur.manualFixes, manualFix] } : {}),
    }));
  };

  const handleCreate = () => {
    const castMatch = story.cast.find((c) => c.id === createCastId);
    const name = (createName.trim() || castMatch?.name || '').slice(0, 120);
    if (!name) return;
    const isHero = castMatch?.isPlayer === true || (!list.some((s) => s.isProtagonist) && story.cast.some((c) => c.isPlayer && fold(c.name) === fold(name)));
    const next: TextSheet = {
      id: newId('sh'),
      name,
      aliases: [],
      castId: castMatch?.id ?? null,
      ...(isHero ? { isProtagonist: true } : {}),
      text: createText,
      status: 'active',
      send: 'auto',
      aiUpdates: true,
      origin: 'user',
      updatedAt: Date.now(),
    };
    setSheets((cur) => ({
      ...cur,
      list: [...cur.list, next],
      excluded: cur.excluded.filter((x) => fold(x) !== fold(name) && (!castMatch || fold(x) !== fold(castMatch.id))),
    }));
    setCreating(false);
    setCreateName('');
    setCreateText('');
    setCreateCastId('');
    setSelectedId(next.id);
  };

  const handleDelete = (sh: TextSheet) => {
    setDeletedUndo(sh);
    setSheets((cur) => ({
      ...cur,
      list: cur.list.filter((x) => x.id !== sh.id),
      // FIC-18: Deleting someone's sheet adds them to excluded so Sheet AI will not recreate it.
      excluded: sh.isProtagonist ? cur.excluded : [...new Set([...cur.excluded, sh.name, ...(sh.castId ? [sh.castId] : [])])],
      ...(sh.isProtagonist ? { pendingActions: [] } : {}),
    }));
    setSelectedId(null);
    setEditing(false);
  };

  const handleUndoDelete = () => {
    if (!deletedUndo) return;
    const back = deletedUndo;
    setDeletedUndo(null);
    setSheets((cur) => ({
      ...cur,
      list: [...cur.list, back],
      excluded: cur.excluded.filter((x) => fold(x) !== fold(back.name) && (!back.castId || fold(x) !== fold(back.castId))),
    }));
    setSelectedId(back.id);
  };

  const handleCreateProfileFromSheet = (sh: TextSheet) => {
    const ch = newCharacter({ name: sh.name, present: true, isPlayer: sh.isProtagonist === true });
    update((s) => ({
      ...s,
      cast: [...s.cast, ch],
      sheets: s.sheets
        ? { ...s.sheets, list: s.sheets.list.map((x) => (x.id === sh.id ? { ...x, castId: ch.id } : x)) }
        : s.sheets,
    }));
    setNotice(`Created cast profile for ${sh.name}. This changes the cached instructions once.`);
  };

  const handleMerge = (from: TextSheet, intoId: string) => {
    const target = list.find((s) => s.id === intoId);
    if (!target || target.id === from.id) return;
    const mergedText = printSheet([...parseSheet(target.text), ...parseSheet(from.text)]);
    const aliases = [...new Set([...target.aliases, from.name, ...from.aliases].filter((a) => fold(a) !== fold(target.name)))];
    const nextProtag = target.isProtagonist || from.isProtagonist || undefined;
    const nextCastId = target.castId ?? from.castId ?? null;
    setSheets((cur) => ({
      ...cur,
      list: cur.list
        .filter((x) => x.id !== from.id)
        .map((x) => (x.id === target.id ? { ...x, text: mergedText, aliases, castId: nextCastId, ...(nextProtag ? { isProtagonist: true } : {}), updatedAt: Date.now() } : x)),
    }));
    setMergeTargetId('');
    setSelectedId(target.id);
    setNotice(`Merged "${from.name}" into "${target.name}".`);
  };

  const handleUndoChange = (changeId: string) => {
    const res = undoSheetChange(st.list, st.history, changeId);
    if (!res.ok) { setNotice(res.reason); return; }
    const mark = (changes?: NonNullable<Story['sheets']>['history']) => changes?.map((c) => (c.id === changeId ? { ...c, undone: true } : c));
    update((s) => ({
      ...s,
      sheets: { ...(s.sheets ?? defaultStorySheets(false)), list: res.sheets, history: res.history },
      turns: s.turns.map((t) => ({
        ...t,
        ...(t.sheetUpdate ? { sheetUpdate: { ...t.sheetUpdate, changes: mark(t.sheetUpdate.changes) ?? [] } } : {}),
        ...(t.swipes ? { swipes: t.swipes.map((sw) => (sw.sheetUpdate ? { ...sw, sheetUpdate: { ...sw.sheetUpdate, changes: mark(sw.sheetUpdate.changes) ?? [] } } : sw)) } : {}),
      })),
    }));
    setNotice('Change undone.');
  };

  // Grouping for roster view (FIC-35)
  const q = search.trim().toLowerCase();
  const filtered = list.filter((s) => !q || [s.name, ...s.aliases].some((n) => n.toLowerCase().includes(q)));

  const inSceneIds = new Set(sceneRoster(story).map((s) => s.id));
  const inScene = filtered.filter((s) => inSceneIds.has(s.id));
  const others = filtered.filter((s) => s.status === 'active' && !inSceneIds.has(s.id));
  const waiting = filtered.filter((s) => s.status === 'waiting');
  const archived = filtered.filter((s) => s.status === 'archived');

  const renderGroup = (title: string, items: TextSheet[]) =>
    items.length > 0 && (
      <section className="mech-group" aria-label={title}>
        <h3>{title} <span className="count">{items.length}</span></h3>
        {items.map((sh) => {
          const firstGauge = parseSheet(sh.text).flatMap((sec) => sec.lines).map((l) => parseLine(l.replace(/^!\s*/, ''), 'stats')).find((p) => p.kind === 'gauge');
          return (
            <button key={sh.id} type="button" className="mech-roster-row" onClick={() => { setSelectedId(sh.id); setEditing(false); setNotice(null); }}>
              <span>
                <strong>{sh.name}</strong>
                <small>{sh.isProtagonist ? 'Protagonist' : sh.castId ? 'Cast linked' : 'Unlinked'}{!sh.aiUpdates ? ' · AI off' : ''}</small>
              </span>
              <span className="mech-vitals">{firstGauge?.kind === 'gauge' ? `${firstGauge.label} ${firstGauge.value}/${firstGauge.max}` : `${sh.text.split(/\r?\n/).filter((l) => l.trim()).length} lines`}</span>
              <span className="mech-chevron" aria-hidden="true">›</span>
            </button>
          );
        })}
      </section>
    );

  return (
    <div className="stack mech-panel">
      {st.convertedNotice && (
        <div className="card stack tight" role="status">
          <strong>Your sheets are now plain text. Nothing was lost.</strong>
          {st.convertedNotice.customFunctions?.length ? (
            <p className="hint">Retired custom functions without a text equivalent: {st.convertedNotice.customFunctions.join(', ')}.</p>
          ) : null}
          <div>
            <button type="button" className="ghost small-btn" onClick={() => setSheets((cur) => ({ ...cur, convertedNotice: null }))}>Dismiss</button>
          </div>
        </div>
      )}
      {deletedUndo && (
        <div className="card row tight" role="status" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Deleted “{deletedUndo.name}”. Sheet AI will not recreate it.</span>
          <button type="button" className="ghost small-btn" onClick={handleUndoDelete}>Undo</button>
        </div>
      )}
      {notice && <p className="note" role="status">{notice}</p>}

      {!creating && !selected && (
        <div className="cf-subtabs" role="tablist" aria-label="Sheet views">
          <button type="button" role="tab" aria-selected={tab === 'sheets'} onClick={() => setTab('sheets')}>Sheets ({list.length})</button>
          <button type="button" role="tab" aria-selected={tab === 'changes'} onClick={() => setTab('changes')}>Changes ({st.history.length})</button>
        </div>
      )}

      {creating ? (
        <div className="stack">
          <button type="button" className="ghost mech-back" onClick={() => setCreating(false)}>‹ All sheets</button>
          <h3>New text sheet</h3>
          <Field label="Link to cast member (optional)">
            <select value={createCastId} onChange={(e) => {
              setCreateCastId(e.target.value);
              const hit = story.cast.find((c) => c.id === e.target.value);
              if (hit && !createName.trim()) setCreateName(hit.name);
            }}>
              <option value="">No cast link</option>
              {story.cast.map((c) => <option key={c.id} value={c.id} disabled={list.some((s) => s.castId === c.id)}>{c.name}{c.isPlayer ? ' (Protagonist)' : ''}</option>)}
            </select>
          </Field>
          <Field label="Sheet name"><input value={createName} maxLength={120} onChange={(e) => setCreateName(e.target.value)} /></Field>
          <Field label="Sheet text" hint="One fact per line. Use Section: headings and ! to lock lines.">
            <textarea className="mono" rows={10} value={createText} placeholder={'HP 80/80\nMP 40/40\nAttributes:\nStrength 12\nInventory:\nMinor potion x2'} onChange={(e) => setCreateText(e.target.value)} />
          </Field>
          {createText.length > WARN_SHEET_CHARS && (
            <p className="hint">Long sheet: about {estimateTokens(createText)} tokens in every message.</p>
          )}
          <div className="row tight">
            <button type="button" disabled={!createName.trim()} onClick={handleCreate}>Create sheet</button>
            <button type="button" className="ghost" onClick={() => setCreating(false)}>Cancel</button>
          </div>
        </div>
      ) : selected ? (
        <div className="stack mech-detail">
          <button type="button" className="ghost mech-back" onClick={() => { setSelectedId(null); setEditing(false); }}>‹ All sheets</button>
          <div className="mech-nameplate">
            <h3>{selected.name}</h3>
            <span>{selected.isProtagonist ? 'Protagonist' : selected.status === 'waiting' ? 'Not in the story yet' : selected.status === 'archived' ? 'Archived' : 'Active'} · {selected.origin}</span>
          </div>

          {editing ? (
            <div className="stack">
              <Field label="Sheet text" hint="Prefix any line or Section: with ! so Sheet AI never modifies it.">
                <textarea className="mono" rows={16} value={draftText} autoFocus onChange={(e) => setDraftText(e.target.value)} />
              </Field>
              {draftText.length > WARN_SHEET_CHARS && (
                <p className="hint">Long sheet: about {estimateTokens(draftText)} tokens in every message.</p>
              )}
              <div className="row tight">
                <button
                  type="button"
                  onClick={() => {
                    updateSheetOne(selected.id, { text: draftText }, `${selected.name}: sheet edited by hand`);
                    setEditing(false);
                  }}
                >
                  Save
                </button>
                <button type="button" className="ghost" onClick={() => setEditing(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <>
              <div className="card">
                <RenderedTextSheet text={selected.text} />
              </div>
              <div className="row tight wrap">
                <button type="button" onClick={() => { setDraftText(selected.text); setEditing(true); }}>Edit as text</button>
                {selected.status === 'waiting' && (
                  <button type="button" className="ghost" onClick={() => updateSheetOne(selected.id, { status: 'active' })}>Activate now</button>
                )}
                {(!selected.isProtagonist || selected.status === 'archived') && (
                  <button type="button" className="ghost" onClick={() => updateSheetOne(selected.id, { status: selected.status === 'archived' ? 'active' : 'archived' })}>
                    {selected.status === 'archived' ? 'Restore from archive' : 'Archive'}
                  </button>
                )}
                <button type="button" className="ghost danger" onClick={() => handleDelete(selected)}>Delete</button>
              </div>

              <details className="settings-section">
                <summary><span>Sheet options</span></summary>
                <div className="settings-section-body stack">
                  <label className="switch">
                    <span>AI updates</span>
                    <input type="checkbox" role="switch" checked={selected.aiUpdates} onChange={(e) => updateSheetOne(selected.id, { aiUpdates: e.target.checked })} />
                  </label>
                  <Field label="Send to the narrator">
                    <select value={selected.send} onChange={(e) => updateSheetOne(selected.id, { send: e.target.value as SheetSendMode })}>
                      <option value="auto">Auto (when in scene)</option>
                      <option value="always">Always</option>
                      <option value="never">Never</option>
                    </select>
                  </Field>
                  <p className="hint">Never hides the sheet from the narrator and coach. Turn off AI updates as well to keep it out of Sheet AI requests.</p>
                  <SheetAliases value={selected.aliases} onChange={(aliases) => updateSheetOne(selected.id, { aliases })} />
                  <SheetContextControls
                    sections={parseSheet(selected.text).filter((sec) => sec.lines.length).map((sec) => sec.title)}
                    context={selected.context}
                    onChange={(context) => setSheets((cur) => ({
                      ...cur,
                      list: cur.list.map((sh) => (sh.id === selected.id ? { ...setOpt(sh, 'context', context), updatedAt: Date.now() } : sh)),
                    }))}
                  />
                  {!selected.castId && (
                    <div className="stack tight">
                      <p className="hint">This sheet is not linked to a cast profile.</p>
                      <div className="row tight wrap">
                        <button type="button" className="ghost small-btn" onClick={() => handleCreateProfileFromSheet(selected)}>Create profile</button>
                        <select
                          aria-label="Link to cast member"
                          value=""
                          onChange={(e) => {
                            const cid = e.target.value;
                            const cm = story.cast.find((c) => c.id === cid);
                            if (cm) updateSheetOne(selected.id, { castId: cm.id, name: cm.name, ...(cm.isPlayer ? { isProtagonist: true } : {}) });
                          }}
                        >
                          <option value="">Link to…</option>
                          {story.cast.filter((c) => !list.some((s) => s.castId === c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                      </div>
                      {list.length > 1 && (
                        <div className="row tight">
                          <select aria-label="Merge into sheet" value={mergeTargetId} onChange={(e) => setMergeTargetId(e.target.value)}>
                            <option value="">Merge into…</option>
                            {list.filter((s) => s.id !== selected.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                          </select>
                          <button type="button" className="ghost small-btn" disabled={!mergeTargetId} onClick={() => handleMerge(selected, mergeTargetId)}>Merge</button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </details>
            </>
          )}
        </div>
      ) : tab === 'changes' ? (
        <div className="stack">
          {st.history.length === 0 ? (
            <p className="hint">No recorded sheet changes yet.</p>
          ) : (
            [...st.history].reverse().map((c) => (
              <div key={c.id} className="card row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong>{c.sheetName}</strong> <span className="tag">{c.by}</span> <span className="hint">{c.result}</span>
                  <div className="hint" style={{ overflowWrap: 'anywhere' }}>
                    {c.before && c.after ? `${c.before} → ${c.after}` : c.after ?? c.before ?? ''}
                  </div>
                </div>
                {!c.undone && ['added', 'changed', 'removed', 'created'].includes(c.result) && (
                  <button type="button" className="ghost small-btn" onClick={() => handleUndoChange(c.id)}>Undo</button>
                )}
                {c.undone && <span className="hint">Undone</span>}
              </div>
            ))
          )}
        </div>
      ) : (
        <>
          <div className="mech-roster-tools">
            <input type="search" aria-label="Find a sheet" placeholder="Find a name or alias" value={search} onChange={(e) => setSearch(e.target.value)} />
            <button type="button" className="mech-primary" onClick={() => { setCreating(true); setCreateCastId(''); setCreateName(''); setCreateText(''); }}>New sheet</button>
          </div>
          {!list.length ? (
            <div className="mech-empty stack">
              <h3>No sheets yet</h3>
              <p className="hint">{!st.settings.enabled
                ? 'Write a sheet here. Enable Character sheets in Systems to use Sheet AI.'
                : st.settings.updates !== 'manual'
                  ? 'Write a sheet now or wait for the next scheduled Sheet AI update.'
                  : 'Manual updates are on. Write a sheet now or ask Sheet AI to build one after the first reply.'}</p>
              <div className="row tight wrap">
                {onUpdateNow && <button type="button" disabled={busy || updatingSheets} onClick={onUpdateNow}>Create now</button>}
                {onBuildFromStory && story.turns.length > 0 && (
                  <button type="button" className="ghost" disabled={busy || updatingSheets} onClick={onBuildFromStory}>Build sheets from the story</button>
                )}
                <button type="button" className="ghost" onClick={() => setCreating(true)}>Write it myself</button>
              </div>
            </div>
          ) : (
            <>
              {!filtered.length && <p className="note">No sheets match that name or alias.</p>}
              {renderGroup('In this scene', inScene)}
              {renderGroup('Others', others)}
              {renderGroup('Not in the story yet', waiting)}
              {renderGroup('Archived', archived)}
              {(onUpdateNow || (onBuildFromStory && story.turns.length > 0)) && (
                <div className="row tight wrap">
                  {onUpdateNow && <button type="button" className="ghost" disabled={busy || updatingSheets} onClick={onUpdateNow}>
                    {updatingSheets ? 'Updating sheets…' : 'Update now'}
                  </button>}
                  {onBuildFromStory && story.turns.length > 0 && (
                    <button type="button" className="ghost" disabled={busy || updatingSheets} onClick={onBuildFromStory}>Build sheets from the story</button>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
