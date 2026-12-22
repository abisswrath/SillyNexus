import { useState } from 'react';
import { SHEET_GROUPS, type SheetEntry, type SheetGroup, type SheetSectionName } from '../core/types.ts';
import { editSheetEntry, parseSheet, printSheet, sheetContent, sheetSections, WARN_SHEET_CHARS } from '../core/sheets.ts';
import { sheetEntry, sheetGroup } from '../core/sheetRecords.ts';
import { estimateTokens } from '../core/prompts.ts';
import { newId } from '../core/ids.ts';
import { Field } from './common.tsx';
import { Icon } from './icons.tsx';
import { VaultDialog } from './VaultDialog.tsx';
import './SheetEditor.css';

const categories: [SheetGroup, string][] = [['stats', 'Stats'], ['inventory', 'Inventory'], ['abilities', 'Abilities']];
const singular: Record<SheetSectionName, string> = {
  Vitals: 'vital', Attributes: 'attribute', Conditions: 'effect', Equipment: 'slot', Inventory: 'item',
  Money: 'currency', Resources: 'resource', Skills: 'skill', Spells: 'spell', 'Special actions': 'special action',
};

export function StartingSheetField({ text = '', onChange }: { text?: string; onChange: (value?: string) => void }) {
  const [open, setOpen] = useState(false);
  const { records } = sheetContent(text);
  return (
    <div className="stack tight">
      <button type="button" className="ghost" onClick={() => setOpen(true)}>{text ? 'Edit character sheet' : 'Add character sheet'}</button>
      {text && <p className="hint">Stats: {records.stats.length} · Inventory: {records.inventory.length} · Abilities: {records.abilities.length}</p>}
      {open && <VaultDialog title="Starting character sheet" onClose={() => setOpen(false)} wide>
        <SheetEditor text={text} onCancel={() => setOpen(false)} onSave={value => { onChange(value.trim() ? value : undefined); setOpen(false); }} />
      </VaultDialog>}
    </div>
  );
}

interface Row {
  id: string;
  index?: number;
  entry: SheetEntry;
  dirty?: boolean;
  removed?: boolean;
}

function rowsOf(text: string): Row[] {
  return parseSheet(text).flatMap(section => section.lines.flatMap((line, index) => {
    const entry = sheetEntry(section.key, line);
    return entry ? [{ id: `${section.key}:${index}`, index, entry }] : [];
  }));
}

function EntryFields({ entry, change, locked }: { entry: SheetEntry; change: (patch: Partial<SheetEntry>) => void; locked: boolean }) {
  const { section } = entry;
  const ability = sheetGroup(section) === 'abilities';
  const item = section === 'Inventory';
  const effect = section === 'Conditions';
  const equipment = section === 'Equipment';
  return (
    <div className="sheet-fields">
      <Field label={equipment ? 'Slot' : 'Name'}>
        <input autoFocus value={entry.name} maxLength={60} onChange={e => change({ name: e.target.value })} />
      </Field>
      {item
        ? <Field label="Quantity"><input type="number" min={1} max={999999} step={1} value={entry.quantity ?? ''} onChange={e => change({ quantity: e.target.value === '' ? undefined : Number(e.target.value) })} /></Field>
        : ability || effect
          ? <Field label={effect ? 'Duration' : 'Rank'}><input value={entry.tag ?? ''} maxLength={28} onChange={e => change({ tag: e.target.value })} /></Field>
          : <Field label={equipment ? 'Equipped item' : 'Value'}><input value={entry.value ?? ''} onChange={e => change({ value: e.target.value })} /></Field>}
      {item && <Field label="Rarity"><input value={entry.tag ?? ''} maxLength={24} onChange={e => change({ tag: e.target.value })} /></Field>}
      {(section === 'Vitals' || section === 'Attributes' || section === 'Resources') &&
        <Field label="Maximum"><input inputMode="decimal" value={entry.max ?? ''} onChange={e => change({ max: e.target.value })} /></Field>}
      {(ability || effect || item || entry.detail !== undefined) &&
        <Field label={ability ? 'Effect and cost' : effect ? 'Modifier' : 'Details'}>
          <textarea rows={2} value={entry.detail ?? ''} onChange={e => change({ detail: e.target.value.replace(/[\r\n]+/g, ' ') })} />
        </Field>}
      <label className="sheet-lock">
        <input type="checkbox" checked={locked || !!entry.locked} disabled={locked} onChange={e => change({ locked: e.target.checked })} />
        {locked ? 'Section locked' : 'Lock against AI edits'}
      </label>
    </div>
  );
}

export function SheetEditor({ text, onSave, onCancel, create, disabled }: {
  text: string; onSave: (text: string) => void; onCancel: () => void; create?: boolean; disabled?: boolean;
}) {
  const [initial] = useState(text);
  const [source, setSource] = useState(text);
  const [raw, setRaw] = useState(false);
  const [rows, setRows] = useState(() => rowsOf(text));
  const [group, setGroup] = useState<SheetGroup>('stats');
  const [open, setOpen] = useState('');
  const [error, setError] = useState('');
  const sections = parseSheet(source);
  const stale = initial !== text;
  const add = (section: SheetSectionName) => {
    const id = newId('row');
    setRows(prev => [...prev, { id, dirty: true, entry: { section, name: '', ...(section === 'Inventory' ? { quantity: 1 } : {}) } }]);
    setOpen(id);
    setError('');
  };
  const patch = (row: Row, update: Partial<SheetEntry>, removed = false) => {
    setRows(prev => prev.map(r => r.id === row.id ? { ...r, dirty: true, removed, entry: { ...r.entry, ...update } } : r));
    setError('');
  };
  const finish = (asText: boolean) => {
    let next = source;
    // Remove from the end so original row indices stay valid, then append new rows in creation order.
    const changed = rows.filter(r => r.dirty && r.index !== undefined).reverse();
    const added = rows.filter(r => r.index === undefined && !r.removed);
    for (const row of [...changed, ...added]) {
      try {
        next = editSheetEntry(next, row.entry.section, row.index, row.removed ? null : row.entry);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Check the entry before saving.');
        setGroup(sheetGroup(row.entry.section)!);
        setOpen(row.id);
        return;
      }
    }
    if (asText) {
      setSource(next);
      setRows([]);
      setOpen('');
      setRaw(true);
    } else onSave(next);
  };
  const activeText = raw ? printSheet(sheetSections(source)) : '';
  const unfiled = sheetSections(source, true);
  return (
    <div className="sheet-editor stack">
      {raw ? (
        <Field label="Sheet text" hint="Paste a sheet with section headings. Notes and unsupported fields stay unfiled and are never sent as sheet data.">
          <textarea className="mono" rows={12} autoFocus value={source} onChange={e => setSource(e.target.value)} />
        </Field>
      ) : <>
        <div className="sheet-categories" role="group" aria-label="Sheet categories">
          {categories.map(([id, name]) => <button key={id} type="button" className="ghost" aria-pressed={id === group}
            onClick={() => { setGroup(id); setOpen(''); }}>{name}</button>)}
        </div>
        {SHEET_GROUPS[group].map(section => {
          const locked = !!sections.find(s => s.key === section)?.locked;
          return <section key={section} className="sheet-records" aria-label={section}>
            <header><strong>{section}</strong>
              <button type="button" className="ghost" aria-label={`Add ${singular[section]}`} onClick={() => add(section)}><Icon kind="plus" size={16} />Add</button>
            </header>
            {rows.filter(r => r.entry.section === section && !r.removed).map(row => {
              const e = row.entry;
              const value = e.quantity !== undefined ? `×${e.quantity}` : e.value ? `${e.value}${e.max ? `/${e.max}` : ''}` : e.tag;
              return <div key={row.id} className="sheet-record">
                <button type="button" className="ghost" aria-expanded={open === row.id} onClick={() => setOpen(open === row.id ? '' : row.id)}>
                  {(locked || e.locked) && <Icon kind="lock" size={14} />}
                  <span>{e.name || `New ${singular[section]}`}</span>
                  {value && <strong>{value}</strong>}<Icon kind="writing" size={16} />
                </button>
                {open === row.id && <div className="sheet-edit-row">
                  <EntryFields entry={e} locked={locked} change={update => patch(row, update)} />
                  <button type="button" className="ghost danger" onClick={() => patch(row, {}, true)}>Remove entry</button>
                </div>}
              </div>;
            })}
          </section>;
        })}
        {unfiled.length > 0 && <details className="sheet-unfiled">
          <summary>Unfiled text · not sent</summary>
          <p className="hint">Kept for reference. Move story details into Codex or memory.</p>
          <pre>{printSheet(unfiled)}</pre>
        </details>}
      </>}
      {activeText.length > WARN_SHEET_CHARS && <p className="hint">Long sheet: about {estimateTokens(activeText)} tokens before field filters.</p>}
      {(stale || error) && <p className="warn" role="alert">{stale ? 'The sheet changed. Cancel and reopen it before saving.' : error}</p>}
      <div className="row tight wrap sheet-editor-actions">
        <button type="button" disabled={disabled || stale} onClick={() => finish(false)}>{create ? 'Create sheet' : 'Save'}</button>
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        <button type="button" className="ghost" onClick={() => {
          if (raw) { setRows(rowsOf(source)); setRaw(false); } else finish(true);
        }}>{raw ? 'Edit fields' : 'Edit text'}</button>
      </div>
    </div>
  );
}
