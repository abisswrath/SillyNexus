import { useEffect, useState } from 'react';
import type {
  CustomAction,
  CustomActionKind,
  CustomActionWhen,
  CustomCellValue,
  CustomColumn,
  CustomColumnType,
  CustomFunctionDef,
  CustomFunctionParam,
  CustomParamType,
  CustomStore,
  CustomStoreKind,
  Mechanics,
} from '../core/types.ts';
import { CUSTOM_ACTION_KINDS, CUSTOM_COLUMN_TYPES, CUSTOM_PARAM_TYPES, CUSTOM_STORE_KINDS } from '../core/types.ts';
import { CUSTOM_LIMITS, CUSTOM_PARAM_NAME_RE, CUSTOM_PRESETS, executeCustomFunction, validCustomFunctionName, validateCustomArgs } from '../core/mechanics/custom.ts';
import { mint } from '../core/mechanics/common.ts';
import { Field } from './common.tsx';
import './CustomFunctionsPanel.css';

type Apply = (edit: Mechanics | string) => string | null;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function actionNeededStoreKind(kind: CustomActionKind): CustomStoreKind | undefined {
  if (kind.startsWith('text_')) return 'text';
  if (kind.startsWith('char_table_')) return 'character_table';
  if (kind.startsWith('table_')) return 'table';
  return undefined;
}

function actionIssue(a: CustomAction, stores: readonly CustomStore[]): string | null {
  const neededKind = actionNeededStoreKind(a.kind);
  if (neededKind) {
    const store = stores.find((s) => s.id === a.storeId);
    if (!store) return `Choose a target ${STORE_KIND_LABELS[neededKind].toLowerCase()}.`;
    if (store.kind !== neededKind) return `Selected store "${store.name}" is not a ${STORE_KIND_LABELS[neededKind].toLowerCase()}.`;
  }
  if ((a.kind === 'table_upsert' || a.kind === 'table_add' || a.kind === 'table_delete') && !a.rowKey?.trim()) {
    return 'Specify a row key (or {{param}}).';
  }
  if (a.kind.startsWith('char_table_') || a.kind.startsWith('sheet_')) {
    if (!a.sheet?.trim()) return 'Specify a target character sheet (name, id, or {{param}}).';
  }
  if ((a.kind === 'table_add' || a.kind === 'char_table_add' || a.kind.startsWith('sheet_')) && !a.field?.trim()) {
    return a.kind.includes('table_add')
      ? 'Specify the numeric/gauge column name to modify.'
      : a.kind.includes('item')
        ? 'Specify an item name (or {{param}}).'
        : a.kind.includes('condition')
          ? 'Specify a condition name (or {{param}}).'
          : 'Specify a stat name (or {{param}}).';
  }
  if (a.kind === 'roll_dice' && !a.value?.trim()) {
    return 'Specify dice notation (e.g. 1d20 or {{dice}}).';
  }
  return null;
}

const STORE_KIND_LABELS: Record<CustomStoreKind, string> = {
  table: 'Standalone table',
  character_table: 'Character-attached table',
  text: 'Simple text block',
};

const ACTION_KIND_LABELS: Record<CustomActionKind, string> = {
  table_upsert: 'Standalone table — add or update row',
  table_add: 'Standalone table — add to number/gauge cell',
  table_delete: 'Standalone table — delete row',
  char_table_upsert: 'Character table — add or update row',
  char_table_add: 'Character table — add to number/gauge cell',
  char_table_delete: 'Character table — delete row',
  text_set: 'Text block — replace text',
  text_append: 'Text block — append line',
  text_clear: 'Text block — clear text',
  sheet_stat_set: 'Character sheet — set stat',
  sheet_stat_add: 'Character sheet — add to stat',
  sheet_item_add: 'Character sheet — add item',
  sheet_item_remove: 'Character sheet — remove item',
  sheet_condition_add: 'Character sheet — add condition',
  sheet_condition_remove: 'Character sheet — remove condition',
  roll_dice: 'Dice — roll check',
};

function defaultCellValue(col: CustomColumn): CustomCellValue {
  if (col.type === 'boolean') return false;
  if (col.type === 'number' || col.type === 'gauge') {
    const min = col.min ?? (col.type === 'gauge' ? 0 : -1_000_000_000);
    const max = col.max ?? 1_000_000_000;
    return Math.min(max, Math.max(min, 0));
  }
  return '';
}

// ---------- Custom Data Stores (Standalone Tables, Character Tables, Simple Text Blocks) ----------

function StoreEditor({ m, store, apply, onDelete }: {
  m: Mechanics;
  store: CustomStore;
  apply: Apply;
  onDelete: () => void;
}) {
  const [newColName, setNewColName] = useState('');
  const [newColType, setNewColType] = useState<CustomColumnType>('text');
  const [newColMax, setNewColMax] = useState('100');
  const [newRowSheet, setNewRowSheet] = useState(m.sheets[0]?.id ?? '');
  const [colError, setColError] = useState<string | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);
  const effectiveRowSheet = m.sheets.some((s) => s.id === newRowSheet) ? newRowSheet : (m.sheets[0]?.id ?? '');

  const patchStore = (patch: Partial<CustomStore>) => {
    const stores = (m.customStores ?? []).map((s) => (s.id === store.id ? { ...s, ...patch, rev: s.rev + 1 } : s));
    const problem = apply({ ...m, customStores: stores });
    setStoreError(problem);
  };

  const cols = store.columns ?? [];
  const rows = store.rows ?? [];

  const addColumn = () => {
    const name = newColName.trim().slice(0, 48);
    if (!name) { setColError('Enter a column name.'); return; }
    if (UNSAFE_KEYS.has(name)) { setColError(`"${name}" is a reserved property name. Choose another column name.`); return; }
    if (cols.length >= CUSTOM_LIMITS.columns) { setColError(`At most ${CUSTOM_LIMITS.columns} columns are allowed per table.`); return; }
    if (cols.some((c) => c.name.toLowerCase() === name.toLowerCase())) { setColError(`Column "${name}" already exists.`); return; }
    const maxN = Number(newColMax);
    if (newColType === 'gauge' && (!Number.isFinite(maxN) || Math.trunc(maxN) <= 0)) {
      setColError('Gauge maximum must be a positive number.');
      return;
    }
    const col: CustomColumn = {
      name,
      type: newColType,
      ...(newColType === 'gauge' ? { min: 0, max: Math.trunc(maxN) } : {}),
    };
    const nextCols = [...cols, col];
    const nextRows = rows.map((r) => ({ ...r, cells: { ...r.cells, [name]: defaultCellValue(col) } }));
    patchStore({ columns: nextCols, rows: nextRows, keyColumn: store.keyColumn ?? name });
    setColError(null);
    setNewColName('');
  };

  const removeColumn = (colName: string) => {
    if (cols.length <= 1) return;
    const nextCols = cols.filter((c) => c.name !== colName);
    const nextRows = rows.map((r) => {
      const cells = { ...r.cells };
      delete cells[colName];
      return { ...r, cells };
    });
    const nextKey = store.keyColumn === colName ? nextCols[0]!.name : store.keyColumn;
    patchStore({ columns: nextCols, rows: nextRows, keyColumn: nextKey });
  };

  const addRow = () => {
    if (rows.length >= CUSTOM_LIMITS.rows) { setStoreError(`At most ${CUSTOM_LIMITS.rows} rows are allowed.`); return; }
    if (store.kind === 'character_table' && !effectiveRowSheet) return;
    const sheetId = store.kind === 'character_table' ? effectiveRowSheet : undefined;
    const sheetName = sheetId ? m.sheets.find((s) => s.id === sheetId)?.name ?? '' : '';
    const cells: Record<string, CustomCellValue> = {};
    for (const col of cols) cells[col.name] = defaultCellValue(col);
    const keyCol = store.keyColumn ?? cols[0]?.name;
    if (keyCol && sheetName) cells[keyCol] = sheetName;
    const id = mint('r', new Set(rows.map((r) => r.id)));
    patchStore({ rows: [...rows, { id, ...(sheetId ? { sheetId } : {}), cells }] });
  };

  const setCell = (rowId: string, col: CustomColumn, raw: string | boolean) => {
    let val: CustomCellValue;
    if (col.type === 'boolean') val = Boolean(raw);
    else if (col.type === 'number' || col.type === 'gauge') {
      const n = Number(raw);
      const bounded = Number.isFinite(n) ? n : 0;
      const min = col.min ?? (col.type === 'gauge' ? 0 : -1_000_000_000);
      const max = col.max ?? 1_000_000_000;
      val = Math.min(max, Math.max(min, bounded));
    } else val = String(raw).slice(0, 300);
    patchStore({
      rows: rows.map((r) => (r.id === rowId ? { ...r, cells: { ...r.cells, [col.name]: val } } : r)),
    });
  };

  const deleteRow = (rowId: string) => patchStore({ rows: rows.filter((r) => r.id !== rowId) });

  return (
    <details className="cf-card">
      <summary className="cf-card-head">
        <strong>{store.name}</strong>
        <span className="hint">{STORE_KIND_LABELS[store.kind]}</span>
        <span className="tag">{store.kind === 'text' ? `${(store.text ?? '').length} chars` : `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`}</span>
      </summary>
      <div className="stack">
        <div className="cf-grid-2">
          <Field label="Name">
            <input maxLength={60} value={store.name} onChange={(e) => patchStore({ name: e.target.value })} />
          </Field>
          <label className="check" style={{ alignSelf: 'end', minHeight: 44 }}>
            <input type="checkbox" checked={store.includeInContext} onChange={(e) => patchStore({ includeInContext: e.target.checked })} />
            Include in narrator context
          </label>
        </div>
        <Field label="Description">
          <input maxLength={300} value={store.description} placeholder="What does this track?" onChange={(e) => patchStore({ description: e.target.value })} />
        </Field>

        {store.kind === 'text' ? (
          <Field label="Text content" hint={`Up to ${CUSTOM_LIMITS.textChars} characters.`}>
            <textarea rows={5} maxLength={CUSTOM_LIMITS.textChars} value={store.text ?? ''} onChange={(e) => patchStore({ text: e.target.value })} />
          </Field>
        ) : (
          <>
            <div className="stack tight">
              <span className="label">Columns ({cols.length})</span>
              <div className="cf-chip-row">
                {cols.map((c) => (
                  <span key={c.name} className="mech-chip">
                    <span>
                      <strong>{c.name}</strong> · {c.type}{c.type === 'gauge' && c.max !== undefined ? ` (${c.min ?? 0}..${c.max})` : ''}
                      {store.keyColumn === c.name ? ' · key' : ''}
                    </span>
                    {cols.length > 1 && (
                      <button type="button" className="ghost" aria-label={`Remove column ${c.name}`} onClick={() => removeColumn(c.name)}>×</button>
                    )}
                  </span>
                ))}
              </div>
              <div className="cf-grid-3">
                <input maxLength={48} placeholder="New column name" value={newColName} onChange={(e) => { setNewColName(e.target.value); setColError(null); }} />
                <select value={newColType} onChange={(e) => { setNewColType(e.target.value as CustomColumnType); setColError(null); }}>
                  {CUSTOM_COLUMN_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                {newColType === 'gauge' ? (
                  <div className="row tight">
                    <input type="number" min={1} placeholder="Max" value={newColMax} onChange={(e) => { setNewColMax(e.target.value); setColError(null); }} />
                    <button type="button" className="ghost small-btn" disabled={!newColName.trim()} onClick={addColumn}>Add col</button>
                  </div>
                ) : (
                  <button type="button" className="ghost small-btn" disabled={!newColName.trim()} onClick={addColumn}>Add column</button>
                )}
              </div>
              {colError && <p className="warn" role="alert">{colError}</p>}
            </div>

            {rows.length > 0 && (() => {
              const displayCols = cols.filter((c) => !(store.kind === 'character_table' && c.name === store.keyColumn && c.name.toLowerCase() === 'character'));
              return (
              <div className="cf-table-scroll">
                <table className="cf-table">
                  <thead>
                    <tr>
                      {store.kind === 'character_table' && <th>Character</th>}
                      {displayCols.map((c) => <th key={c.name}>{c.name}</th>)}
                      <th aria-label="Row actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const sheet = m.sheets.find((s) => s.id === r.sheetId);
                      return (
                        <tr key={r.id}>
                          {store.kind === 'character_table' && <td><strong>{sheet?.name ?? 'Unlinked'}</strong></td>}
                          {displayCols.map((col) => (
                            <td key={col.name}>
                              {col.type === 'boolean' ? (
                                <input type="checkbox" checked={r.cells[col.name] === true} onChange={(e) => setCell(r.id, col, e.target.checked)} />
                              ) : (
                                <input
                                  type={col.type === 'number' || col.type === 'gauge' ? 'number' : 'text'}
                                  value={String(r.cells[col.name] ?? '')}
                                  onChange={(e) => setCell(r.id, col, e.target.value)}
                                />
                              )}
                            </td>
                          ))}
                          <td>
                            <button type="button" className="ghost small-btn danger-text" aria-label="Delete row" onClick={() => deleteRow(r.id)}>×</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              );
            })()}

            <div className="row tight wrap">
              {store.kind === 'character_table' && (
                <select value={effectiveRowSheet} onChange={(e) => setNewRowSheet(e.target.value)} style={{ flex: '1 1 160px' }}>
                  {m.sheets.length === 0 && <option value="">Create a sheet first</option>}
                  {m.sheets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              )}
              <button type="button" className="ghost small-btn" disabled={store.kind === 'character_table' && !effectiveRowSheet} onClick={addRow}>+ Add row</button>
            </div>
          </>
        )}

        {storeError && <p className="warn" role="alert">{storeError}</p>}
        <div className="row tight">
          <button type="button" className="ghost small-btn danger-text" onClick={onDelete}>Delete data store</button>
        </div>
      </div>
    </details>
  );
}

export function CustomStoresTab({ m, apply }: { m: Mechanics; apply: Apply }) {
  const stores = m.customStores ?? [];
  const [name, setName] = useState('');
  const [kind, setKind] = useState<CustomStoreKind>('table');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const createStore = () => {
    const clean = name.trim().slice(0, 60);
    if (!clean) return;
    if (stores.length >= CUSTOM_LIMITS.stores) { setError(`At most ${CUSTOM_LIMITS.stores} custom data stores are allowed.`); return; }
    if (stores.some((s) => s.name.toLowerCase() === clean.toLowerCase())) { setError(`"${clean}" already exists.`); return; }
    const id = mint('cs', new Set(stores.map((s) => s.id)));
    const next: CustomStore = kind === 'text'
      ? { id, name: clean, kind, description: description.trim(), includeInContext: true, text: '', rev: 0 }
      : {
          id,
          name: clean,
          kind,
          description: description.trim(),
          includeInContext: true,
          columns: kind === 'character_table'
            ? [{ name: 'Character', type: 'text' }, { name: 'Score', type: 'gauge', min: 0, max: 100 }, { name: 'Notes', type: 'text' }]
            : [{ name: 'Name', type: 'text' }, { name: 'Value', type: 'number' }, { name: 'Notes', type: 'text' }],
          keyColumn: kind === 'character_table' ? 'Character' : 'Name',
          rows: [],
          rev: 0,
        };
    const problem = apply({ ...m, customStores: [...stores, next] });
    setError(problem);
    if (!problem) { setName(''); setDescription(''); }
  };

  return (
    <div className="cf-wrap">
      <p className="hint">
        Create standalone tables (factions, clocks, markets), character-attached tables (relationships, wounds, prepared spells), or simple text blocks (clues, ship log). Edit them directly or wire Custom Functions to update them automatically.
      </p>
      <div className="cf-card">
        <h4>New custom table or text block</h4>
        <div className="cf-grid-2">
          <Field label="Name"><input maxLength={60} value={name} placeholder="e.g. Factions, Relationships, Clues" onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Kind">
            <select value={kind} onChange={(e) => setKind(e.target.value as CustomStoreKind)}>
              {CUSTOM_STORE_KINDS.map((k) => <option key={k} value={k}>{STORE_KIND_LABELS[k]}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Description (optional)"><input maxLength={300} value={description} placeholder="Short note about what this tracks" onChange={(e) => setDescription(e.target.value)} /></Field>
        {error && <p className="warn" role="alert">{error}</p>}
        <button type="button" className="mech-primary" disabled={!name.trim()} onClick={createStore}>Create store</button>
      </div>

      {stores.length === 0 && (
        <p className="note">No custom tables or text blocks yet. Create one above, or install a 1-click preset in the Custom Functions tab.</p>
      )}
      {stores.map((store) => (
        <StoreEditor
          key={store.id}
          m={m}
          store={store}
          apply={apply}
          onDelete={() => apply({ ...m, customStores: stores.filter((s) => s.id !== store.id) })}
        />
      ))}
    </div>
  );
}

// ---------- Custom Functions Creator & Live Dry-Run Tester ----------

function FunctionEditor({ m, fn, apply, onDelete }: {
  m: Mechanics;
  fn: CustomFunctionDef;
  apply: Apply;
  onDelete: () => void;
}) {
  const stores = m.customStores ?? [];
  const fns = m.customFunctions ?? [];
  const [nameDraft, setNameDraft] = useState(fn.name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testInputs, setTestInputs] = useState<Record<string, string>>({});
  const [testOutput, setTestOutput] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setNameDraft(fn.name);
    setNameError(null);
  }, [fn.name]);

  const save = (patch: Partial<CustomFunctionDef>) => {
    apply({ ...m, customFunctions: fns.map((f) => (f.id === fn.id ? { ...f, ...patch } : f)) });
  };

  const commitName = (val: string) => {
    setNameDraft(val);
    const err = validCustomFunctionName(val, fns, fn.id);
    setNameError(err);
    if (!err) save({ name: val.trim() });
  };

  const paramIssue = (p: CustomFunctionParam, idx: number): string | null => {
    if (!CUSTOM_PARAM_NAME_RE.test(p.name)) return 'Parameter name must start with a letter and use only letters, digits, or _.';
    if (UNSAFE_KEYS.has(p.name)) return `"${p.name}" is reserved. Choose another parameter name.`;
    if (fn.parameters.some((other, j) => j !== idx && other.name === p.name)) return `Duplicate parameter name "${p.name}".`;
    return null;
  };

  const addParam = () => {
    if (fn.parameters.length >= CUSTOM_LIMITS.params) return;
    let idx = fn.parameters.length + 1;
    while (fn.parameters.some((p) => p.name === `arg${idx}`)) idx++;
    const next: CustomFunctionParam = { name: `arg${idx}`, type: 'string', description: '', required: true };
    save({ parameters: [...fn.parameters, next] });
  };

  const patchParam = (i: number, patch: Partial<CustomFunctionParam>) => {
    save({
      parameters: fn.parameters.map((p, idx) => {
        if (idx !== i) return p;
        const merged = { ...p, ...patch };
        // Clear string enum values if the parameter switches away from string type.
        if (merged.type !== 'string') delete merged.enum;
        return merged;
      }),
    });
  };

  const addAction = () => {
    if (fn.actions.length >= CUSTOM_LIMITS.actions) return;
    const firstStore = stores[0];
    const kind: CustomActionKind = firstStore
      ? (firstStore.kind === 'text' ? 'text_append' : firstStore.kind === 'character_table' ? 'char_table_add' : 'table_upsert')
      : 'sheet_stat_add';
    const next: CustomAction = {
      kind,
      ...(firstStore ? { storeId: firstStore.id } : {}),
    };
    save({ actions: [...fn.actions, next] });
  };

  const patchAction = (i: number, patch: Partial<CustomAction>) => {
    save({ actions: fn.actions.map((a, idx) => (idx === i ? { ...a, ...patch } : a)) });
  };

  const runTest = (commit: boolean) => {
    if (fn.actions.length === 0) {
      setTestOutput({ ok: false, text: 'Add at least one action before testing this function.' });
      return;
    }
    const badParam = fn.parameters.map((p, idx) => paramIssue(p, idx)).find(Boolean);
    if (badParam) { setTestOutput({ ok: false, text: badParam }); return; }
    const badAction = fn.actions.map((a) => actionIssue(a, stores)).find(Boolean);
    if (badAction) { setTestOutput({ ok: false, text: badAction }); return; }
    const args: Record<string, unknown> = {};
    for (const p of fn.parameters) {
      const raw = testInputs[p.name];
      if (raw === undefined || raw === '') {
        if (p.required) { setTestOutput({ ok: false, text: `Fill required parameter "${p.name}".` }); return; }
        continue;
      }
      if (p.type === 'boolean') args[p.name] = /^(true|1|yes)$/i.test(raw.trim());
      else if (p.type === 'integer' || p.type === 'number') args[p.name] = Number(raw);
      else args[p.name] = raw;
    }
    try {
      validateCustomArgs(fn, args);
      const copy = structuredClone(m);
      const out = executeCustomFunction(copy, fn, args);
      if (commit) apply(copy);
      setTestOutput({ ok: true, text: `${commit ? '[Applied to story] ' : '[Dry run — not saved] '}${out.detail}` });
    } catch (e) {
      setTestOutput({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <details className="cf-card">
      <summary className="cf-card-head">
        <strong><code>{fn.name}</code></strong>
        <span className="hint">{fn.parameters.length} params · {fn.actions.length} {fn.actions.length === 1 ? 'action' : 'actions'}</span>
        <span className={`tag${fn.enabled ? ' ai' : ' muted'}`}>{fn.enabled ? 'enabled' : 'disabled'}</span>
      </summary>
      <div className="stack">
        <div className="cf-grid-2">
          <Field label="Function name (tool ID)">
            <input className="mono" maxLength={64} value={nameDraft} onChange={(e) => commitName(e.target.value)} />
          </Field>
          <label className="check" style={{ alignSelf: 'end', minHeight: 44 }}>
            <input type="checkbox" checked={fn.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
            Offer this function to the narrator
          </label>
        </div>
        {nameError && <p className="warn" role="alert">{nameError}</p>}

        <Field label="Instructions for the narrator (tool description)">
          <textarea rows={2} maxLength={600} value={fn.description} onChange={(e) => save({ description: e.target.value })} />
        </Field>

        <div className="stack tight">
          <div className="mech-section-head">
            <h4>Parameters ({fn.parameters.length})</h4>
            <button type="button" className="ghost small-btn" onClick={addParam}>+ Add parameter</button>
          </div>
          {fn.parameters.map((p, i) => {
            const pErr = paramIssue(p, i);
            return (
              <div key={i} className="cf-row-box">
                <div className="cf-grid-3">
                  <Field label="Name">
                    <input className="mono" maxLength={40} value={p.name} aria-invalid={!!pErr} onChange={(e) => patchParam(i, { name: e.target.value.replace(/[^a-zA-Z0-9_]/g, '') })} />
                  </Field>
                  <Field label="Type">
                    <select value={p.type} onChange={(e) => patchParam(i, { type: e.target.value as CustomParamType })}>
                      {CUSTOM_PARAM_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </Field>
                  <label className="check" style={{ alignSelf: 'end', minHeight: 38 }}>
                    <input type="checkbox" checked={p.required} onChange={(e) => patchParam(i, { required: e.target.checked })} />
                    Required
                  </label>
                </div>
                {pErr && <p className="warn" role="alert">{pErr}</p>}
                <Field label="Description">
                  <input maxLength={240} value={p.description} placeholder="Explain what the narrator should pass" onChange={(e) => patchParam(i, { description: e.target.value })} />
                </Field>
                {p.type === 'string' && (
                  <Field label="Allowed values (optional, comma-separated)">
                    <input value={(p.enum ?? []).join(', ')} placeholder="e.g. Friendly, Neutral, Hostile" onChange={(e) => {
                      const list = e.target.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, CUSTOM_LIMITS.enumValues);
                      patchParam(i, { enum: list.length ? list : undefined });
                    }} />
                  </Field>
                )}
                <button type="button" className="ghost small-btn danger-text" style={{ alignSelf: 'flex-start' }} onClick={() => save({ parameters: fn.parameters.filter((_, idx) => idx !== i) })}>Remove parameter</button>
              </div>
            );
          })}
        </div>

        <div className="stack tight">
          <div className="mech-section-head">
            <h4>Deterministic actions ({fn.actions.length})</h4>
            <button type="button" className="ghost small-btn" onClick={addAction}>+ Add action</button>
          </div>
          {fn.actions.length === 0 && (
            <p className="warn" role="status">Add at least one action — functions with no actions are not offered to the narrator.</p>
          )}
          {fn.parameters.length > 0 && (
            <div className="cf-chip-row">
              <span className="hint">Use parameter placeholders:</span>
              {fn.parameters.map((p, idx) => (
                <span key={`${p.name}-${idx}`} className="cf-var-chip">{`{{${p.name}}}`}</span>
              ))}
            </div>
          )}
          {fn.actions.map((a, i) => {
            const neededKind = actionNeededStoreKind(a.kind);
            const needsStore = neededKind !== undefined;
            const matchingStores = neededKind ? stores.filter((s) => s.kind === neededKind) : stores;
            const pickedStore = stores.find((s) => s.id === a.storeId);
            const needsSheet = a.kind.startsWith('char_table_') || a.kind.startsWith('sheet_') || a.kind === 'roll_dice';
            const hasPriorRoll = a.kind !== 'roll_dice' && fn.actions.slice(0, i).some((prev) => prev.kind === 'roll_dice');
            const aErr = actionIssue(a, stores);
            return (
              <div key={i} className="cf-row-box">
                <Field label={`Action ${i + 1}`}>
                  <select value={a.kind} onChange={(e) => {
                    const nextKind = e.target.value as CustomActionKind;
                    const nextStoreKind = actionNeededStoreKind(nextKind);
                    const curStoreOk = nextStoreKind !== undefined && stores.some((s) => s.id === a.storeId && s.kind === nextStoreKind);
                    const keepsCells = nextKind === 'table_upsert' || nextKind === 'char_table_upsert' || nextKind === 'table_add' || nextKind === 'char_table_add';
                    patchAction(i, {
                      kind: nextKind,
                      storeId: curStoreOk ? a.storeId : undefined,
                      ...(keepsCells ? {} : { cells: undefined }),
                    });
                  }}>
                    {CUSTOM_ACTION_KINDS.map((k) => <option key={k} value={k}>{ACTION_KIND_LABELS[k]}</option>)}
                  </select>
                </Field>
                {hasPriorRoll && (
                  <Field label="Run condition (based on previous roll)">
                    <select value={a.when ?? 'always'} onChange={(e) => {
                      const v = e.target.value as CustomActionWhen;
                      patchAction(i, { when: v === 'always' ? undefined : v });
                    }}>
                      <option value="always">Always run</option>
                      <option value="roll_pass">Only if previous roll succeeds</option>
                      <option value="roll_fail">Only if previous roll fails</option>
                    </select>
                  </Field>
                )}
                {needsStore && (
                  <Field label="Target store">
                    <select value={a.storeId ?? ''} onChange={(e) => patchAction(i, { storeId: e.target.value || undefined })}>
                      <option value="">Choose a {neededKind ? STORE_KIND_LABELS[neededKind].toLowerCase() : 'store'}…</option>
                      {matchingStores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </Field>
                )}
                {needsSheet && (
                  <Field label={a.kind === 'roll_dice' ? 'Rolling sheet (optional)' : 'Target sheet (name, id, or {{param}})'}>
                    <input value={a.sheet ?? ''} placeholder="e.g. {{character}} or protagonist name" onChange={(e) => patchAction(i, { sheet: e.target.value })} />
                  </Field>
                )}
                {(a.kind.startsWith('table_') || a.kind.startsWith('char_table_')) && (
                  <Field label={a.kind.startsWith('char_table_') ? 'Row key (optional; defaults to character name)' : 'Row key (or {{param}})'}>
                    <input value={a.rowKey ?? ''} placeholder="e.g. {{faction}}" onChange={(e) => patchAction(i, { rowKey: e.target.value })} />
                  </Field>
                )}
                {(a.kind === 'table_add' || a.kind === 'char_table_add' || a.kind.startsWith('sheet_')) && (
                  <div className="cf-grid-2">
                    <Field label={a.kind.includes('table_add') ? 'Numeric/gauge column' : a.kind.includes('item') ? 'Item name' : a.kind.includes('condition') ? 'Condition name' : 'Stat name'}>
                      <input value={a.field ?? ''} placeholder={a.kind.includes('table_add') ? 'e.g. Affinity' : 'e.g. HP or {{item}}'} onChange={(e) => patchAction(i, { field: e.target.value })} />
                    </Field>
                    {!a.kind.includes('condition') && (
                      <Field label={a.kind.includes('_add') ? 'Delta / quantity' : a.kind.includes('_remove') ? 'Quantity' : 'New value'}>
                        <input value={a.value ?? ''} placeholder="e.g. {{delta}} or 1" onChange={(e) => patchAction(i, { value: e.target.value })} />
                      </Field>
                    )}
                  </div>
                )}
                {(a.kind === 'text_set' || a.kind === 'text_append') && (
                  <Field label="Text template">
                    <input value={a.value ?? ''} placeholder="e.g. - {{clue}}" onChange={(e) => patchAction(i, { value: e.target.value })} />
                  </Field>
                )}
                {a.kind === 'roll_dice' && (
                  <div className="cf-grid-3">
                    <Field label="Check label"><input value={a.note ?? ''} placeholder="e.g. {{check}}" onChange={(e) => patchAction(i, { note: e.target.value })} /></Field>
                    <Field label="Dice notation"><input value={a.value ?? ''} placeholder="1d20 or {{dice}}" onChange={(e) => patchAction(i, { value: e.target.value })} /></Field>
                    <Field label="Target (optional)"><input value={a.target ?? ''} placeholder="e.g. 12 or {{dc}}" onChange={(e) => patchAction(i, { target: e.target.value })} /></Field>
                  </div>
                )}
                {(a.kind === 'table_upsert' || a.kind === 'char_table_upsert' || a.kind === 'table_add' || a.kind === 'char_table_add') && pickedStore?.columns && (
                  <div className="stack tight">
                    <span className="hint">{a.kind.endsWith('_add') ? 'Optional extra columns to update at the same time:' : 'Column values (use {{param}} or fixed text):'}</span>
                    <div className="cf-grid-2">
                      {pickedStore.columns.map((col) => (
                        <Field key={col.name} label={col.name}>
                          <input
                            value={a.cells?.[col.name] ?? ''}
                            placeholder={`Leave blank to skip, or {{${col.name.toLowerCase()}}}`}
                            onChange={(e) => {
                              const nextCells = { ...(a.cells ?? {}) };
                              if (e.target.value) nextCells[col.name] = e.target.value;
                              else delete nextCells[col.name];
                              patchAction(i, { cells: Object.keys(nextCells).length ? nextCells : undefined });
                            }}
                          />
                        </Field>
                      ))}
                    </div>
                  </div>
                )}
                {(a.kind === 'sheet_condition_add' || a.kind === 'sheet_item_add' || a.kind === 'sheet_stat_set') && (
                  <Field label={a.kind === 'sheet_stat_set' ? 'Max gauge (optional)' : 'Note (optional)'}>
                    <input value={a.note ?? ''} placeholder={a.kind === 'sheet_stat_set' ? 'e.g. 20' : 'e.g. {{note}}'} onChange={(e) => patchAction(i, { note: e.target.value })} />
                  </Field>
                )}
                {aErr && <p className="warn" role="alert">{aErr}</p>}
                <button type="button" className="ghost small-btn danger-text" style={{ alignSelf: 'flex-start' }} onClick={() => save({ actions: fn.actions.filter((_, idx) => idx !== i) })}>Remove action</button>
              </div>
            );
          })}
        </div>

        <div className="row tight wrap">
          <button type="button" className="ghost small-btn" onClick={() => { setTesting((v) => !v); setTestOutput(null); }}>
            {testing ? 'Hide tester' : 'Test function (0 tokens)'}
          </button>
          <button type="button" className="ghost small-btn danger-text" onClick={onDelete}>Delete function</button>
        </div>

        {testing && (
          <div className="cf-test-box">
            <strong>Live sandbox test</strong>
            {fn.parameters.length === 0 ? (
              <p className="hint">This function takes no parameters.</p>
            ) : (
              <div className="cf-grid-2">
                {fn.parameters.map((p) => (
                  <Field key={p.name} label={`${p.name} (${p.type}${p.required ? ', required' : ''})`}>
                    <input value={testInputs[p.name] ?? ''} placeholder={p.description || p.type} onChange={(e) => setTestInputs((cur) => ({ ...cur, [p.name]: e.target.value }))} />
                  </Field>
                ))}
              </div>
            )}
            <div className="row tight wrap">
              <button type="button" className="ghost small-btn" onClick={() => runTest(false)}>Dry run</button>
              <button type="button" className="small-btn" onClick={() => runTest(true)}>Run &amp; apply</button>
            </div>
            {testOutput && <p className={`cf-test-result ${testOutput.ok ? 'ok' : 'err'}`} role="status">{testOutput.text}</p>}
          </div>
        )}
      </div>
    </details>
  );
}

export function CustomFunctionsTab({ m, apply }: { m: Mechanics; apply: Apply }) {
  const fns = m.customFunctions ?? [];
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [error, setError] = useState<string | null>(null);

  const createFn = () => {
    const err = validCustomFunctionName(name, fns);
    if (err) { setError(err); return; }
    if (fns.length >= CUSTOM_LIMITS.functions) { setError(`At most ${CUSTOM_LIMITS.functions} custom functions are allowed.`); return; }
    const id = mint('cf', new Set(fns.map((f) => f.id)));
    const next: CustomFunctionDef = {
      id,
      name: name.trim(),
      description: desc.trim() || `Custom action ${name.trim()}`,
      enabled: true,
      parameters: [],
      actions: [],
    };
    const problem = apply({ ...m, customFunctions: [...fns, next] });
    setError(problem);
    if (!problem) { setName(''); setDesc(''); }
  };

  return (
    <div className="cf-wrap">
      {!m.settings.functions && (
        <div className="warn" role="status">
          <p style={{ margin: '0 0 8px' }}>
            DM functions are currently off for this story (zero extra token cost). Custom functions are sent to the narrator only when you enable <strong>Sheets + DM functions</strong>.
          </p>
          <button type="button" className="ghost small-btn" onClick={() => apply({ ...m, settings: { ...m.settings, enabled: true, functions: true } })}>
            Enable DM functions for this story
          </button>
        </div>
      )}

      <div className="stack tight">
        <h4>1-click starter presets</h4>
        <div className="cf-presets">
          {CUSTOM_PRESETS.map((preset) => (
            <button key={preset.id} type="button" className="cf-preset" onClick={() => apply(preset.apply(m))}>
              <strong>+ {preset.label}</strong>
              <span>{preset.summary}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="cf-card">
        <h4>Create custom function</h4>
        <div className="cf-grid-2">
          <Field label="Function name" hint="Must start with a letter; letters, numbers, _ or - (max 64 chars).">
            <input className="mono" maxLength={64} value={name} placeholder="e.g. cast_ritual, log_secret" onChange={(e) => { setName(e.target.value); setError(null); }} />
          </Field>
          <Field label="Description for the narrator"><input maxLength={600} value={desc} placeholder="When should the narrator call this?" onChange={(e) => setDesc(e.target.value)} /></Field>
        </div>
        {error && <p className="warn" role="alert">{error}</p>}
        <button type="button" className="mech-primary" disabled={!name.trim()} onClick={createFn}>Create function</button>
      </div>

      {fns.length === 0 && (
        <p className="note">No custom functions yet. Pick a starter preset above or create your own from scratch.</p>
      )}
      {fns.map((fn) => (
        <FunctionEditor
          key={fn.id}
          m={m}
          fn={fn}
          apply={apply}
          onDelete={() => apply({ ...m, customFunctions: fns.filter((f) => f.id !== fn.id) })}
        />
      ))}
    </div>
  );
}
