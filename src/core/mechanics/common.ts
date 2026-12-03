import type { Character, Mechanics, MechanicsSettings, MechReceipt, Story } from '../types.ts';

export const DEFAULT_MECHANICS_SETTINGS: MechanicsSettings = {
  enabled: false, functions: false, dice: 'dm', target: 'atLeast', rules: '',
  contextBudget: 6000, currency: 'Gold', journal: false, descriptions: {},
};

export const defaultMechanics = (): Mechanics => ({ settings: { ...DEFAULT_MECHANICS_SETTINGS, descriptions: {} }, sheets: [] });
export const mechanicsOn = (s: Pick<Story, 'mechanics'>): s is { mechanics: Mechanics } => s.mechanics?.settings.enabled === true;
export const functionsOn = (s: Pick<Story, 'mechanics'>): s is { mechanics: Mechanics } => mechanicsOn(s) && s.mechanics.settings.functions;

export type CastRef = Pick<Character, 'id' | 'name' | 'isPlayer'>;
/** Returns a uniform integer in 1..sides, not a fraction. */
export type RollRng = (sides: number) => number;
export interface EditEnvironment { rng?: RollRng; now?: number }
export type Obj = Record<string, unknown>;
export const NUMBER_LIMIT = 1_000_000_000;
export const LIMITS = { sheets: 200, aliases: 6, stats: 24, items: 60, abilities: 24, conditions: 12, quests: 30, objectives: 10 } as const;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const fold = (s: string) => s.trim().toLowerCase();
export const hasName = (list: readonly { name: string }[], name: string) => list.findIndex((e) => fold(e.name) === fold(name));
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export class MechanicsError extends Error {
  code: string;
  kind: NonNullable<MechReceipt['failureKind']>;
  op?: string;
  constructor(code: string, message: string, kind: MechanicsError['kind'] = 'request') {
    super(message);
    this.code = code;
    this.kind = kind;
  }
}
export function fail(code: string, message: string, kind?: MechanicsError['kind']): never { throw new MechanicsError(code, message, kind); }
export function obj(v: unknown, path: string): Obj {
  return isObj(v) ? v : fail('invalid_arguments', `${path} must be an object`);
}
export function text(v: unknown, field: string, limit: number, empty = false): string {
  if (typeof v !== 'string' || v.length > limit || (!empty && !v.trim())) {
    fail('invalid_arguments', `${field} must be ${empty ? 'a' : 'a non-blank'} string of at most ${limit} characters`);
  }
  return v.trim();
}
export function integer(v: unknown, field: string, min = -NUMBER_LIMIT, max = NUMBER_LIMIT): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v
    : fail('invalid_arguments', `${field} must be an integer in ${min}..${max}`);
}
export function limit(count: number, max: number, field: string): void {
  if (count > max) fail('limit_reached', `${field} allows at most ${max} entries`);
}
export function entries(v: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(v)) fail('invalid_arguments', `${field} must be an array`);
  limit(v.length, max, field);
  return v;
}
export function choice<T extends string>(v: unknown, field: string, allowed: readonly T[]): T {
  return allowed.find((s) => s === v) ?? fail('invalid_arguments', `${field} must be one of ${allowed.join(', ')}`);
}
export function statValue(v: unknown): number | string {
  if (typeof v === 'number') return integer(v, 'value');
  const s = text(v, 'value', 60);
  return /^-?\d{1,10}$/.test(s) ? integer(Number(s), 'value') : s;
}

/** Rejection sampling from the retired local dice engine; never use modulo on a biased final bucket. */
export function cryptoRoll(sides: number): number {
  const max = Math.floor(0x100000000 / sides) * sides;
  const buf = new Uint32Array(1);
  do { crypto.getRandomValues(buf); } while (buf[0]! >= max);
  return (buf[0]! % sides) + 1;
}
export function mint(prefix: string, used: ReadonlySet<string>, rng: RollRng = cryptoRoll): string {
  const hex = Array.from({ length: 8 }, () => (integer(rng(256), 'random byte', 1, 256) - 1).toString(16).padStart(2, '0')).join('');
  let bits = BigInt(`0x${hex}`);
  let id = `${prefix}_${hex}`;
  while (used.has(id)) id = `${prefix}_${BigInt.asUintN(64, ++bits).toString(16).padStart(16, '0')}`;
  return id;
}
export function editTime(m: Mechanics, env: EditEnvironment): number {
  // An injected RNG alone is sufficient for reproducible simulation. Real edits use wall time.
  return Math.max(env.now ?? (env.rng ? 0 : Date.now()), 1 + Math.max(0, ...m.sheets.map((s) => s.updatedAt)));
}
