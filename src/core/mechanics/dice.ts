import type { DiceResult, MechanicsSettings } from '../types.ts';
import { cryptoRoll, fail, integer, MechanicsError, text, type RollRng } from './common.ts';

export interface RollInput { check: string; notation: string; modifier?: number; target?: number; sheetId?: string | null }
export function parseNotation(raw: string) {
  const notation = raw.replace(/\s+/g, '').toLowerCase();
  const m = /^(\d{1,2})?d(\d{1,3})(?:(kh|kl)(\d{1,2}))?([+-]\d{1,4})?$/.exec(notation);
  if (!m) return null;
  const count = Number(m[1] ?? 1), sides = Number(m[2]), keep = Number(m[4] ?? count);
  if (count < 1 || count > 20 || sides < 2 || sides > 100 || keep < 1 || keep > count) return null;
  return { notation, count, sides, keep, mode: m[3], bonus: Number(m[5] ?? 0) };
}
export function draw(input: RollInput, settings: Pick<MechanicsSettings, 'target'>, rng: RollRng = cryptoRoll): DiceResult {
  const check = text(input.check, 'check', 300);
  const p = typeof input.notation === 'string' && parseNotation(input.notation);
  if (!p) fail('invalid_notation', 'Use 1d20, 2d6+3, 4d6kh3 or 2d20kl1 (1..20 dice of 2..100 sides)');
  const modifier = integer(input.modifier ?? 0, 'modifier') + p.bonus;
  const target = input.target === undefined ? null : integer(input.target, 'target');
  const faces = Array.from({ length: p.count }, () => integer(rng(p.sides), 'die face', 1, p.sides));
  const kept = p.mode ? [...faces].sort((a, b) => p.mode === 'kh' ? b - a : a - b).slice(0, p.keep) : undefined;
  const total = (kept ?? faces).reduce((a, b) => a + b, modifier);
  const margin = target === null ? null : settings.target === 'atMost' ? target - total : total - target;
  return { check, notation: p.notation, faces, ...(kept ? { kept } : {}), modifier, total, target,
    success: margin === null ? null : margin >= 0, margin, ...(input.sheetId !== undefined ? { sheetId: input.sheetId } : {}) };
}
export function rollDice(input: RollInput, settings: Pick<MechanicsSettings, 'target'>, rng?: RollRng): DiceResult | string {
  try { return draw(input, settings, rng); }
  catch (e) { if (e instanceof MechanicsError) return `${e.code}: ${e.message}`; throw e; }
}
export function diceLine(r: DiceResult): string {
  const mod = r.modifier ? ` ${r.modifier > 0 ? '+' : ''}${r.modifier}` : '';
  return `${r.notation}: [${r.faces.join(', ')}]${r.kept ? ` keep [${r.kept.join(', ')}]` : ''}${mod} = ${r.total}` +
    (r.target === null ? '' : ` vs ${r.target} -> ${r.success ? 'success' : 'failure'} by ${Math.abs(r.margin!)}`);
}
