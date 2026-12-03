import { SHEET_KINDS, SHEET_STATUSES } from '../types.ts';
import type { Mechanics, MechSheet, MechStat, SheetStatus } from '../types.ts';
import { choice, clamp, editTime, entries, fail, fold, integer, limit, LIMITS, MechanicsError, mint, obj, statValue, text,
  type CastRef, type EditEnvironment, type Obj } from './common.ts';

type Fields = Pick<MechSheet, 'name' | 'aliases' | 'kind' | 'status' | 'stats' | 'items' | 'abilities' | 'conditions' | 'notes'>;
export type SheetDraft = Pick<Fields, 'name' | 'kind'> & Partial<Omit<Fields, 'name' | 'kind'>> & { castId?: string | null };
export const sheetLabel = (s: MechSheet) => `${s.name} (${s.id})`;

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) next.push(Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + Number(a[i] !== b[j])));
    row = next;
  }
  return row[b.length]!;
}
export function resolveSheet(m: Mechanics, ref: unknown): MechSheet {
  const q = text(ref, 'sheet', 64);
  const exact = m.sheets.find((s) => s.id === q);
  if (exact) return exact;
  const n = fold(q);
  let matches = m.sheets.filter((s) => fold(s.name) === n);
  if (!matches.length) matches = m.sheets.filter((s) => s.aliases.some((a) => fold(a) === n));
  if (matches.length === 1) return matches[0]!;
  if (matches.length) fail('ambiguous_sheet', `Use a sheet id: ${matches.map(sheetLabel).join(', ')}`);
  const closest = m.sheets.map((s) => ({ s, d: Math.min(...[s.name, ...s.aliases].map((a) => distance(n, fold(a)))) }))
    .sort((a, b) => a.d - b.d).slice(0, 5).map(({ s }) => sheetLabel(s));
  return fail('unknown_sheet', `No sheet matches "${q}"${closest.length ? `; closest: ${closest.join(', ')}` : ''}`);
}

export function makeStat(name: string, rawValue: unknown, rawMax: unknown): MechStat {
  const value = statValue(rawValue);
  if (rawMax === undefined) return { name, value };
  const max = integer(rawMax, 'max', 0);
  if (typeof value !== 'number') fail('invalid_arguments', 'Text stats cannot have a max');
  return { name, value: clamp(value, 0, max), max };
}
function rows<T extends { name: string }>(r: Obj, field: 'stats' | 'items' | 'abilities' | 'conditions', make: (e: Obj, name: string) => T): T[] {
  const seen = new Set<string>();
  return entries(r[field] ?? [], field, LIMITS[field]).map((v) => {
    const e = obj(v, field), name = text(e.name, `${field}.name`, 60);
    if (seen.has(fold(name))) fail('invalid_arguments', `${field} contains "${name}" more than once`);
    seen.add(fold(name));
    return make(e, name);
  });
}
function fields(r: Obj): Fields {
  const name = text(r.name, 'name', 60);
  const aliases = entries(r.aliases ?? [], 'aliases', LIMITS.aliases).map((a) => text(a, 'alias', 60));
  const all = [name, ...aliases].map(fold);
  if (new Set(all).size !== all.length) fail('invalid_arguments', 'A sheet name and its aliases must be distinct');
  const kind = choice(r.kind, 'kind', SHEET_KINDS), status = choice(r.status ?? 'active', 'status', SHEET_STATUSES);
  if (kind === 'protagonist' && status !== 'active') fail('protected', 'The protagonist must stay active');
  return { name, aliases, kind, status,
    stats: rows(r, 'stats', (e, n) => makeStat(n, e.value, e.max)),
    items: rows(r, 'items', (e, name) => {
      if (e.equipped !== undefined && typeof e.equipped !== 'boolean') fail('invalid_arguments', 'equipped must be a boolean');
      return { name, qty: integer(e.qty ?? 1, 'qty', 1, 10000), ...(e.equipped !== undefined ? { equipped: e.equipped } : {}),
        ...(e.notes !== undefined ? { notes: text(e.notes, 'item notes', 200, true) } : {}) };
    }),
    abilities: rows(r, 'abilities', (e, name) => ({ name, text: text(e.text, 'ability text', 300, true) })),
    conditions: rows(r, 'conditions', (e, name) => ({ name, ...(e.note !== undefined ? { note: text(e.note, 'condition note', 200, true) } : {}) })),
    notes: text(r.notes ?? '', 'notes', 600, true),
  };
}
function checkNames(m: Mechanics, f: Fields, self?: string): void {
  const names = new Set([f.name, ...f.aliases].map(fold));
  for (const other of m.sheets) {
    if (other.id === self) continue;
    if ([other.name, ...other.aliases].some((n) => names.has(fold(n)))) {
      fail('name_taken', `${sheetLabel(other)} already exists (${other.status}); use edit_sheets set_status active instead`);
    }
    if (other.kind === 'protagonist' && f.kind === 'protagonist') fail('protected', `The protagonist already has a sheet: ${sheetLabel(other)}`);
  }
}
function castLink(m: Mechanics, f: Fields, ref: unknown, cast: readonly CastRef[], self?: string): string | null {
  if (ref === null && f.kind !== 'protagonist') return null;
  let matches: readonly CastRef[];
  if (ref !== undefined && ref !== null) {
    const q = text(ref, 'cast', 120);
    const exact = cast.find((c) => c.id === q);
    matches = exact ? [exact] : cast.filter((c) => fold(c.name) === fold(q));
  } else {
    matches = cast.filter((c) => f.kind === 'protagonist' ? c.isPlayer : fold(c.name) === fold(f.name));
  }
  if (!matches.length && ref === undefined && f.kind !== 'protagonist') return null;
  if (matches.length !== 1) fail('invalid_cast', matches.length ? `Ambiguous cast member; use an id: ${matches.map((c) => c.id).join(', ')}` : 'No matching cast member');
  const c = matches[0]!;
  const linked = m.sheets.find((s) => s.id !== self && s.castId === c.id);
  if (linked) fail('cast_linked', `${c.name} is already linked to ${sheetLabel(linked)}`);
  if (c.isPlayer !== (f.kind === 'protagonist')) fail('protected', 'A protagonist sheet must link to the designated player, and only that kind of sheet can link to them');
  return c.id;
}
/** Mutates only a caller-owned transaction. No fields are read from legacy Character.sheet. */
export function insertSheet(m: Mechanics, raw: Obj, ref: unknown, cast: readonly CastRef[], by: 'dm' | 'player', env: EditEnvironment, reserved: readonly string[] = []): MechSheet {
  const f = fields(raw);
  if (by === 'dm' && f.kind === 'protagonist') {
    const player = cast.find((c) => c.isPlayer);
    const own = m.sheets.find((s) => s.kind === 'protagonist' || (player && s.castId === player.id));
    if (own) fail('protected', `The protagonist already has a sheet: ${sheetLabel(own)} (${own.status}). Use read_sheet and edit_sheets; never create a second one`);
    if (!player) fail('invalid_request', 'No protagonist is designated in the cast. The player must mark a cast member as "Protagonist (you)" in the cast panel before a protagonist sheet can be created; do not invent one');
  }
  checkNames(m, f);
  limit(m.sheets.length + 1, LIMITS.sheets, 'sheets');
  const castId = castLink(m, f, ref, cast);
  const at = editTime(m, env);
  const s: MechSheet = { id: mint('sh', new Set([...reserved, ...m.sheets.map((s) => s.id)]), env.rng), ...f,
    castId, createdBy: by, rev: 1, createdAt: at, updatedAt: at };
  m.sheets.push(s);
  return s;
}

function playerEdit(m: Mechanics, edit: (copy: Mechanics) => void): Mechanics | string {
  const copy = structuredClone(m);
  try { edit(copy); return copy; }
  catch (e) { if (e instanceof MechanicsError) return `${e.code}: ${e.message}`; throw e; }
}
export function createSheet(m: Mechanics, input: SheetDraft, cast: readonly CastRef[] = [], env: EditEnvironment = {}): Mechanics | string {
  return playerEdit(m, (copy) => { insertSheet(copy, input, input.castId, cast, 'player', env); });
}
export function updateSheet(m: Mechanics, sheet: string, patch: Partial<SheetDraft>, cast: readonly CastRef[] = [], env: EditEnvironment = {}): Mechanics | string {
  return playerEdit(m, (copy) => {
    const s = resolveSheet(copy, sheet);
    const f = fields({ ...s, ...patch });
    checkNames(copy, f, s.id);
    const changedKind = f.kind !== s.kind;
    const castId = patch.castId !== undefined || changedKind
      ? castLink(copy, f, patch.castId ?? (changedKind && patch.castId === undefined ? undefined : null), cast, s.id) : s.castId;
    Object.assign(s, f, { castId, rev: s.rev + 1, updatedAt: editTime(copy, env) });
  });
}
export function deleteSheet(m: Mechanics, sheet: string): Mechanics | string {
  return playerEdit(m, (copy) => { const s = resolveSheet(copy, sheet); copy.sheets.splice(copy.sheets.indexOf(s), 1); });
}
export function linkSheet(m: Mechanics, sheet: string, castId: string | null, cast: readonly CastRef[], env: EditEnvironment = {}): Mechanics | string {
  return updateSheet(m, sheet, { castId }, cast, env);
}
export function setStatus(m: Mechanics, sheet: string, status: SheetStatus, env: EditEnvironment = {}): Mechanics | string {
  return updateSheet(m, sheet, { status }, [], env);
}
