import { DICE_MODES, QUEST_STATUSES, SHEET_KINDS, SHEET_STATUSES } from '../types.ts';
import type { Journal, Mechanics, MechanicsSettings, MechSheet, MechStat } from '../types.ts';
import { validDescriptionKey } from './catalogue.ts';
import { clamp, DEFAULT_MECHANICS_SETTINGS, fold, isObj, LIMITS, NUMBER_LIMIT, type Obj } from './common.ts';
import { parseCustomFunctions, parseCustomStores, remapCustomStores } from './custom.ts';

const str = (v: unknown, max: number) => typeof v === 'string' ? v.slice(0, max).trim() : '';
const list = (v: unknown, max: number): unknown[] => Array.isArray(v) ? v.slice(0, max) : [];
const whole = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(Math.trunc(v), min, max) : fallback;
export const sheetId = (v: unknown): v is string => typeof v === 'string' && /^sh_[\w-]{1,61}$/.test(v);
const stamp = (v: unknown) => whole(v, 0, 0, 8.64e15);
function settings(v: unknown): MechanicsSettings {
  const r = isObj(v) ? v : {}, d = DEFAULT_MECHANICS_SETTINGS;
  return {
    enabled: r.enabled === true, functions: r.functions === true,
    dice: DICE_MODES.find((s) => s === r.dice) ?? d.dice, target: r.target === 'atMost' ? 'atMost' : d.target,
    rules: typeof r.rules === 'string' ? r.rules.slice(0, 20000) : d.rules,
    contextBudget: whole(r.contextBudget, d.contextBudget, 1, 100000), currency: str(r.currency, 60) || d.currency,
    journal: r.journal === true, descriptions: Object.fromEntries(Object.entries(isObj(r.descriptions) ? r.descriptions : {})
      .filter(([k, v]) => k.length <= 80 && validDescriptionKey(k) && typeof v === 'string').map(([k, v]) => [k, (v as string).slice(0, 2000)])),
  };
}
function named<T>(v: unknown, max: number, parse: (r: Obj, name: string) => T | null): T[] {
  const seen = new Set<string>(), out: T[] = [];
  for (const e of list(v, max)) {
    if (!isObj(e)) continue;
    const name = str(e.name, 60);
    if (!name || seen.has(fold(name))) continue;
    const row = parse(e, name);
    if (row !== null) { seen.add(fold(name)); out.push(row); }
  }
  return out;
}
function storedStat(r: Obj, name: string): MechStat | null {
  let v = r.value;
  if (typeof v === 'string') {
    const s = str(v, 60);
    if (!s) return null;
    if (!/^-?\d{1,10}$/.test(s)) return { name, value: s };
    v = Number(s);
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const value = whole(v, 0, -NUMBER_LIMIT, NUMBER_LIMIT);
  if (typeof r.max !== 'number' || !Number.isFinite(r.max)) return { name, value };
  const max = whole(r.max, 0, 0, NUMBER_LIMIT);
  return { name, value: clamp(value, 0, max), max };
}
function storedSheet(v: unknown, castIds: ReadonlySet<string>): MechSheet | null {
  if (!isObj(v) || !sheetId(v.id)) return null;
  const name = str(v.name, 60), kind = SHEET_KINDS.find((k) => k === v.kind);
  const status = SHEET_STATUSES.find((s) => s === (v.status ?? 'active'));
  if (!name || !kind || !status) return null;
  const aliases: string[] = [], seen = new Set([fold(name)]);
  for (const v2 of list(v.aliases, LIMITS.aliases)) {
    const alias = str(v2, 60);
    if (alias && !seen.has(fold(alias))) { aliases.push(alias); seen.add(fold(alias)); }
  }
  return {
    id: v.id, name, aliases, kind, status: kind === 'protagonist' ? 'active' : status,
    castId: typeof v.castId === 'string' && castIds.has(v.castId) ? v.castId : null,
    stats: named(v.stats, LIMITS.stats, storedStat),
    items: named(v.items, LIMITS.items, (e, name) => {
      if (e.qty !== undefined && (typeof e.qty !== 'number' || !Number.isFinite(e.qty) || e.qty < 1)) return null;
      return { name, qty: whole(e.qty, 1, 1, 10000), ...(typeof e.equipped === 'boolean' ? { equipped: e.equipped } : {}),
        ...(typeof e.notes === 'string' ? { notes: str(e.notes, 200) } : {}) };
    }),
    abilities: named(v.abilities, LIMITS.abilities, (e, name) => typeof e.text === 'string' ? { name, text: str(e.text, 300) } : null),
    conditions: named(v.conditions, LIMITS.conditions, (e, name) => ({ name, ...(typeof e.note === 'string' ? { note: str(e.note, 200) } : {}) })),
    notes: str(v.notes, 600), rev: whole(v.rev, 1, 0, NUMBER_LIMIT), createdAt: stamp(v.createdAt), updatedAt: stamp(v.updatedAt),
    createdBy: v.createdBy === 'dm' || v.createdBy === 'player' ? v.createdBy : 'import',
  };
}
function storedJournal(r: Obj): Journal {
  const quests: Journal['quests'] = [], seen = new Set<string>();
  for (const v of list(r.quests, LIMITS.quests)) {
    if (!isObj(v) || typeof v.id !== 'string' || !/^q_[\w-]{1,62}$/.test(v.id) || seen.has(v.id)) continue;
    const title = str(v.title, 80), status = QUEST_STATUSES.find((s) => s === v.status);
    if (!title || !status) continue;
    seen.add(v.id); quests.push({ id: v.id, title, status, progress: str(v.progress, 300) });
  }
  return { situation: str(r.situation, 1000), objectives: list(r.objectives, LIMITS.objectives).map((v) => str(v, 160)).filter(Boolean),
    quests, rev: whole(r.rev, 0, 0, NUMBER_LIMIT) };
}
export function parseMechanics(raw: unknown, castIds: ReadonlySet<string> | readonly string[]): Mechanics | undefined {
  if (!isObj(raw)) return undefined;
  const ids = new Set(castIds), used = new Set<string>(), links = new Set<string>(), sheets: MechSheet[] = [];
  let protagonist = false;
  for (const v of list(raw.sheets, LIMITS.sheets)) {
    const s = storedSheet(v, ids);
    if (!s || used.has(s.id) || (s.kind === 'protagonist' && protagonist)) continue;
    if (s.castId && links.has(s.castId)) s.castId = null;
    if (s.castId) links.add(s.castId);
    if (s.kind === 'protagonist') protagonist = true;
    used.add(s.id); sheets.push(s);
  }
  const sheetIds = new Set(sheets.map((s) => s.id));
  const customStores = parseCustomStores(raw.customStores, sheetIds);
  const customFunctions = parseCustomFunctions(raw.customFunctions);
  return {
    settings: settings(raw.settings),
    sheets,
    ...(isObj(raw.journal) ? { journal: storedJournal(raw.journal) } : {}),
    ...(customStores.length ? { customStores } : {}),
    ...(customFunctions.length ? { customFunctions } : {}),
  };
}
export function remapIds(m: Mechanics, sheetMap: ReadonlyMap<string, string>, castMap: ReadonlyMap<string, string>): Mechanics {
  const customStores = remapCustomStores(m.customStores, sheetMap);
  const customFunctions = m.customFunctions?.map((fn) => ({
    ...fn,
    actions: fn.actions.map((act) => (act.sheet && sheetMap.has(act.sheet) ? { ...act, sheet: sheetMap.get(act.sheet)! } : act)),
  }));
  return {
    ...m,
    sheets: m.sheets.map((s) => ({ ...s, id: sheetMap.get(s.id) ?? s.id, castId: s.castId ? castMap.get(s.castId) ?? null : null })),
    ...(customStores ? { customStores } : {}),
    ...(customFunctions ? { customFunctions } : {}),
  };
}
