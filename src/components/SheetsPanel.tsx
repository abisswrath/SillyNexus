import { useId, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import { QUEST_STATUSES, SHEET_KINDS, SHEET_STATUSES } from '../core/types.ts';
import type { Character, Journal, Mechanics, MechSheet, QuestStatus, SheetKind, SheetStatus, Story } from '../core/types.ts';
import { createSheet, deleteSheet, linkSheet, mechanicsOn, setStatus, updateSheet } from '../core/mechanics/index.ts';
import type { SheetDraft } from '../core/mechanics/index.ts';
import { LIMITS, mint } from '../core/mechanics/common.ts';
import { Field } from './common.tsx';
import { CustomFunctionsTab, CustomStoresTab } from './CustomFunctionsPanel.tsx';
import './SheetsPanel.css';

type Apply = (edit: Mechanics | string) => string | null;
export type SheetsTab = 'sheets' | 'stores' | 'functions';
export interface SheetDestination { sheetId?: string; castId?: string; tab?: SheetsTab }
const kinds: Record<SheetKind, string> = { protagonist: 'Protagonist', companion: 'Companion', npc: 'NPC', monster: 'Monster', creature: 'Temporary creature' };
const statuses: Record<SheetStatus, string> = { active: 'Active', absent: 'Absent', archived: 'Archived' };

// Keep the spelling being typed (including trailing spaces); the engine owns the canonical saved value.
function LiveField({ label, value, change, limit, rows, numeric, placeholder }: {
  label: string; value: string; change: (text: string) => string | null; limit?: number; rows?: number; numeric?: boolean; placeholder?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const props = {
    value: draft ?? value, placeholder, maxLength: limit, 'aria-invalid': !!error, 'aria-describedby': error ? id : undefined,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const next = e.currentTarget.value;
      setDraft(next);
      setError(change(next));
    },
    onBlur: () => { if (!error) setDraft(null); },
  };
  return <div className="mech-field">
    <Field label={label}>{rows ? <textarea {...props} rows={rows} /> : <input {...props} inputMode={numeric ? 'numeric' : 'text'} />}</Field>
    {error && <div className="mech-invalid"><span id={id} role="alert">Not saved: {error}</span>{' '}
      <button type="button" className="ghost small-btn" onClick={() => { setDraft(null); setError(null); }}>Restore saved value</button></div>}
  </div>;
}

function NewSheet({ m, cast, castId, apply, onCreated, back }: {
  m: Mechanics; cast: Character[]; castId?: string; apply: Apply; onCreated: (id: string) => void; back: () => void;
}) {
  const initial = cast.find((c) => c.id === castId);
  const player = cast.find((c) => c.isPlayer);
  const [name, setName] = useState(initial?.name ?? '');
  const [kind, setKind] = useState<SheetKind>(initial?.isPlayer ? 'protagonist' : 'npc');
  const [link, setLink] = useState(initial?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const linked = (id: string) => m.sheets.some((s) => s.castId === id);
  const canProtagonist = player && !linked(player.id) && !m.sheets.some((s) => s.kind === 'protagonist');
  return <form className="stack" onSubmit={(e) => {
    e.preventDefault();
    const result = createSheet(m, { name, kind, castId: kind === 'protagonist' ? player?.id : link || null }, cast);
    const problem = apply(result);
    setError(problem);
    if (!problem && typeof result !== 'string') onCreated(result.sheets[result.sheets.length - 1]!.id);
  }}>
    <button type="button" className="ghost mech-back" onClick={back}>‹ All sheets</button>
    <h3>New sheet</h3>
    <Field label="Sheet name"><input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
    <Field label="Sheet kind"><select value={kind} onChange={(e) => {
      const k = e.target.value as SheetKind;
      setKind(k);
      if (k === 'protagonist') { setName(player?.name ?? name); setLink(player?.id ?? ''); }
      else if (kind === 'protagonist') setLink('');
    }}>{SHEET_KINDS.map((k) => <option key={k} value={k} disabled={k === 'protagonist' && !canProtagonist}>{kinds[k]}</option>)}</select></Field>
    <Field label="Linked cast member" hint="A link uses an existing cast profile and its gallery images. An unlinked sheet does not add anyone to the cast.">
      <select value={link} disabled={kind === 'protagonist'} onChange={(e) => {
        setLink(e.target.value);
        if (!name.trim()) setName(cast.find((c) => c.id === e.target.value)?.name ?? '');
      }}>
        <option value="">No cast link</option>
        {cast.filter((c) => c.isPlayer === (kind === 'protagonist')).map((c) => <option key={c.id} value={c.id} disabled={linked(c.id)}>{c.name}{linked(c.id) ? ' (already linked)' : ''}</option>)}
      </select>
    </Field>
    {!player && <p className="hint">To create a protagonist sheet, first mark a character as your protagonist under Cast.</p>}
    {error && <p className="warn" role="alert">{error}</p>}
    <button type="submit" className="mech-primary" disabled={!name.trim()}>Create sheet</button>
  </form>;
}

function Entries<T extends { name: string }>({ title, singular, rows, summary, children, add, remove, nameLimit = 60, rowKey }: {
  title: string; singular: string; rows: T[]; summary: (row: T) => string;
  children: (row: T, index: number) => ReactNode; add: (name: string) => string | null; remove: (index: number) => void;
  nameLimit?: number; rowKey?: (row: T) => string;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  return <section className="mech-entries" aria-label={title}>
    <div className="mech-section-head"><h4>{title} <span className="count">{rows.length}</span></h4>
      <button type="button" className="ghost small-btn" onClick={() => {
        setAdding(true); setName(''); setError(null); requestAnimationFrame(() => inputRef.current?.focus());
      }}>Add {singular}</button></div>
    {rows.map((r, i) => <div key={rowKey ? rowKey(r) : i} className="mech-entry">
      <button type="button" className="mech-entry-toggle" aria-label={`Edit ${singular}: ${r.name}`} aria-expanded={editing === i} onClick={() => setEditing(editing === i ? null : i)}>
        <strong>{r.name}</strong><span>{summary(r)}</span><span className="mech-chevron" aria-hidden="true">{editing === i ? '⌄' : '›'}</span>
      </button>
      {editing === i && <div className="stack mech-entry-form">
        {children(r, i)}
        <button type="button" className="ghost small-btn danger-text" onClick={() => { remove(i); setEditing(null); }}>Remove {singular}</button>
      </div>}
    </div>)}
    {adding && <form className="mech-add-row" onSubmit={(e) => {
      e.preventDefault();
      const problem = add(name.trim());
      setError(problem);
      if (!problem) { setAdding(false); setEditing(rows.length); }
    }}>
      <Field label={`New ${singular} name`}><input ref={inputRef} required maxLength={nameLimit} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="row tight"><button type="submit" disabled={!name.trim()}>Add</button><button type="button" className="ghost" onClick={() => setAdding(false)}>Cancel</button></div>
      {error && <p className="warn" role="alert">{error}</p>}
    </form>}
  </section>;
}

const replaceAt = <T,>(rows: T[], i: number, patch: Partial<T>) => rows.map((r, n) => n === i ? { ...r, ...patch } : r);
const without = <T,>(rows: T[], i: number) => rows.filter((_, n) => n !== i);
const statValue = ({ value, max }: MechSheet['stats'][number]) => max === undefined ? String(value) : `${value} / ${max}`;
export const newCampaignJournal = (): Journal => ({ situation: '', objectives: [], quests: [], rev: 0 });

function JournalEditor({ m, apply }: { m: Mechanics; apply: Apply }) {
  const [problem, setProblem] = useState<string | null>(null);
  const j = m.journal ?? newCampaignJournal();
  const patch = (change: Partial<Omit<Journal, 'rev'>>) => apply({ ...m, journal: { ...j, ...change, rev: j.rev + 1 } });
  const labels: Record<QuestStatus, string> = { active: 'Active', done: 'Done', failed: 'Failed', dropped: 'Dropped' };
  const active = j.quests.filter((q) => q.status === 'active').length;
  return <details className="settings-section mech-journal">
    <summary><span>Campaign journal</span><span className="section-detail">{active} active {active === 1 ? 'quest' : 'quests'}</span></summary>
    <div className="settings-section-body stack">
      <p className="hint">Keep the current situation, objectives and quest progress here. Replace details as they change.</p>
      <LiveField label="Current situation" rows={3} limit={1000} value={j.situation} change={(s) => patch({ situation: s.trim() })} />
      <LiveField label="Objectives (one per line)" rows={3} value={j.objectives.join('\n')} change={(value) => {
        const objectives = value.split('\n').map((v) => v.trim()).filter(Boolean);
        if (objectives.length > LIMITS.objectives || objectives.some((v) => v.length > 160)) return `Use up to ${LIMITS.objectives} objectives of 160 characters each.`;
        return patch({ objectives });
      }} />
      <Entries title="Quests" singular="quest" nameLimit={80} rows={j.quests.map((q) => ({ ...q, name: q.title }))}
        rowKey={(q) => q.id} summary={(q) => labels[q.status]}
        add={(title) => j.quests.length >= LIMITS.quests ? `The journal can hold up to ${LIMITS.quests} quests.`
          : patch({ quests: [...j.quests, { id: mint('q', new Set(j.quests.map((q) => q.id))), title, progress: '', status: 'active' }] })}
        remove={(i) => setProblem(patch({ quests: without(j.quests, i) }))}>
        {(q, i) => <>
          <LiveField label="Quest title" limit={80} value={q.title} change={(v) => v.trim() ? patch({ quests: replaceAt(j.quests, i, { title: v.trim() }) }) : 'A quest needs a title.'} />
          <Field label="Quest status"><select value={q.status} onChange={(e) => setProblem(patch({ quests: replaceAt(j.quests, i, { status: e.target.value as QuestStatus }) }))}>
            {QUEST_STATUSES.map((v) => <option key={v} value={v}>{labels[v]}</option>)}
          </select></Field>
          <LiveField label="Quest progress" limit={300} rows={2} value={q.progress} change={(v) => patch({ quests: replaceAt(j.quests, i, { progress: v.trim() }) })} />
        </>}
      </Entries>
      {problem && <p className="warn" role="alert">{problem}</p>}
    </div>
  </details>;
}

function SheetDetail({ m, sheet: s, cast, apply, back }: { m: Mechanics; sheet: MechSheet; cast: Character[]; apply: Apply; back: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const patch = (p: Partial<SheetDraft>) => apply(updateSheet(m, s.id, p, cast));
  const status = (v: SheetStatus) => setProblem(apply(setStatus(m, s.id, v)));
  const castMember = cast.find((c) => c.id === s.castId);
  return <div className="stack mech-detail">
    <button type="button" className="ghost mech-back" onClick={back}>‹ All sheets</button>
    <div className="mech-nameplate"><h3>{s.name}</h3><span>{kinds[s.kind]} · {statuses[s.status]}{castMember ? ` · Linked to ${castMember.name}` : ' · No cast link'}</span></div>
    <details className="prompt-block mech-identity">
      <summary>Name, aliases &amp; cast link</summary>
      <div className="stack">
        <LiveField label="Sheet name" value={s.name} limit={60} change={(name) => patch({ name })} />
        <LiveField label="Aliases (one per line)" rows={2} value={s.aliases.join('\n')} change={(v) => patch({ aliases: v.split('\n').map((n) => n.trim()).filter(Boolean) })} />
        <Field label="Sheet kind"><select value={s.kind} onChange={(e) => {
          const kind = e.target.value as SheetKind;
          setProblem(patch({ kind, ...(kind === 'protagonist' ? { status: 'active' } : { castId: castMember?.isPlayer ? null : s.castId }) }));
        }}>{SHEET_KINDS.map((k) => <option key={k} value={k} disabled={k === 'protagonist' && (!cast.some((c) => c.isPlayer) || m.sheets.some((v) => v.id !== s.id && v.kind === k))}>{kinds[k]}</option>)}</select></Field>
        <Field label="Linked cast member"><select value={s.castId ?? ''} disabled={s.kind === 'protagonist' && !!castMember?.isPlayer} onChange={(e) => setProblem(apply(linkSheet(m, s.id, e.target.value || null, cast)))}>
          <option value="">{s.kind === 'protagonist' ? 'Choose the protagonist' : 'No cast link'}</option>
          {cast.filter((c) => c.isPlayer === (s.kind === 'protagonist')).map((c) => <option key={c.id} value={c.id} disabled={m.sheets.some((v) => v.id !== s.id && v.castId === c.id)}>{c.name}</option>)}
        </select></Field>
        <small className="hint">Sheet ID: <code>{s.id}</code> · Revision {s.rev} · Created by {s.createdBy === 'dm' ? 'DM' : s.createdBy}</small>
        <small className="hint">Created {new Date(s.createdAt).toLocaleString('en-US')} · Updated {new Date(s.updatedAt).toLocaleString('en-US')}</small>
      </div>
    </details>
    <Entries title="Stats" singular="stat" rows={s.stats} summary={statValue}
      add={(name) => patch({ stats: [...s.stats, { name, value: 0 }] })} remove={(i) => setProblem(patch({ stats: without(s.stats, i) }))}>
      {(r, i) => <>
        <LiveField label="Stat name" limit={60} value={r.name} change={(name) => patch({ stats: replaceAt(s.stats, i, { name }) })} />
        <div className="mech-pair">
          <LiveField label="Stat value" limit={60} value={String(r.value)} change={(value) => patch({ stats: replaceAt(s.stats, i, { value }) })} />
          <LiveField label="Maximum" placeholder="No maximum" numeric value={String(r.max ?? '')} change={(v) => patch({ stats: replaceAt(s.stats, i, { max: v.trim() ? Number(v) : undefined }) })} />
        </div>
      </>}
    </Entries>
    <Entries title="Inventory & equipment" singular="item" rows={s.items} summary={(r) => `${r.equipped ? 'Equipped · ' : ''}×${r.qty}${r.notes ? ` · ${r.notes}` : ''}`}
      add={(name) => patch({ items: [...s.items, { name, qty: 1 }] })} remove={(i) => setProblem(patch({ items: without(s.items, i) }))}>
      {(r, i) => <>
        <LiveField label="Item name" limit={60} value={r.name} change={(name) => patch({ items: replaceAt(s.items, i, { name }) })} />
        <div className="mech-pair"><LiveField label="Quantity" numeric value={String(r.qty)} change={(v) => patch({ items: replaceAt(s.items, i, { qty: Number(v) }) })} />
          <label className="check"><input type="checkbox" checked={r.equipped === true} onChange={(e) => setProblem(patch({ items: replaceAt(s.items, i, { equipped: e.target.checked }) }))} /> Equipped</label></div>
        <LiveField label="Item notes" rows={2} limit={200} value={r.notes ?? ''} change={(notes) => patch({ items: replaceAt(s.items, i, { notes }) })} />
      </>}
    </Entries>
    <Entries title="Abilities & attacks" singular="ability" rows={s.abilities} summary={(r) => r.text}
      add={(name) => patch({ abilities: [...s.abilities, { name, text: '' }] })} remove={(i) => setProblem(patch({ abilities: without(s.abilities, i) }))}>
      {(r, i) => <>
        <LiveField label="Ability name" limit={60} value={r.name} change={(name) => patch({ abilities: replaceAt(s.abilities, i, { name }) })} />
        <LiveField label="Ability description" rows={2} limit={300} value={r.text} change={(text) => patch({ abilities: replaceAt(s.abilities, i, { text }) })} />
      </>}
    </Entries>
    <Entries title="Conditions" singular="condition" rows={s.conditions} summary={(r) => r.note ?? ''}
      add={(name) => patch({ conditions: [...s.conditions, { name }] })} remove={(i) => setProblem(patch({ conditions: without(s.conditions, i) }))}>
      {(r, i) => <>
        <LiveField label="Condition name" limit={60} value={r.name} change={(name) => patch({ conditions: replaceAt(s.conditions, i, { name }) })} />
        <LiveField label="Condition note" rows={2} limit={200} value={r.note ?? ''} change={(note) => patch({ conditions: replaceAt(s.conditions, i, { note }) })} />
      </>}
    </Entries>
    <LiveField label="Sheet notes" rows={2} limit={600} value={s.notes} change={(notes) => patch({ notes })} />
    <section className="stack mech-lifecycle" aria-label="Sheet status">
      <h4>Scene &amp; archive</h4>
      <p className="hint">{s.kind === 'protagonist' ? 'Your protagonist stays active.' : 'Absent means out of this scene. Archived means retired from play. Both keep the full sheet.'}</p>
      <div className="row tight">
        {s.kind !== 'protagonist' && (s.status !== 'active'
          ? <button type="button" className="ghost" onClick={() => status('active')}>Reactivate</button>
          : <button type="button" className="ghost" onClick={() => status('absent')}>Remove from scene</button>)}
        {s.kind !== 'protagonist' && s.status !== 'archived' && <button type="button" className="ghost" onClick={() => status('archived')}>Archive sheet</button>}
        {!deleting && <button type="button" className="ghost danger-text" onClick={() => setDeleting(true)}>Delete sheet…</button>}
      </div>
      {deleting && <div className="stack mech-confirm" role="group" aria-label="Confirm sheet deletion">
        <strong>Delete {s.name}?</strong><p>This removes the sheet and all its fields. Its cast profile and gallery images stay. To keep the sheet for later, archive it instead.</p>
        <div className="row tight"><button type="button" className="ghost" onClick={() => setDeleting(false)}>Keep sheet</button>
          <button type="button" className="ghost danger" onClick={() => {
            const error = apply(deleteSheet(m, s.id)); if (error) setProblem(error); else back();
          }}>Confirm deletion</button></div>
      </div>}
    </section>
    {problem && <p className="warn" role="alert">{problem}</p>}
  </div>;
}

export function SheetsPanel({ story, initial, apply }: { story: Story; initial?: SheetDestination; apply: Apply }) {
  const [tab, setTab] = useState<SheetsTab>(() => initial?.tab ?? 'sheets');
  const [selected, setSelected] = useState<string | null>(() => initial?.sheetId ?? story.mechanics?.sheets.find((s) => s.castId === initial?.castId)?.id ?? null);
  const [creating, setCreating] = useState(!!initial?.castId && !selected);
  const [createFor, setCreateFor] = useState(initial?.castId);
  const [search, setSearch] = useState('');
  if (!mechanicsOn(story)) return <p className="note">Sheets are off for this story.</p>;
  const m = story.mechanics;
  const selectedSheet = m.sheets.find((s) => s.id === selected);
  const back = () => { setSelected(null); setCreating(false); setCreateFor(undefined); };
  const query = search.trim().toLowerCase();
  const filtered = m.sheets.filter((s) => [s.name, ...s.aliases].some((n) => n.toLowerCase().includes(query)));
  const storeCount = m.customStores?.length ?? 0;
  const fnCount = m.customFunctions?.length ?? 0;
  return <div className="stack mech-panel">
    {!creating && !selectedSheet && (
      <div className="cf-subtabs" role="tablist" aria-label="Mechanics sections">
        <button type="button" role="tab" aria-selected={tab === 'sheets'} onClick={() => setTab('sheets')}>Sheets ({m.sheets.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'stores'} onClick={() => setTab('stores')}>Tables &amp; Notes{storeCount ? ` (${storeCount})` : ''}</button>
        <button type="button" role="tab" aria-selected={tab === 'functions'} onClick={() => setTab('functions')}>Custom Functions{fnCount ? ` (${fnCount})` : ''}</button>
      </div>
    )}
    {tab === 'stores' && !creating && !selectedSheet ? (
      <CustomStoresTab m={m} apply={apply} />
    ) : tab === 'functions' && !creating && !selectedSheet ? (
      <CustomFunctionsTab m={m} apply={apply} />
    ) : creating ? <NewSheet m={m} cast={story.cast} castId={createFor} apply={apply} back={back} onCreated={(id) => { setCreating(false); setSelected(id); }} />
      : selectedSheet ? <SheetDetail key={selectedSheet.id} m={m} sheet={selectedSheet} cast={story.cast} apply={apply} back={back} />
      : <>
        <div className="mech-roster-tools">
          <input type="search" aria-label="Find a sheet" placeholder="Find a name or alias" value={search} onChange={(e) => setSearch(e.target.value)} />
          <button type="button" className="mech-primary" onClick={() => { setCreateFor(undefined); setCreating(true); }}>New sheet</button>
        </div>
        {!m.sheets.length && <div className="mech-empty"><h3>No sheets yet</h3><p>Create just the sheets this story needs. A creature can start with a name and a single stat.</p></div>}
        {!!m.sheets.length && !filtered.length && <p className="note">No sheets match that name or alias.</p>}
        {SHEET_STATUSES.map((status) => {
          const group = filtered.filter((s) => s.status === status);
          if (!group.length) return null;
          return <section key={status} aria-label={`${statuses[status]} sheets`} className="mech-group">
            <h3>{statuses[status]} <span className="count">{group.length}</span></h3>
            {group.map((s) => <button key={s.id} type="button" className="mech-roster-row" onClick={() => setSelected(s.id)}>
              <span><strong>{s.name}</strong><small>{kinds[s.kind]}{s.castId ? ' · Cast linked' : ''}</small></span>
              <span className="mech-vitals">{s.stats.slice(0, 2).map((st) => `${st.name} ${statValue(st)}`).join(' · ')}</span>
              <span className="mech-chevron" aria-hidden="true">›</span>
            </button>)}
          </section>;
        })}
        {m.settings.journal && <JournalEditor m={m} apply={apply} />}
      </>}
    {!creating && tab === 'sheets' && <p className="hint mech-save-note">Your edits save immediately. Turn Undo is not an edit history.</p>}
  </div>;
}
