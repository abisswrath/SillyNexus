import type {
  CustomAction,
  CustomActionKind,
  CustomCellValue,
  CustomColumn,
  CustomColumnType,
  CustomFunctionDef,
  CustomFunctionParam,
  CustomParamType,
  CustomStore,
  CustomStoreKind,
  CustomTableRow,
  DiceResult,
  Mechanics,
  MechSheet,
  SheetChangeSet,
  SheetFieldChange,
  ToolSchema,
} from '../types.ts';
import { CUSTOM_ACTION_KINDS, CUSTOM_COLUMN_TYPES, CUSTOM_PARAM_TYPES, CUSTOM_STORE_KINDS, MECH_TOOLS } from '../types.ts';
import { clamp, editTime, fail, fold, hasName, isObj, LIMITS, mint, NUMBER_LIMIT, type EditEnvironment, type Obj } from './common.ts';
import { diceLine, draw } from './dice.ts';
import { resolveSheet, sheetLabel } from './sheets.ts';

export const CUSTOM_LIMITS = {
  stores: 24,
  columns: 12,
  rows: 100,
  textChars: 4000,
  functions: 16,
  params: 12,
  actions: 12,
  enumValues: 20,
} as const;

export const CUSTOM_TOOL_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const CUSTOM_PARAM_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;

const RESERVED_TOOLS = new Set<string>(MECH_TOOLS);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max).trim() : '');
const whole = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(Math.trunc(v), min, max) : fallback;

export function validCustomFunctionName(name: string, existing: readonly CustomFunctionDef[] = [], ignoreId?: string): string | null {
  const n = name.trim();
  if (!CUSTOM_TOOL_NAME_RE.test(n)) return 'Function name must start with a letter and use only letters, digits, _ or - (max 64 chars).';
  if (RESERVED_TOOLS.has(n)) return `"${n}" is a built-in function name. Choose another name.`;
  if (existing.some((f) => f.id !== ignoreId && f.name.toLowerCase() === n.toLowerCase())) return `A custom function named "${n}" already exists.`;
  return null;
}

// ---------- Persistence & sanitization ----------

function parseColumn(raw: unknown): CustomColumn | null {
  if (!isObj(raw)) return null;
  const name = str(raw.name, 48);
  const type = CUSTOM_COLUMN_TYPES.find((t) => t === raw.type) ?? 'text';
  if (!name || UNSAFE_KEYS.has(name)) return null;
  const col: CustomColumn = { name, type };
  if (type === 'number' || type === 'gauge') {
    if (typeof raw.min === 'number' && Number.isFinite(raw.min)) col.min = clamp(Math.trunc(raw.min), -NUMBER_LIMIT, NUMBER_LIMIT);
    if (typeof raw.max === 'number' && Number.isFinite(raw.max)) col.max = clamp(Math.trunc(raw.max), -NUMBER_LIMIT, NUMBER_LIMIT);
    if (col.min !== undefined && col.max !== undefined && col.min > col.max) {
      const tmp = col.min; col.min = col.max; col.max = tmp;
    }
  }
  return col;
}

function coerceCell(value: unknown, col: CustomColumn): CustomCellValue {
  if (col.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return /^(true|yes|1|on)$/i.test(value.trim());
    if (typeof value === 'number') return value !== 0;
    return false;
  }
  if (col.type === 'number' || col.type === 'gauge') {
    let n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : 0;
    if (!Number.isFinite(n)) n = 0;
    n = Math.round(n * 100) / 100;
    const min = col.min ?? (col.type === 'gauge' ? 0 : -NUMBER_LIMIT);
    const max = col.max ?? NUMBER_LIMIT;
    return clamp(n, min, max);
  }
  return typeof value === 'string' ? value.slice(0, 300) : value === undefined || value === null ? '' : String(value).slice(0, 300);
}

function initialCell(col: CustomColumn): CustomCellValue {
  if (col.type === 'boolean') return false;
  if (col.type === 'number' || col.type === 'gauge') {
    const min = col.min ?? (col.type === 'gauge' ? 0 : -NUMBER_LIMIT);
    const max = col.max ?? NUMBER_LIMIT;
    return clamp(0, min, max);
  }
  return '';
}

function parseRows(raw: unknown, cols: readonly CustomColumn[], kind: CustomStoreKind, sheetIds: ReadonlySet<string>): CustomTableRow[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomTableRow[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, CUSTOM_LIMITS.rows)) {
    if (!isObj(item)) continue;
    const id = typeof item.id === 'string' && /^r_[\w-]{1,62}$/.test(item.id) && !seen.has(item.id) ? item.id : mint('r', seen);
    seen.add(id);
    const sheetId = kind === 'character_table' && typeof item.sheetId === 'string' && sheetIds.has(item.sheetId) ? item.sheetId : undefined;
    if (kind === 'character_table' && !sheetId) continue;
    const rawCells = isObj(item.cells) ? item.cells : {};
    const cells: Record<string, CustomCellValue> = {};
    for (const col of cols) {
      if (Object.hasOwn(rawCells, col.name)) cells[col.name] = coerceCell(rawCells[col.name], col);
      else cells[col.name] = initialCell(col);
    }
    out.push({ id, ...(sheetId ? { sheetId } : {}), cells });
  }
  return out;
}

export function parseCustomStores(raw: unknown, sheetIds: ReadonlySet<string>): CustomStore[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomStore[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of raw.slice(0, CUSTOM_LIMITS.stores)) {
    if (!isObj(item)) continue;
    const name = str(item.name, 60);
    const kind = CUSTOM_STORE_KINDS.find((k) => k === item.kind);
    if (!name || !kind || names.has(fold(name))) continue;
    const id = typeof item.id === 'string' && /^cs_[\w-]{1,61}$/.test(item.id) && !ids.has(item.id) ? item.id : mint('cs', ids);
    ids.add(id);
    names.add(fold(name));
    const description = str(item.description, 300);
    const includeInContext = item.includeInContext !== false;
    const rev = whole(item.rev, 0, 0, NUMBER_LIMIT);
    if (kind === 'text') {
      out.push({ id, name, kind, description, includeInContext, text: typeof item.text === 'string' ? item.text.slice(0, CUSTOM_LIMITS.textChars) : '', rev });
      continue;
    }
    const cols: CustomColumn[] = [];
    const seenCols = new Set<string>();
    for (const c of Array.isArray(item.columns) ? item.columns.slice(0, CUSTOM_LIMITS.columns) : []) {
      const parsed = parseColumn(c);
      if (parsed && !seenCols.has(fold(parsed.name))) { seenCols.add(fold(parsed.name)); cols.push(parsed); }
    }
    if (!cols.length) cols.push({ name: 'Name', type: 'text' }, { name: 'Value', type: 'text' });
    const keyColumn = typeof item.keyColumn === 'string' && cols.some((c) => c.name === item.keyColumn) ? item.keyColumn : cols[0]!.name;
    out.push({ id, name, kind, description, includeInContext, columns: cols, keyColumn, rows: parseRows(item.rows, cols, kind, sheetIds), rev });
  }
  return out;
}

function parseParam(raw: unknown): CustomFunctionParam | null {
  if (!isObj(raw)) return null;
  const name = str(raw.name, 40);
  if (!CUSTOM_PARAM_NAME_RE.test(name) || UNSAFE_KEYS.has(name)) return null;
  const type = CUSTOM_PARAM_TYPES.find((t) => t === raw.type) ?? 'string';
  const description = str(raw.description, 240);
  const required = raw.required === true;
  const enumVals = type === 'string' && Array.isArray(raw.enum)
    ? [...new Set(raw.enum.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 80)))].slice(0, CUSTOM_LIMITS.enumValues)
    : undefined;
  return { name, type, description, required, ...(enumVals?.length ? { enum: enumVals } : {}) };
}

function parseAction(raw: unknown): CustomAction | null {
  if (!isObj(raw)) return null;
  const kind = CUSTOM_ACTION_KINDS.find((k) => k === raw.kind);
  if (!kind) return null;
  const action: CustomAction = { kind };
  if (typeof raw.storeId === 'string' && raw.storeId.trim()) action.storeId = raw.storeId.trim().slice(0, 64);
  if (raw.when === 'roll_pass' || raw.when === 'roll_fail') action.when = raw.when;
  if (typeof raw.sheet === 'string' && raw.sheet.trim()) action.sheet = raw.sheet.trim().slice(0, 120);
  if (typeof raw.rowKey === 'string' && raw.rowKey.trim()) action.rowKey = raw.rowKey.trim().slice(0, 160);
  if (typeof raw.field === 'string' && raw.field.trim()) action.field = raw.field.trim().slice(0, 120);
  if (typeof raw.value === 'string') action.value = raw.value.slice(0, 1000);
  if (typeof raw.note === 'string') action.note = raw.note.slice(0, 400);
  if (typeof raw.target === 'string' && raw.target.trim()) action.target = raw.target.trim().slice(0, 80);
  if (isObj(raw.cells)) {
    const cells: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.cells).slice(0, CUSTOM_LIMITS.columns)) {
      const key = k.slice(0, 48);
      if (key.trim() && !UNSAFE_KEYS.has(key.trim()) && typeof v === 'string') cells[key] = v.slice(0, 400);
    }
    if (Object.keys(cells).length) action.cells = cells;
  }
  return action;
}

export function parseCustomFunctions(raw: unknown): CustomFunctionDef[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomFunctionDef[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of raw.slice(0, CUSTOM_LIMITS.functions)) {
    if (!isObj(item)) continue;
    const name = str(item.name, 64);
    if (!CUSTOM_TOOL_NAME_RE.test(name) || RESERVED_TOOLS.has(name) || names.has(name.toLowerCase())) continue;
    const id = typeof item.id === 'string' && /^cf_[\w-]{1,61}$/.test(item.id) && !ids.has(item.id) ? item.id : mint('cf', ids);
    ids.add(id);
    names.add(name.toLowerCase());
    const params: CustomFunctionParam[] = [];
    const seenParams = new Set<string>();
    const rawParams = Array.isArray(item.parameters)
      ? item.parameters
      : isObj(item.parameters) && isObj(item.parameters.properties)
        ? (() => {
            const reqSet = new Set(Array.isArray(item.parameters.required) ? item.parameters.required.filter((r): r is string => typeof r === 'string') : []);
            return Object.entries(item.parameters.properties).map(([pName, spec]) => (
              isObj(spec) ? { ...spec, name: pName, required: spec.required === true || reqSet.has(pName) } : { name: pName, type: 'string', required: reqSet.has(pName) }
            ));
          })()
        : [];
    for (const p of rawParams.slice(0, CUSTOM_LIMITS.params)) {
      const parsed = parseParam(p);
      if (parsed && !seenParams.has(parsed.name)) { seenParams.add(parsed.name); params.push(parsed); }
    }
    const actions: CustomAction[] = [];
    for (const a of Array.isArray(item.actions) ? item.actions.slice(0, CUSTOM_LIMITS.actions) : []) {
      const parsed = parseAction(a);
      if (parsed) actions.push(parsed);
    }
    const replyTemplate = typeof item.replyTemplate === 'string' && item.replyTemplate.trim() ? item.replyTemplate.slice(0, 600) : undefined;
    out.push({
      id,
      name,
      description: str(item.description, 600) || `Custom function ${name}`,
      enabled: item.enabled !== false,
      parameters: params,
      actions,
      ...(replyTemplate ? { replyTemplate } : {}),
    });
  }
  return out;
}

export function remapCustomStores(stores: readonly CustomStore[] | undefined, sheetMap: ReadonlyMap<string, string>): CustomStore[] | undefined {
  if (!stores?.length) return undefined;
  return stores.map((store) => store.kind !== 'character_table' || !store.rows
    ? store
    : { ...store, rows: store.rows.map((r) => ({ ...r, sheetId: r.sheetId ? sheetMap.get(r.sheetId) ?? r.sheetId : undefined })) });
}

// ---------- JSON Schema generation & argument validation ----------

const MAX_TOOL_SCHEMA_BYTES = 16 * 1024;
const utf8Size = (s: string) => new TextEncoder().encode(s).byteLength;

export function customToolSchemas(functions: readonly CustomFunctionDef[] | undefined, opts?: { allowDice?: boolean }): ToolSchema[] {
  if (!functions?.length) return [];
  const allowDice = opts?.allowDice !== false;
  const out: ToolSchema[] = [];
  for (const f of functions) {
    if (!f.enabled || !f.actions.length) continue;
    if (!allowDice && f.actions.some((a) => a.kind === 'roll_dice')) continue;
    const properties: Record<string, Record<string, unknown>> = {};
    const required: string[] = [];
    const seen = new Set<string>();
    for (const p of f.parameters) {
      if (!p.name || seen.has(p.name)) continue;
      seen.add(p.name);
      properties[p.name] = {
        type: p.type,
        ...(p.description ? { description: p.description } : {}),
        ...(p.type === 'string' && p.enum?.length ? { enum: p.enum } : {}),
      };
      if (p.required) required.push(p.name);
    }
    const schema: ToolSchema = {
      type: 'function',
      function: {
        name: f.name,
        description: f.description,
        parameters: {
          type: 'object',
          additionalProperties: false,
          ...(required.length ? { required } : {}),
          properties,
        },
      },
    };
    if (utf8Size(JSON.stringify(schema)) <= MAX_TOOL_SCHEMA_BYTES) out.push(schema);
  }
  return out;
}

export function validateCustomArgs(fn: CustomFunctionDef, args: Obj): void {
  const byName = new Map(fn.parameters.map((p) => [p.name, p]));
  const allowed = fn.parameters.map((p) => p.name).join(', ') || '(none)';
  for (const p of fn.parameters) {
    if (p.required && !Object.hasOwn(args, p.name)) fail('invalid_arguments', `Missing ${fn.name}.${p.name}; allowed: ${allowed}`);
  }
  for (const [k, v] of Object.entries(args)) {
    const p = byName.get(k);
    if (!p) fail('invalid_arguments', `Unexpected ${fn.name}.${k}; allowed: ${allowed}`);
    if (p.type === 'string') {
      if (typeof v !== 'string' || v.length > 2000) fail('invalid_arguments', `${fn.name}.${k} must be a string (max 2000 chars)`);
      if (p.enum?.length && !p.enum.includes(v)) fail('invalid_arguments', `${fn.name}.${k} must be one of ${p.enum.join(', ')}`);
    } else if (p.type === 'boolean') {
      if (typeof v !== 'boolean') fail('invalid_arguments', `${fn.name}.${k} must be a boolean`);
    } else if (p.type === 'integer') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < -NUMBER_LIMIT || v > NUMBER_LIMIT) {
        fail('invalid_arguments', `${fn.name}.${k} must be an integer`);
      }
    } else if (p.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < -NUMBER_LIMIT || v > NUMBER_LIMIT) {
        fail('invalid_arguments', `${fn.name}.${k} must be a finite number`);
      }
    }
  }
}

// ---------- Deterministic execution ----------

const EXACT_PLACEHOLDER = /^\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}$/;

function resolveString(tpl: string | undefined, args: Obj): string | undefined {
  if (tpl === undefined) return undefined;
  const exact = EXACT_PLACEHOLDER.exec(tpl.trim());
  if (exact) {
    const k = exact[1]!;
    if (!Object.hasOwn(args, k) || args[k] === undefined || args[k] === null) return undefined;
    return String(args[k]);
  }
  return tpl.replace(/\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}/g, (_m, k: string) =>
    Object.hasOwn(args, k) && args[k] !== undefined && args[k] !== null ? String(args[k]) : '');
}

function resolveNumber(tpl: string | undefined, args: Obj, label: string): number {
  if (tpl === undefined || !tpl.trim()) fail('invalid_arguments', `${label} is missing`);
  const exact = EXACT_PLACEHOLDER.exec(tpl.trim());
  if (exact) {
    const k = exact[1]!;
    const v = Object.hasOwn(args, k) ? args[k] : undefined;
    if (typeof v === 'number' && Number.isFinite(v)) return clamp(v, -NUMBER_LIMIT, NUMBER_LIMIT);
    if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v.trim()))) return clamp(Number(v.trim()), -NUMBER_LIMIT, NUMBER_LIMIT);
    fail('invalid_arguments', `${label} must be a number`);
  }
  const s = resolveString(tpl, args) ?? '';
  const n = Number(s.trim());
  if (!s.trim() || !Number.isFinite(n)) fail('invalid_arguments', `${label} must be a number`);
  return clamp(n, -NUMBER_LIMIT, NUMBER_LIMIT);
}

function findStore(m: Mechanics, storeId: string | undefined, expectedKind?: CustomStoreKind): CustomStore {
  const store = (m.customStores ?? []).find((s) => s.id === storeId);
  if (!store) fail('unknown_store', `Custom data store "${storeId ?? ''}" does not exist`);
  if (expectedKind && store.kind !== expectedKind) {
    fail('invalid_store_kind', `Store "${store.name}" is a ${store.kind}, not a ${expectedKind}`);
  }
  return store;
}

function findColumn(store: CustomStore, colName: string | undefined): CustomColumn {
  const cols = store.columns ?? [];
  const col = colName ? cols.find((c) => fold(c.name) === fold(colName)) : undefined;
  if (!col) fail('unknown_column', `Column "${colName ?? ''}" does not exist in "${store.name}"`);
  return col;
}

function formatCell(v: CustomCellValue | undefined, col?: CustomColumn): string {
  if (v === undefined) return 'none';
  if (col?.type === 'gauge' && col.max !== undefined) return `${v}/${col.max}`;
  return String(v);
}

export interface CustomExecOutcome {
  lines: string[];
  detail: string;
  changes: SheetChangeSet[];
  rolls?: DiceResult[];
}

/**
 * Executes all actions of a CustomFunctionDef atomically against a mutable clone `m`.
 * Throws MechanicsError on any invalid reference or constraint violation so caller rolls back cleanly.
 */
export function executeCustomFunction(
  m: Mechanics,
  fn: CustomFunctionDef,
  args: Obj,
  env: EditEnvironment = {},
): CustomExecOutcome {
  const lines: string[] = [];
  const rolls: DiceResult[] = [];
  const changeMap = new Map<string, SheetChangeSet>();
  const now = editTime(m, env);

  const recordChange = (targetId: string, targetName: string, change: SheetFieldChange) => {
    let entry = changeMap.get(targetId);
    if (!entry) {
      entry = { sheetId: targetId, name: targetName, changes: [] };
      changeMap.set(targetId, entry);
    }
    entry.changes.push(change);
  };

  let lastRoll: DiceResult | undefined;
  for (const action of fn.actions) {
    if (action.when && action.when !== 'always') {
      if (!lastRoll || lastRoll.success === null) continue;
      if (action.when === 'roll_pass' && !lastRoll.success) continue;
      if (action.when === 'roll_fail' && lastRoll.success) continue;
    }
    switch (action.kind) {
      case 'table_upsert':
      case 'char_table_upsert': {
        const isChar = action.kind === 'char_table_upsert';
        const store = findStore(m, action.storeId, isChar ? 'character_table' : 'table');
        const cols = store.columns ?? [];
        const keyCol = store.keyColumn ?? cols[0]?.name ?? 'Name';
        const targetSheet: MechSheet | null = isChar ? resolveSheet(m, resolveString(action.sheet, args) ?? '') : null;
        const rows = (store.rows ??= []);
        const rawExplicitKey = resolveString(action.rowKey, args) ?? (action.cells?.[keyCol] ? resolveString(action.cells[keyCol], args) : undefined);
        const rawKey = rawExplicitKey ?? targetSheet?.name;
        if (!rawKey || !rawKey.trim()) fail('invalid_arguments', `Missing row key for "${store.name}"`);
        const keyVal = rawKey.trim();
        // When a character_table action has no explicit rowKey, match by stable sheetId so renaming the NPC updates its existing row instead of duplicating it.
        let row = isChar && !rawExplicitKey
          ? rows.find((r) => r.sheetId === targetSheet!.id)
          : rows.find((r) => (!isChar || r.sheetId === targetSheet!.id) && fold(String(r.cells[keyCol] ?? '')) === fold(keyVal));
        const created = !row;
        if (!row) {
          if (rows.length >= CUSTOM_LIMITS.rows) fail('limit_reached', `"${store.name}" allows at most ${CUSTOM_LIMITS.rows} rows`, 'constraint');
          const cells: Record<string, CustomCellValue> = {};
          for (const col of cols) cells[col.name] = initialCell(col);
          cells[keyCol] = coerceCell(keyVal, cols.find((c) => c.name === keyCol) ?? { name: keyCol, type: 'text' });
          row = { id: mint('r', new Set(rows.map((r) => r.id)), env.rng), ...(targetSheet ? { sheetId: targetSheet.id } : {}), cells };
          rows.push(row);
        } else if (isChar && !rawExplicitKey && targetSheet) {
          row.cells[keyCol] = coerceCell(targetSheet.name, cols.find((c) => c.name === keyCol) ?? { name: keyCol, type: 'text' });
        }
        const updates: string[] = [];
        for (const [colName, tpl] of Object.entries(action.cells ?? {})) {
          const col = findColumn(store, colName);
          const resolved = resolveString(tpl, args);
          if (resolved === undefined) continue;
          const before = created ? null : formatCell(row.cells[col.name], col);
          const next = coerceCell(resolved, col);
          row.cells[col.name] = next;
          const after = formatCell(next, col);
          if (before !== after) {
            recordChange(targetSheet ? targetSheet.id : store.id, targetSheet ? `${targetSheet.name} · ${store.name}` : store.name, {
              field: `${keyVal}.${col.name}`, before, after,
            });
            updates.push(`${col.name}=${after}`);
          }
        }
        store.rev++;
        const subject = targetSheet && fold(targetSheet.name) !== fold(keyVal) ? `${targetSheet.name} / ${keyVal}` : keyVal;
        lines.push(`${store.name} (${subject}): ${created ? 'added' : 'updated'}${updates.length ? ` (${updates.join(', ')})` : ''}`);
        break;
      }

      case 'table_add':
      case 'char_table_add': {
        const isChar = action.kind === 'char_table_add';
        const store = findStore(m, action.storeId, isChar ? 'character_table' : 'table');
        const cols = store.columns ?? [];
        const keyCol = store.keyColumn ?? cols[0]?.name ?? 'Name';
        const col = findColumn(store, resolveString(action.field, args));
        if (col.type !== 'number' && col.type !== 'gauge') fail('invalid_arguments', `Column "${col.name}" in "${store.name}" is not numeric`);
        const targetSheet: MechSheet | null = isChar ? resolveSheet(m, resolveString(action.sheet, args) ?? '') : null;
        const delta = resolveNumber(action.value, args, `${store.name}.${col.name}`);
        const rows = (store.rows ??= []);
        const explicitKey = resolveString(action.rowKey, args);
        const keyVal = (explicitKey ?? targetSheet?.name ?? '').trim();
        if (!keyVal) fail('invalid_arguments', `Missing row key for "${store.name}"`);
        let row = isChar && !explicitKey
          ? rows.find((r) => r.sheetId === targetSheet!.id)
          : rows.find((r) => (!isChar || r.sheetId === targetSheet!.id) && fold(String(r.cells[keyCol] ?? '')) === fold(keyVal));
        if (!row) {
          if (rows.length >= CUSTOM_LIMITS.rows) fail('limit_reached', `"${store.name}" allows at most ${CUSTOM_LIMITS.rows} rows`, 'constraint');
          const cells: Record<string, CustomCellValue> = {};
          for (const c of cols) cells[c.name] = initialCell(c);
          cells[keyCol] = coerceCell(keyVal, cols.find((c) => c.name === keyCol) ?? { name: keyCol, type: 'text' });
          row = { id: mint('r', new Set(rows.map((r) => r.id)), env.rng), ...(targetSheet ? { sheetId: targetSheet.id } : {}), cells };
          rows.push(row);
        } else if (isChar && !explicitKey && targetSheet) {
          row.cells[keyCol] = coerceCell(targetSheet.name, cols.find((c) => c.name === keyCol) ?? { name: keyCol, type: 'text' });
        }
        const curNum = typeof row.cells[col.name] === 'number' ? (row.cells[col.name] as number) : 0;
        const rawNext = Math.round((curNum + delta) * 100) / 100;
        const min = col.min ?? (col.type === 'gauge' ? 0 : -NUMBER_LIMIT);
        const max = col.max ?? NUMBER_LIMIT;
        const next = clamp(rawNext, min, max);
        const clamped = next !== rawNext;
        const before = formatCell(curNum, col);
        const after = formatCell(next, col);
        row.cells[col.name] = next;
        // Also apply optional secondary cell updates (e.g. mood or note alongside an affinity delta).
        for (const [colName, tpl] of Object.entries(action.cells ?? {})) {
          const c2 = findColumn(store, colName);
          if (c2.name === col.name) continue;
          const resolved = resolveString(tpl, args);
          if (resolved === undefined || resolved === '') continue;
          const b2 = formatCell(row.cells[c2.name], c2);
          const n2 = coerceCell(resolved, c2);
          row.cells[c2.name] = n2;
          const a2 = formatCell(n2, c2);
          if (b2 !== a2) {
            recordChange(targetSheet ? targetSheet.id : store.id, targetSheet ? `${targetSheet.name} · ${store.name}` : store.name, {
              field: `${keyVal}.${c2.name}`, before: b2, after: a2,
            });
          }
        }
        store.rev++;
        recordChange(targetSheet ? targetSheet.id : store.id, targetSheet ? `${targetSheet.name} · ${store.name}` : store.name, {
          field: `${keyVal}.${col.name}`, before, after, ...(clamped ? { clamped: true } : {}),
        });
        const subject = targetSheet && fold(targetSheet.name) !== fold(keyVal) ? `${targetSheet.name} / ${keyVal}` : keyVal;
        lines.push(`${store.name} (${subject}): ${col.name} ${before} -> ${after}${clamped ? ' (clamped)' : ''}`);
        break;
      }

      case 'table_delete':
      case 'char_table_delete': {
        const isChar = action.kind === 'char_table_delete';
        const store = findStore(m, action.storeId, isChar ? 'character_table' : 'table');
        const keyCol = store.keyColumn ?? store.columns?.[0]?.name ?? 'Name';
        const targetSheet: MechSheet | null = isChar ? resolveSheet(m, resolveString(action.sheet, args) ?? '') : null;
        const explicitKey = resolveString(action.rowKey, args);
        const keyVal = (explicitKey ?? targetSheet?.name ?? '').trim();
        if (!keyVal) fail('invalid_arguments', `Missing row key for "${store.name}"`);
        const rows = (store.rows ??= []);
        const idx = isChar && !explicitKey
          ? rows.findIndex((r) => r.sheetId === targetSheet!.id)
          : rows.findIndex((r) => (!isChar || r.sheetId === targetSheet!.id) && fold(String(r.cells[keyCol] ?? '')) === fold(keyVal));
        if (idx < 0) fail('not_found', `No row "${keyVal}" found in "${store.name}"`, 'constraint');
        rows.splice(idx, 1);
        store.rev++;
        recordChange(targetSheet ? targetSheet.id : store.id, targetSheet ? `${targetSheet.name} · ${store.name}` : store.name, {
          field: `row:${keyVal}`, before: 'present', after: null,
        });
        lines.push(`${store.name}: removed row "${keyVal}"`);
        break;
      }

      case 'text_set':
      case 'text_append':
      case 'text_clear': {
        const store = findStore(m, action.storeId, 'text');
        const before = store.text ?? '';
        let after = '';
        if (action.kind === 'text_clear') {
          after = '';
        } else {
          const content = (resolveString(action.value, args) ?? '').trim();
          if (!content) fail('invalid_arguments', `Empty text value for "${store.name}"`);
          after = action.kind === 'text_set' ? content : before ? `${before}\n${content}` : content;
          if (after.length > CUSTOM_LIMITS.textChars) {
            fail('limit_reached', `"${store.name}" exceeds ${CUSTOM_LIMITS.textChars} characters`, 'constraint');
          }
        }
        store.text = after;
        store.rev++;
        recordChange(store.id, store.name, { field: 'text', before: before || null, after: after || null });
        lines.push(`${store.name}: ${action.kind === 'text_clear' ? 'cleared' : action.kind === 'text_append' ? `appended "${(resolveString(action.value, args) ?? '').trim().slice(0, 160)}"` : 'updated'}`);
        break;
      }

      case 'sheet_stat_set':
      case 'sheet_stat_add': {
        const target = resolveSheet(m, resolveString(action.sheet, args) ?? '');
        const statName = (resolveString(action.field, args) ?? '').trim().slice(0, 60);
        if (!statName) fail('invalid_arguments', 'Missing stat name');
        const idx = hasName(target.stats, statName);
        if (action.kind === 'sheet_stat_set') {
          const valStr = resolveString(action.value, args);
          if (valStr === undefined || !valStr.trim()) fail('invalid_arguments', `Missing value for stat "${statName}"`);
          const isInt = /^-?\d{1,10}$/.test(valStr.trim());
          const nextVal: number | string = isInt ? clamp(Number(valStr.trim()), -NUMBER_LIMIT, NUMBER_LIMIT) : valStr.trim().slice(0, 60);
          const maxRaw = action.note?.trim() ? resolveString(action.note, args) : undefined;
          const nextMax = typeof nextVal === 'number' && maxRaw && /^\d{1,10}$/.test(maxRaw.trim()) ? clamp(Number(maxRaw.trim()), 0, NUMBER_LIMIT) : undefined;
          const prev = idx >= 0 ? target.stats[idx]! : null;
          const finalMax = nextMax ?? (typeof nextVal === 'number' ? prev?.max : undefined);
          const clampedVal = typeof nextVal === 'number' && finalMax !== undefined ? clamp(nextVal, 0, finalMax) : nextVal;
          const clamped = clampedVal !== nextVal;
          const stat = { name: prev?.name ?? statName, value: clampedVal, ...(finalMax !== undefined ? { max: finalMax } : {}) };
          if (idx >= 0) target.stats[idx] = stat;
          else {
            if (target.stats.length >= LIMITS.stats) fail('limit_reached', 'Too many stats on sheet', 'constraint');
            target.stats.push(stat);
          }
          const before = prev ? (prev.max !== undefined ? `${prev.value}/${prev.max}` : String(prev.value)) : null;
          const after = stat.max !== undefined ? `${stat.value}/${stat.max}` : String(stat.value);
          target.rev++; target.updatedAt = now;
          recordChange(target.id, target.name, { field: stat.name, before, after, ...(clamped ? { clamped: true } : {}) });
          lines.push(`${target.name}: ${stat.name} ${before ?? 'none'} -> ${after}`);
        } else {
          const delta = Math.trunc(resolveNumber(action.value, args, `${statName} delta`));
          const prev = idx >= 0 ? target.stats[idx]! : null;
          if (!prev) fail('unknown_stat', `${target.name} has no stat "${statName}"`, 'constraint');
          if (typeof prev.value !== 'number') fail('non_numeric_stat', `${target.name}.${prev.name} is not numeric`, 'constraint');
          const rawNext = prev.value + delta;
          const nextVal = prev.max !== undefined ? clamp(rawNext, 0, prev.max) : clamp(rawNext, -NUMBER_LIMIT, NUMBER_LIMIT);
          const clamped = nextVal !== rawNext;
          const before = prev.max !== undefined ? `${prev.value}/${prev.max}` : String(prev.value);
          prev.value = nextVal;
          const after = prev.max !== undefined ? `${prev.value}/${prev.max}` : String(prev.value);
          target.rev++; target.updatedAt = now;
          recordChange(target.id, target.name, { field: prev.name, before, after, ...(clamped ? { clamped: true } : {}) });
          lines.push(`${target.name}: ${prev.name} ${before} -> ${after}${clamped ? ' (clamped)' : ''}`);
        }
        break;
      }

      case 'sheet_item_add':
      case 'sheet_item_remove': {
        const target = resolveSheet(m, resolveString(action.sheet, args) ?? '');
        const itemName = (resolveString(action.field, args) ?? '').trim().slice(0, 60);
        if (!itemName) fail('invalid_arguments', 'Missing item name');
        const qty = action.value?.trim() ? Math.trunc(resolveNumber(action.value, args, 'qty')) : 1;
        if (qty < 1 || qty > 10000) fail('invalid_arguments', 'Item quantity must be between 1 and 10000');
        const idx = hasName(target.items, itemName);
        if (action.kind === 'sheet_item_add') {
          const notes = resolveString(action.note, args)?.trim().slice(0, 200);
          const prev = idx >= 0 ? target.items[idx]! : null;
          const before = prev ? String(prev.qty) : null;
          if (prev) {
            prev.qty = Math.min(10000, prev.qty + qty);
            if (notes) prev.notes = notes;
          } else {
            if (target.items.length >= LIMITS.items) fail('limit_reached', 'Inventory is full', 'constraint');
            target.items.push({ name: itemName, qty: Math.min(10000, qty), ...(notes ? { notes } : {}) });
          }
          const after = String(target.items[idx >= 0 ? idx : target.items.length - 1]!.qty);
          target.rev++; target.updatedAt = now;
          recordChange(target.id, target.name, { field: `item:${prev?.name ?? itemName}`, before, after });
          lines.push(`${target.name}: +${qty} ${prev?.name ?? itemName} (now ${after})`);
        } else {
          if (idx < 0 || target.items[idx]!.qty < qty) fail('insufficient_stock', `${target.name} does not have ${qty} ${itemName}`, 'constraint');
          const prev = target.items[idx]!;
          const before = String(prev.qty);
          prev.qty -= qty;
          const after = prev.qty > 0 ? String(prev.qty) : null;
          if (prev.qty <= 0) target.items.splice(idx, 1);
          target.rev++; target.updatedAt = now;
          recordChange(target.id, target.name, { field: `item:${prev.name}`, before, after });
          lines.push(`${target.name}: -${qty} ${prev.name} (now ${after ?? '0'})`);
        }
        break;
      }

      case 'sheet_condition_add':
      case 'sheet_condition_remove': {
        const target = resolveSheet(m, resolveString(action.sheet, args) ?? '');
        const condName = (resolveString(action.field, args) ?? '').trim().slice(0, 60);
        if (!condName) {
          // Optional condition clear: skip silently if a placeholder resolved to blank.
          if (action.field && EXACT_PLACEHOLDER.test(action.field.trim())) break;
          fail('invalid_arguments', 'Missing condition name');
        }
        const idx = hasName(target.conditions, condName);
        if (action.kind === 'sheet_condition_add') {
          const note = resolveString(action.note, args)?.trim().slice(0, 200);
          if (idx >= 0) {
            const before = target.conditions[idx]!.note || 'present';
            target.conditions[idx] = { name: target.conditions[idx]!.name, ...(note ? { note } : {}) };
            recordChange(target.id, target.name, { field: `condition:${target.conditions[idx]!.name}`, before, after: note || 'present' });
          } else {
            if (target.conditions.length >= LIMITS.conditions) fail('limit_reached', 'Too many conditions', 'constraint');
            target.conditions.push({ name: condName, ...(note ? { note } : {}) });
            recordChange(target.id, target.name, { field: `condition:${condName}`, before: null, after: note || 'present' });
          }
          target.rev++; target.updatedAt = now;
          lines.push(`${target.name}: gained condition ${condName}`);
        } else if (idx >= 0) {
          const removed = target.conditions.splice(idx, 1)[0]!;
          target.rev++; target.updatedAt = now;
          recordChange(target.id, target.name, { field: `condition:${removed.name}`, before: removed.note || 'present', after: null });
          lines.push(`${target.name}: cleared condition ${removed.name}`);
        }
        break;
      }

      case 'roll_dice': {
        if (m.settings.dice === 'off') fail('dice_disabled', 'Dice are disabled in this story.', 'constraint');
        const notation = (resolveString(action.value, args) ?? '1d20').trim();
        const check = (resolveString(action.note, args) ?? fn.name).trim().slice(0, 300);
        const targetRaw = action.target ? resolveString(action.target, args) : undefined;
        const target = targetRaw && /^-?\d{1,10}$/.test(targetRaw.trim()) ? Number(targetRaw.trim()) : undefined;
        const sheetRef = action.sheet ? resolveString(action.sheet, args) : undefined;
        const sheetId = sheetRef?.trim() ? resolveSheet(m, sheetRef).id : undefined;
        const roll = draw({ check, notation, ...(target !== undefined ? { target } : {}), ...(sheetId ? { sheetId } : {}) }, m.settings, env.rng);
        rolls.push(roll);
        lastRoll = roll;
        lines.push(`${roll.check}: ${diceLine(roll)}`);
        break;
      }
    }
  }

  const summary = lines.join('\n') || 'No changes.';
  const detail = fn.replyTemplate?.trim()
    ? (resolveString(fn.replyTemplate, { ...args, summary }) ?? summary)
    : summary;
  return { lines, detail, changes: [...changeMap.values()], ...(rolls.length ? { rolls } : {}) };
}

// ---------- Rendering into volatile mechanics context ----------

export function renderCustomStores(m: Mechanics): string {
  const stores = (m.customStores ?? []).filter((s) => s.includeInContext);
  if (!stores.length) return '';
  const sheetById = new Map(m.sheets.map((s) => [s.id, s]));
  const blocks: string[] = [];
  for (const store of stores) {
    if (store.kind === 'text') {
      const body = store.text?.trim() || '(empty)';
      blocks.push(`### [Notes] ${store.name}\n${body}`);
      continue;
    }
    const cols = store.columns ?? [];
    const keyCol = store.keyColumn ?? cols[0]?.name ?? 'Name';
    const rows = store.rows ?? [];
    if (!rows.length) {
      blocks.push(`### [${store.kind === 'character_table' ? 'Character Table' : 'Table'}] ${store.name}\n(empty)`);
      continue;
    }
    const lines = rows.map((row) => {
      const sheet = row.sheetId ? sheetById.get(row.sheetId) : undefined;
      const prefix = sheet ? `${sheetLabel(sheet)}` : String(row.cells[keyCol] ?? row.id);
      const rest = cols
        .filter((c) => !(store.kind === 'table' && c.name === keyCol))
        .map((c) => `${c.name}: ${formatCell(row.cells[c.name], c)}`)
        .join(', ');
      return `- ${prefix}${rest ? ` — ${rest}` : ''}`;
    });
    blocks.push(`### [${store.kind === 'character_table' ? 'Character Table' : 'Table'}] ${store.name}\n${lines.join('\n')}`);
  }
  return blocks.join('\n\n');
}

// ---------- Built-in 1-click starter presets for the Custom Function Creator ----------

export interface CustomPreset {
  id: string;
  label: string;
  summary: string;
  apply(m: Mechanics): Mechanics;
}

export const CUSTOM_PRESETS: readonly CustomPreset[] = [
  {
    id: 'npc_affinity',
    label: 'NPC Affinity & Relationships',
    summary: 'Character-attached table (Affinity 0–100, Mood, Notes) + update_relationship function.',
    apply(m) {
      const copy = structuredClone(m);
      const stores = (copy.customStores ??= []);
      const fns = (copy.customFunctions ??= []);
      let store = stores.find((s) => fold(s.name) === 'relationships');
      if (!store) {
        store = {
          id: mint('cs', new Set(stores.map((s) => s.id))),
          name: 'Relationships',
          kind: 'character_table',
          description: 'Tracks how each character feels about the protagonist.',
          includeInContext: true,
          columns: [
            { name: 'Character', type: 'text' },
            { name: 'Affinity', type: 'gauge', min: 0, max: 100 },
            { name: 'Mood', type: 'text' },
            { name: 'Notes', type: 'text' },
          ],
          keyColumn: 'Character',
          rows: [],
          rev: 0,
        };
        stores.push(store);
      }
      if (!fns.some((f) => f.name === 'update_relationship')) {
        fns.push({
          id: mint('cf', new Set(fns.map((f) => f.id))),
          name: 'update_relationship',
          description: 'Adjust an NPC\'s affinity toward the protagonist and optionally update their mood or relationship notes.',
          enabled: true,
          parameters: [
            { name: 'character', type: 'string', description: 'Sheet id, name or alias of the character.', required: true },
            { name: 'delta', type: 'integer', description: 'Signed affinity change (e.g. +5, -10).', required: true },
            { name: 'mood', type: 'string', description: 'Current attitude or mood toward the protagonist.', required: false },
            { name: 'note', type: 'string', description: 'Short note about what changed.', required: false },
          ],
          actions: [{
            kind: 'char_table_add',
            storeId: store.id,
            sheet: '{{character}}',
            field: 'Affinity',
            value: '{{delta}}',
            cells: { Mood: '{{mood}}', Notes: '{{note}}' },
          }],
        });
      }
      return copy;
    },
  },
  {
    id: 'faction_rep',
    label: 'Faction Reputation',
    summary: 'Standalone table (Faction, Reputation -100..100, Standing) + change_faction_rep function.',
    apply(m) {
      const copy = structuredClone(m);
      const stores = (copy.customStores ??= []);
      const fns = (copy.customFunctions ??= []);
      let store = stores.find((s) => fold(s.name) === 'factions');
      if (!store) {
        store = {
          id: mint('cs', new Set(stores.map((s) => s.id))),
          name: 'Factions',
          kind: 'table',
          description: 'World factions and the protagonist\'s standing with them.',
          includeInContext: true,
          columns: [
            { name: 'Faction', type: 'text' },
            { name: 'Reputation', type: 'gauge', min: -100, max: 100 },
            { name: 'Standing', type: 'text' },
          ],
          keyColumn: 'Faction',
          rows: [],
          rev: 0,
        };
        stores.push(store);
      }
      if (!fns.some((f) => f.name === 'change_faction_rep')) {
        fns.push({
          id: mint('cf', new Set(fns.map((f) => f.id))),
          name: 'change_faction_rep',
          description: 'Change standing and reputation with a faction.',
          enabled: true,
          parameters: [
            { name: 'faction', type: 'string', description: 'Faction name.', required: true },
            { name: 'delta', type: 'integer', description: 'Signed reputation change.', required: true },
            { name: 'standing', type: 'string', description: 'Optional standing label (Hostile, Neutral, Allied…).', required: false },
          ],
          actions: [{
            kind: 'table_add',
            storeId: store.id,
            rowKey: '{{faction}}',
            field: 'Reputation',
            value: '{{delta}}',
            cells: { Standing: '{{standing}}' },
          }],
        });
      }
      return copy;
    },
  },
  {
    id: 'clue_board',
    label: 'Clues & Secrets Log',
    summary: 'Simple text block ("Clues & Secrets") + record_clue function to append discoveries.',
    apply(m) {
      const copy = structuredClone(m);
      const stores = (copy.customStores ??= []);
      const fns = (copy.customFunctions ??= []);
      let store = stores.find((s) => fold(s.name) === 'clues & secrets');
      if (!store) {
        store = {
          id: mint('cs', new Set(stores.map((s) => s.id))),
          name: 'Clues & Secrets',
          kind: 'text',
          description: 'Discovered evidence, leads and mysteries.',
          includeInContext: true,
          text: '',
          rev: 0,
        };
        stores.push(store);
      }
      if (!fns.some((f) => f.name === 'record_clue')) {
        fns.push({
          id: mint('cf', new Set(fns.map((f) => f.id))),
          name: 'record_clue',
          description: 'Append a newly uncovered clue or secret to the investigation log.',
          enabled: true,
          parameters: [
            { name: 'clue', type: 'string', description: 'Concise factual clue discovered in the scene.', required: true },
          ],
          actions: [{ kind: 'text_append', storeId: store.id, value: '- {{clue}}' }],
        });
      }
      return copy;
    },
  },
  {
    id: 'progress_clocks',
    label: 'Progress Clocks',
    summary: 'Standalone table (Clock, Segments 0–6, Outcome) + tick_clock function for tension & threats.',
    apply(m) {
      const copy = structuredClone(m);
      const stores = (copy.customStores ??= []);
      const fns = (copy.customFunctions ??= []);
      let store = stores.find((s) => fold(s.name) === 'progress clocks');
      if (!store) {
        store = {
          id: mint('cs', new Set(stores.map((s) => s.id))),
          name: 'Progress Clocks',
          kind: 'table',
          description: 'Countdowns for looming threats, rituals or long-term goals.',
          includeInContext: true,
          columns: [
            { name: 'Clock', type: 'text' },
            { name: 'Segments', type: 'gauge', min: 0, max: 6 },
            { name: 'Outcome', type: 'text' },
          ],
          keyColumn: 'Clock',
          rows: [],
          rev: 0,
        };
        stores.push(store);
      }
      if (!fns.some((f) => f.name === 'tick_clock')) {
        fns.push({
          id: mint('cf', new Set(fns.map((f) => f.id))),
          name: 'tick_clock',
          description: 'Advance (or rewind) a progress clock by a number of segments.',
          enabled: true,
          parameters: [
            { name: 'clock', type: 'string', description: 'Name of the clock.', required: true },
            { name: 'ticks', type: 'integer', description: 'Segments to add (usually 1–3).', required: true },
            { name: 'outcome', type: 'string', description: 'What happens when the clock fills.', required: false },
          ],
          actions: [{
            kind: 'table_add',
            storeId: store.id,
            rowKey: '{{clock}}',
            field: 'Segments',
            value: '{{ticks}}',
            cells: { Outcome: '{{outcome}}' },
          }],
        });
      }
      return copy;
    },
  },
];

export type { CustomColumnType, CustomParamType, CustomStoreKind, CustomActionKind };
