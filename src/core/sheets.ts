/**
 * Free-text character sheets engine (phase 2: FIC-1..38, ACT-16..27, RET-8..16).
 * Pure, deterministic, zero network / zero clock assumptions where testable.
 */
import { fold, NUM_RE_SRC, parseLine, squash, toNumber, UNIT_RE_SRC } from './lines.ts';
import { firstMention, mentionFinder } from './lore.ts';
import { visibleProseOnly, visibleTurnText } from './notes.ts';
import { blocked, includeField, matchesTrigger, profileMode } from './contextSettings.ts';
import { newId } from './ids.ts';
import { initialPickerModel } from './defaults.ts';
import { uniqueSlug } from './factory.ts';
import type {
  Character,
  CodexEntry,
  Mechanics,
  MechSheet,
  SheetChangeLog,
  Story,
  StorySheets,
  TextSheet,
  TextSheetsSettings,
} from './types.ts';

export const SHEET_SECTIONS = [
  'Vitals', 'Attributes', 'Skills', 'Conditions', 'Equipment', 'Inventory', 'Money', 'Resources', 'Notes',
] as const;

export const WARN_SHEET_CHARS = 1500;
export const MAX_UPDATE_LINE_CHARS = 300;
export const MAX_HISTORY_ENTRIES = 200;

const SECTION_ALIAS: Record<string, readonly string[]> = {
  Vitals: ['vitals', 'vital', 'vitales', 'constantes'],
  Attributes: ['attributes', 'stats', 'atributos', 'estadisticas'],
  Skills: ['skills', 'abilities', 'habilidades', 'tecnicas', 'hechizos', 'spells'],
  Conditions: ['conditions', 'status', 'estados', 'condiciones', 'efectos', 'effects'],
  Equipment: ['equipment', 'equipped', 'equipo', 'equipado'],
  Inventory: ['inventory', 'items', 'bag', 'inventario', 'objetos', 'mochila'],
  Money: ['money', 'dinero', 'currency', 'monedas'],
  Resources: ['resources', 'recursos'],
  Notes: ['notes', 'notas'],
};

const SECTION_OF = new Map<string, string>();
for (const [canon, aliases] of Object.entries(SECTION_ALIAS)) {
  for (const a of aliases) SECTION_OF.set(a, canon);
}

export function sectionKey(title: string): string {
  return SECTION_OF.get(squash(title)) ?? `*${fold(title)}`;
}

export interface SheetSection {
  title: string;
  key: string;
  implicit: boolean;
  locked: boolean;
  lines: string[];
}

export function headingOf(line: string): string | null {
  const s = line.trim().replace(/^!\s*/, '');
  let m = /^#{1,6}\s+(.+?)\s*:?$/u.exec(s)
    ?? /^\*\*([^*]+)\*\*:?$/u.exec(s)
    ?? /^([^:]{1,40}):$/u.exec(s);
  if (!m && SECTION_OF.has(squash(s)) && /^\p{L}+$/u.test(s)) m = [s, s] as unknown as RegExpExecArray;
  return m ? m[1]!.replace(/:$/, '').trim() : null;
}

export function parseSheet(text: string): SheetSection[] {
  const out: SheetSection[] = [];
  let cur: SheetSection = { title: 'Vitals', key: 'Vitals', implicit: true, locked: false, lines: [] };
  out.push(cur);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const h = headingOf(line);
    if (h !== null) {
      const key = sectionKey(h);
      const known = out.find((s) => s.key === key);
      if (known && (key !== 'Vitals' || !known.implicit || known.lines.length > 0)) {
        cur = known;
      } else if (known) {
        cur = known;
        cur.implicit = false;
        cur.title = h;
      } else {
        cur = { title: h, key, implicit: false, locked: false, lines: [] };
        out.push(cur);
      }
      if (/^\s*!/.test(raw)) cur.locked = true;
      continue;
    }
    cur.lines.push(line);
  }
  return out;
}

export function printSheet(sections: readonly SheetSection[]): string {
  return sections
    .filter((s) => s.lines.length > 0 || !s.implicit)
    .map((s) => [...(s.implicit ? [] : [`${s.locked ? '! ' : ''}${s.title}:`]), ...s.lines].join('\n'))
    .join('\n');
}

export const isLineLocked = (line: string): boolean => /^!\s*/.test(line);

const re = (s: string) => new RegExp(s, 'u');
const RANK = /\s+(?:lv\.?|lvl\.?|level|rank|rango|nivel|nv\.?)\s*[\p{L}\d]{1,4}$/iu;

/** Canonical comparison key for a sheet line (ACT-17). */
export function labelOf(line: string): string {
  let s = line
    .replace(/^!\s*/, '')
    .replace(/^[-*•+]\s+/, '')
    .replace(/\*\*|__/g, '')
    .replace(/^\[[^\]]{1,24}\]\s+/, '')
    .trim();
  const key = /^([^:]{1,60}?)\s*:\s+(.+)$/u.exec(s);
  if (key) s = key[1]!;
  else {
    s = s.replace(/\s+[-–—]\s+.+$/u, '');
    s = s.replace(/\s*\([^)]*\)\s*$/u, '').replace(/^(\d{1,6})\s?[x×]\s+/u, '').replace(/\s+[x×]\s?\d{1,6}$/u, '');
    s = s.replace(re(`\\s+${NUM_RE_SRC}(?:\\s*/\\s*${NUM_RE_SRC})?${UNIT_RE_SRC}$`), '');
  }
  return fold(s.replace(/\s*\([^)]*\)\s*$/u, '').replace(RANK, '').replace(/[.,;]+$/, ''));
}

export function valueOf(line: string): string {
  const m = /^!?\s*([^:]{1,60}?)\s*:\s+(.+)$/u.exec(line);
  return m ? labelOf(m[2]!) : '';
}

const TRAILING_QTY_RE = /(^|\s|\()([x×]\s?)(\d{1,6})(?=\)?(?:\s+[-–—(]|$))/u;
const LEADING_QTY_RE = /^((?:[-*•]\s+)?)(\d{1,6})(\s?[x×]\s)/u;

export function qtyOf(line: string): number | null {
  const m = /(?:\s|\()[x×]\s?(\d{1,6})\)?(?:\s+[-–—(]|$)/u.exec(line) ?? /^(?:[-*•]\s+)?(\d{1,6})\s?[x×]\s/u.exec(line);
  return m ? Number(m[1]) : null;
}

/** Replaces the matched quantity token in an inventory line using the exact anchored branch that matched. */
export function replaceQty(line: string, nextQty: number): string {
  if (TRAILING_QTY_RE.test(line)) return line.replace(TRAILING_QTY_RE, `$1$2${nextQty}`);
  if (LEADING_QTY_RE.test(line)) return line.replace(LEADING_QTY_RE, `$1${nextQty}$3`);
  return line;
}

/** Inserts ` x<n>` before any trailing ` - note` or ` (to sell)` suffix so R.item grammar stays valid. */
function appendQtyToUnnumbered(line: string, qty: number): string {
  const suffix = /(\s+[-–—]\s+.+|\s*\((?:to sell|for sale)\)\s*)$/iu.exec(line);
  if (suffix && suffix.index > 0) {
    return `${line.slice(0, suffix.index).trimEnd()} x${qty}${suffix[0]}`;
  }
  return `${line.trimEnd()} x${qty}`;
}

interface AmountInfo {
  n: number;
  signed?: boolean;
  gauge?: boolean;
  put: (n: number) => string;
}

function amountOf(line: string): AmountInfo | null {
  const q = qtyOf(line);
  if (q !== null) {
    return {
      n: q,
      put: (n) => replaceQty(line, n),
    };
  }
  const m = re(`^(!?\\s*[^\\d]{1,60}?\\s*:?\\s+)(${NUM_RE_SRC})((?:\\s*/\\s*${NUM_RE_SRC})?${UNIT_RE_SRC}(?:\\s*\\(.*\\))?)$`).exec(line);
  if (!m || Number.isNaN(toNumber(m[2]!))) return null;
  return {
    n: toNumber(m[2]!),
    signed: /^[+\-−]/.test(m[2]!),
    gauge: /\//.test(m[3]!),
    put: (n) => `${m[1]}${n}${m[3]}`,
  };
}

function describes(line: string): string {
  const s = line.replace(/^!\s*/, '');
  const k = /^[^:]{1,60}?\s*(:\s+.+)$/u.exec(s);
  if (k) return k[1]!;
  const n = /(\s+[-–—]\s+.+)$/u.exec(s);
  return n ? n[1]! : '';
}

function keepDescription(old: string, next: string): string {
  const key = /^!?\s*[^:]{1,60}?(\s*:\s+.+)$/u.exec(old);
  return next + (key ? key[1]! : describes(old));
}

const VITAL_RE = /^(hp|pv|vida|salud|health|mp|pm|mana|energia|energy|stamina|aguante|resistencia|xp|exp|experiencia|nivel|level|lv|escudo|shield|sp|cordura|sanity)$/;
const COINS_RE = /^(gold|oro|silver|plata|copper|cobre|coins|monedas|credits|creditos|money|dinero|euros|dolares|dollars|gems|gemas)$/;
const SLOT_RE = /^(weapon|arma|off hand|mano izquierda|mano derecha|head|cabeza|body|cuerpo|torso|chest|pecho|legs|piernas|hands|manos|feet|pies|neck|cuello|ring|anillo|dedo|back|espalda|shield|escudo|armor|armour|armadura|accessory|accesorio)( \d)?$/;

export function homeOf(line: string): string {
  const l = labelOf(line);
  if (/^!?\s*[^:]{1,60}?\s*:\s+/.test(line) && SLOT_RE.test(l)) return 'Equipment';
  if (VITAL_RE.test(l)) return 'Vitals';
  if (COINS_RE.test(l)) return 'Money';
  const s = parseLine(line.replace(/^!\s*/, ''), 'stats');
  if (s.kind === 'gauge') return 'Vitals';
  if (s.kind === 'stat') return 'Attributes';
  if (s.kind === 'item') return 'Inventory';
  return 'Notes';
}

export interface SheetOp {
  op: 'set' | 'add' | 'remove';
  section: string | null;
  line: string;
}

export interface ParsedSheetBlock {
  name: string;
  isNew: boolean;
  ops: SheetOp[];
  body: string[];
}

function newValue(line: string): string {
  const s = parseLine(line.replace(/^!\s*/, ''), 'stats');
  if (s.kind === 'change') {
    const sep = /^!?\s*[^:]{1,60}:/.test(line) ? ': ' : ' ';
    return `${s.label}${sep}${s.to}${s.max ? `/${s.max}` : ''}${s.unit ? ` ${s.unit}` : ''}`;
  }
  if (s.kind === 'textChange' && s.label) return `${s.label}: ${s.to}`;
  return line;
}

function splitSection(s: string): { section: string | null; rest: string } {
  const m = /^([^:]{1,40}):\s+(.+)$/u.exec(s);
  if (m && SECTION_OF.has(squash(m[1]!))) return { section: m[1]!, rest: m[2]! };
  return { section: null, rest: s };
}

const PLAYER_NAME_RE = /^(the )?(protagonist|protagonista|you|tu|player|user|jugador|jugadora)$/;

export function findSheetByName<T extends Pick<TextSheet, 'name' | 'aliases' | 'isProtagonist'>>(
  sheets: readonly T[],
  name: string,
): T | null {
  const by = (n: string) => sheets.find((s) => fold(s.name) === n || (s.aliases ?? []).some((a) => fold(a) === n)) ?? null;
  const n = fold(name);
  return by(n)
    ?? by(n.replace(/\s*\([^)]*\)\s*$/, ''))
    ?? (PLAYER_NAME_RE.test(n) ? sheets.find((s) => s.isProtagonist) ?? null : null);
}

/** Splits the Sheet AI response into per-character operations and rejections. */
export function readSheetUpdate(
  answer: string,
  sheets: readonly Pick<TextSheet, 'name' | 'aliases' | 'isProtagonist'>[],
): { blocks: ParsedSheetBlock[]; rejected: Array<{ line: string; why: string }> } {
  const text = answer.replace(/^```\w*\s*$/gm, '').trim();
  const out: { blocks: ParsedSheetBlock[]; rejected: Array<{ line: string; why: string }> } = { blocks: [], rejected: [] };
  if (!text || /^no changes\.?$/i.test(text.replace(/\*/g, ''))) return out;
  const current = (): ParsedSheetBlock | null => out.blocks[out.blocks.length - 1] ?? null;
  let section: string | null = null;
  const open = (name: string, isNew: boolean): ParsedSheetBlock => {
    const next: ParsedSheetBlock = { name, isNew, ops: [], body: [] };
    out.blocks.push(next);
    section = null;
    return next;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const h = /^#{1,6}\s+(.+?)\s*$/u.exec(line);
    if (h) {
      const isNew = /\((?:new|nuevo|nueva)\)\s*$/i.test(h[1]!);
      const name = h[1]!.replace(/\((?:new|nuevo|nueva)\)\s*$/i, '').replace(/[*:]+$/, '').replace(/^\*+/, '').trim();
      const isSheet = isNew || !!findSheetByName(sheets, name);
      const currentBlock = current();
      if (!isSheet && currentBlock && SECTION_OF.has(squash(name))) {
        section = name;
        currentBlock.body.push(`${name}:`);
        continue;
      }
      open(name, isNew);
      continue;
    }
    if (/^no changes\.?$/i.test(line)) continue;
    // Skip conversational lead-in before the first heading or operation when a single sheet is present
    let active: ParsedSheetBlock | null = current();
    if (!active) {
      if (sheets.length === 1) {
        if (/^(?:here are|changes|updated|sheet|cambios|actualizaciones)[^:]*:$/i.test(line)) continue;
        active = open(sheets[0]!.name, false);
      } else {
        if (/^(?:here are|changes|updated|sheet|cambios|actualizaciones)[^:]*:$/i.test(line)) continue;
        out.rejected.push({ line, why: 'no character' });
        continue;
      }
    }
    const head = /^(?:[+\-−•]|\*(?!\*))/.test(line) ? null : headingOf(line);
    if (head !== null) {
      // Ignore prose lead-in lines like "Here are the changes:"
      if (/^(?:here are|changes|updated|cambios|actualizaciones)/i.test(head)) continue;
      section = head;
      active.body.push(`${head}:`);
      continue;
    }
    active.body.push(line);
    if (line.length > MAX_UPDATE_LINE_CHARS) {
      out.rejected.push({ line, why: 'too long' });
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^\+\s*(.+)$/u.exec(line))) {
      const s = splitSection(m[1]!);
      active.ops.push({ op: 'add', section: s.section ?? section, line: s.rest });
    } else if ((m = /^[-−–]\s+(.+)$/u.exec(line))) {
      const s = splitSection(m[1]!);
      active.ops.push({ op: 'remove', section: s.section ?? section, line: s.rest });
    } else {
      active.ops.push({ op: 'set', section, line: newValue(line) });
    }
  }
  return out;
}

export interface OpLogEntry {
  result: SheetChangeLog['result'];
  before?: string;
  after?: string;
  section?: string;
  why?: string;
}

/** Applies operations to one text sheet. Locked lines (`!`) never change (ACT-16..25). */
export function applySheetOps(text: string, ops: readonly SheetOp[]): { text: string; log: OpLogEntry[] } {
  const sections = parseSheet(text);
  const log: OpLogEntry[] = [];

  type Hit = { s: SheetSection; i: number; l: string };
  const find = (line: string, wanted: string | null, strict = false): Hit | 'many' | null => {
    const label = labelOf(line);
    const scope = wanted ? sections.filter((s) => s.key === sectionKey(wanted)) : sections;
    const hits = (by: (l: string, s: SheetSection) => boolean): Hit[] =>
      scope.flatMap((s) => s.lines.map((l, i) => ({ s, i, l })).filter((x) => by(x.l, x.s)));
    let found = hits((l) => labelOf(l) === label);
    if (!found.length) found = hits((l, s) => s.key === 'Equipment' && valueOf(l) === label);
    if (!found.length && wanted) return strict ? null : find(line, null, false);
    if (found.length > 1) {
      const kind = parseLine(line, 'stats').kind;
      const same = found.filter((x) => parseLine(x.l.replace(/^!\s*/, ''), 'stats').kind === kind);
      if (same.length === 1) found = same;
    }
    return found.length === 1 ? found[0]! : found.length ? 'many' : null;
  };

  const drop = (hit: Hit) => { hit.s.lines.splice(hit.i, 1); };
  const inv = (): SheetSection => {
    let x = sections.find((y) => y.key === 'Inventory');
    if (!x) {
      x = { title: 'Inventory', key: 'Inventory', implicit: false, locked: false, lines: [] };
      sections.push(x);
    }
    return x;
  };

  const spoken = new Set(ops.filter((o) => o.section === null || sectionKey(o.section) !== 'Equipment').map((o) => labelOf(o.line)));

  const wear = (item: string, replaced: string | null): string => {
    let full = item;
    const box = sections.find((x) => x.key === 'Inventory');
    const i = box && item ? box.lines.findIndex((l) => labelOf(l) === labelOf(item)) : -1;
    if (i >= 0 && box) {
      const l = box.lines[i]!;
      const q = qtyOf(l) ?? 1;
      if (!/^\[|\s[-–—]\s/.test(item)) {
        full = l
          .replace(/^!\s*/, '')
          .replace(/^[-*•]\s+/, '')
          .replace(/^\d{1,6}\s?[x×]\s+/u, '')
          .replace(/\s*(?:\([x×]\s?\d{1,6}\)|[x×]\s?\d{1,6})(?=\s|$)/u, '')
          .replace(/\s*\((?:to sell|for sale)\)/i, '')
          .trim();
      }
      if (!spoken.has(labelOf(item)) && !isLineLocked(l)) {
        if (q > 1) box.lines[i] = replaceQty(l, q - 1);
        else box.lines.splice(i, 1);
        log.push({ result: 'moved', before: l, after: 'Equipment' });
      }
    }
    if (
      replaced
      && labelOf(replaced) !== labelOf(item ?? '')
      && !spoken.has(labelOf(replaced))
      && !/^(none|nada|ninguno|ninguna|empty|-)$/i.test(replaced.trim())
    ) {
      inv().lines.push(replaced);
      log.push({ result: 'moved', before: replaced, after: 'Inventory' });
    }
    return full;
  };

  const slotOf = (l: string) => {
    const m = /^!?\s*([^:]{1,60}?)\s*:\s+(.+)$/u.exec(l);
    return m ? { slot: m[1]!, item: m[2]! } : { slot: '', item: l.replace(/^!\s*/, '') };
  };

  // Values first, then removals, then additions (ACT-18).
  const ORDER: Record<SheetOp['op'], number> = { set: 0, remove: 1, add: 2 };
  for (const o of [...ops].sort((a, b) => ORDER[a.op] - ORDER[b.op])) {
    const rawLine = o.line.trim().replace(/^!\s*/, '');
    const line = o.op === 'set' ? newValue(rawLine) : rawLine;
    const hit = find(line, o.section, o.op === 'add');
    if (hit === 'many') {
      log.push({ result: 'not applied', why: 'several lines match', after: line });
      continue;
    }
    if (hit && (isLineLocked(hit.l) || hit.s.locked)) {
      log.push({ result: 'locked', before: hit.l, section: hit.s.title });
      continue;
    }
    if (hit && hit.s.key !== 'Equipment') {
      // Inside Inventory, quantities are strictly xN / Nx tokens — never numbers inside descriptions like `- restores 25 HP`.
      const isInv = hit.s.key === 'Inventory';
      const invQty = isInv ? qtyOf(hit.l) : null;
      const saidQty = isInv ? qtyOf(line) : null;
      const had: AmountInfo | null = isInv
        ? (invQty !== null ? { n: invQty, put: (v: number) => replaceQty(hit.l, v) } : null)
        : amountOf(hit.l);
      const said: AmountInfo | null = isInv
        ? (saidQty !== null ? { n: saidQty, put: (v: number) => replaceQty(line, v) } : null)
        : amountOf(line);
      let n: number | null = null;
      if (had && said && !had.signed) {
        if (o.op === 'remove') {
          if (said.n > 0 && said.n < had.n) n = had.n - said.n;
        } else if (said.signed && !said.gauge) {
          n = had.n + said.n;
        } else if (o.op === 'add' && !said.gauge && said.n > 0) {
          n = had.n + said.n;
        }
      }
      if (n !== null) {
        const next = had!.put(Math.max(0, Number(n.toFixed(4))));
        hit.s.lines[hit.i] = next;
        log.push({ result: 'changed', before: hit.l, after: next });
        continue;
      }
      // Adding an inventory item onto an existing stack or unnumbered single item (`+ Health potion` or `+ Health potion x2`).
      if (o.op === 'add' && hit.s.key === 'Inventory' && (said === null || (!had && said.n > 0 && !said.gauge))) {
        const delta = said && !said.gauge && said.n > 0 ? said.n : 1;
        const next = had ? had.put(had.n + delta) : appendQtyToUnnumbered(hit.l, 1 + delta);
        hit.s.lines[hit.i] = next;
        log.push({ result: 'changed', before: hit.l, after: next });
        continue;
      }
    }
    if (o.op === 'remove' || (hit && qtyOf(line) === 0)) {
      if (!hit) {
        log.push({ result: 'nothing to remove', before: line });
        continue;
      }
      drop(hit);
      log.push({ result: 'removed', before: hit.l, section: hit.s.title });
      continue;
    }
    if (hit) {
      let next = line;
      const old = hit.l;
      if (hit.s.key === 'Equipment') {
        if (labelOf(old) !== labelOf(line)) {
          log.push({ result: 'unchanged', before: old });
          continue;
        }
        const was = slotOf(old);
        const now = slotOf(line);
        if (now.slot && labelOf(was.item) !== labelOf(now.item)) {
          const item = wear(now.item, was.item);
          const at = hit.s.lines.indexOf(old);
          hit.s.lines[at] = `${was.slot}: ${item}`;
          log.push({ result: 'changed', before: old, after: hit.s.lines[at] });
          continue;
        }
        if (!/^\[|\s[-–—]\s|\(/.test(now.item)) {
          log.push({ result: 'unchanged', before: old });
          continue;
        }
      }
      if (!describes(next) && describes(old) && parseLine(old, 'stats').kind !== 'gauge') next = keepDescription(old, next);
      if (/^\[[^\]]+\]\s/.test(old) && !/^\[[^\]]+\]\s/.test(next)) next = `${/^\[[^\]]+\]/.exec(old)![0]} ${next}`;
      if (next === old) {
        log.push({ result: 'unchanged', before: old });
        continue;
      }
      hit.s.lines[hit.i] = next;
      log.push({ result: 'changed', before: old, after: next });
      continue;
    }
    if (qtyOf(line) === 0) {
      log.push({ result: 'nothing to remove', before: line });
      continue;
    }
    const where = o.section ?? homeOf(line);
    const key = sectionKey(where);
    let s = sections.find((x) => x.key === key);
    if (s?.locked) {
      log.push({ result: 'locked', after: line });
      continue;
    }
    if (!s) {
      s = { title: where, key, implicit: false, locked: false, lines: [] };
      sections.push(s);
    }
    let put = line;
    if (s.key === 'Equipment') {
      const now = slotOf(line);
      const item = wear(now.item, null);
      put = now.slot ? `${now.slot}: ${item}` : item;
    }
    s.lines.push(put);
    log.push({ result: 'added', after: put, section: s.title });
  }
  return { text: printSheet(sections), log };
}

const countSheetLines = (text: string): number => parseSheet(text).reduce((n, s) => n + s.lines.length, 0);

export interface ApplyUpdateResult {
  status: 'updated' | 'no_changes' | 'review' | 'failed';
  why?: string;
  sheets: TextSheet[];
  proposed: TextSheet[];
  changes: SheetChangeLog[];
  rejected: Array<{ line: string; why: string }>;
}

/** Applies a full Sheet AI response over all story sheets (ACT-16..27). Pure — caller persists. */
export function applySheetUpdate(
  answer: string,
  sheets: readonly TextSheet[],
  opts: {
    maxNew?: number;
    cutOff?: boolean;
    excluded?: readonly string[];
    cast?: readonly Character[];
    protagonistOnlyNew?: boolean;
    turnId?: string;
    now?: number;
  } = {},
): ApplyUpdateResult {
  const maxNew = opts.maxNew ?? 3;
  const now = opts.now ?? Date.now();
  const base = sheets.map((s) => ({ ...s, aliases: [...s.aliases] }));
  if (opts.cutOff) return { status: 'failed', why: 'cut off', sheets: base, proposed: base, changes: [], rejected: [] };
  const { blocks, rejected } = readSheetUpdate(answer, base);
  if (!blocks.length && !rejected.length) return { status: 'no_changes', sheets: base, proposed: base, changes: [], rejected };

  const next = base.map((s) => ({ ...s, aliases: [...s.aliases] }));
  const changes: SheetChangeLog[] = [];
  const excludedSet = new Set((opts.excluded ?? []).map((x) => fold(x)));
  let created = 0;
  let review = false;

  for (const b of blocks) {
    const matched = findSheetByName(next, b.name);
    const at = matched ? next.indexOf(matched) : -1;
    if (at < 0) {
      const enough = b.body.filter((l) => headingOf(l) === null).length >= 3;
      if (!b.isNew && !enough) {
        rejected.push(...b.ops.map((o) => ({ line: o.line, why: 'unknown character' })));
        continue;
      }
      const castMatch = (opts.cast ?? []).find((c) => fold(c.name) === fold(b.name));
      const isHero = castMatch?.isPlayer === true || (!next.some((s) => s.isProtagonist) && (PLAYER_NAME_RE.test(fold(b.name)) || (opts.cast?.find((c) => c.isPlayer) ? fold(opts.cast.find((c) => c.isPlayer)!.name) === fold(b.name) : false)));
      if (opts.protagonistOnlyNew && !isHero) {
        rejected.push({ line: b.name, why: 'other character sheets disabled' });
        continue;
      }
      if (!isHero && (excludedSet.has(fold(b.name)) || (castMatch && excludedSet.has(fold(castMatch.id))))) {
        rejected.push({ line: b.name, why: 'character opted out of sheets' });
        continue;
      }
      if (created >= maxNew) {
        rejected.push({ line: b.name, why: 'too many new sheets' });
        continue;
      }
      created++;
      const expandBody = (lines: readonly string[]) => lines.flatMap((l) => {
        if (/^\+\s*/.test(l)) {
          const stripped = l.replace(/^\+\s*/, '');
          const s = splitSection(stripped);
          if (s.section) return [`${s.section}:`, s.rest];
          return [stripped];
        }
        return [l];
      }).join('\n');
      const text = printSheet(parseSheet(expandBody(b.body)));
      const createdSheet: TextSheet = {
        id: newId('sh'),
        name: castMatch?.name || b.name,
        aliases: [],
        castId: castMatch?.id ?? null,
        ...(isHero ? { isProtagonist: true } : {}),
        text,
        status: 'active',
        send: 'auto',
        aiUpdates: true,
        origin: 'ai',
        firstReadDone: true,
        updatedAt: now,
      };
      next.push(createdSheet);
      changes.push({ id: newId('sc'), at: now, turnId: opts.turnId, sheetId: createdSheet.id, sheetName: createdSheet.name, by: 'ai', result: 'created', after: text });
      continue;
    }

    const cur = next[at]!;
    if (!cur.aiUpdates || cur.status === 'archived') {
      rejected.push({ line: b.name, why: 'sheet updates off or archived' });
      continue;
    }
    const had = countSheetLines(cur.text);
    // Filling an empty sheet (FIC-17): treat body as full initial sheet if it was empty
    if (!cur.text.trim() && b.body.length > 0) {
      const expanded = b.body.flatMap((l) => {
        if (/^\+\s*/.test(l)) {
          const stripped = l.replace(/^\+\s*/, '');
          const s = splitSection(stripped);
          if (s.section) return [`${s.section}:`, s.rest];
          return [stripped];
        }
        return [l];
      }).join('\n');
      const text = printSheet(parseSheet(expanded));
      next[at] = { ...cur, text, firstReadDone: true, updatedAt: now };
      changes.push({ id: newId('sc'), at: now, turnId: opts.turnId, sheetId: cur.id, sheetName: cur.name, by: 'ai', result: 'created', after: text });
      continue;
    }
    const { text, log } = applySheetOps(cur.text, b.ops);
    const lost = log.filter((l) => l.result === 'removed').length;
    if (had >= 6 && lost > had / 2) review = true;
    next[at] = { ...cur, text, firstReadDone: true, updatedAt: now };
    for (const l of log) {
      changes.push({
        id: newId('sc'),
        at: now,
        turnId: opts.turnId,
        sheetId: cur.id,
        sheetName: cur.name,
        by: 'ai',
        result: l.result,
        ...(l.before !== undefined ? { before: l.before } : {}),
        ...(l.after !== undefined ? { after: l.after } : {}),
        ...(l.section ? { section: l.section } : {}),
        ...(l.why ? { why: l.why } : {}),
      });
    }
  }

  const real = changes.filter((c) => ['added', 'changed', 'removed', 'created'].includes(c.result));
  const lost = !real.length && rejected.some((r) => !['unknown character', 'too many new sheets', 'other character sheets disabled', 'character opted out of sheets', 'sheet updates off or archived'].includes(r.why));
  return {
    status: review ? 'review' : real.length ? 'updated' : lost ? 'failed' : 'no_changes',
    sheets: review ? base : next,
    proposed: next,
    changes,
    rejected,
  };
}

/**
 * ACT-27: If the user edited any line by hand while Sheet AI was running, preserve the user's edited line
 * instead of clobbering it with the AI's update computed against the older snapshot.
 */
export function mergeManualEdits(
  startedSheets: readonly TextSheet[],
  currentSheets: readonly TextSheet[],
  aiResultSheets: readonly TextSheet[],
): TextSheet[] {
  const startById = new Map(startedSheets.map((s) => [s.id, s]));
  const curById = new Map(currentSheets.map((s) => [s.id, s]));
  const merged: TextSheet[] = [];
  const seen = new Set<string>();

  for (const aiSheet of aiResultSheets) {
    seen.add(aiSheet.id);
    const cur = curById.get(aiSheet.id);
    const started = startById.get(aiSheet.id);
    // User deleted this sheet while Sheet AI was running: never resurrect it.
    if (started && !cur) continue;
    // Brand-new sheet created by AI (was not in started): keep it.
    if (!cur || !started) {
      merged.push(aiSheet);
      continue;
    }
    // User didn't edit text, but may have edited metadata (name/aliases/send/status/aiUpdates): keep `cur`'s metadata.
    if (cur.text === started.text) {
      merged.push({ ...cur, text: aiSheet.text, firstReadDone: aiSheet.firstReadDone || cur.firstReadDone, updatedAt: Math.max(cur.updatedAt, aiSheet.updatedAt) });
      continue;
    }
    // User edited cur.text while AI was running: keep user-edited lines and respect user-deleted lines unless AI explicitly updated them.
    const startLines = new Map<string, string>();
    for (const sec of parseSheet(started.text)) for (const l of sec.lines) startLines.set(`${sec.key}:${labelOf(l)}`, l);
    const curLines = new Map<string, { sec: SheetSection; line: string }>();
    for (const sec of parseSheet(cur.text)) for (const l of sec.lines) curLines.set(`${sec.key}:${labelOf(l)}`, { sec, line: l });

    const aiSections = parseSheet(aiSheet.text);
    // Respect lines the user deleted during the run (unless AI explicitly changed the line's value).
    for (const [k, startLine] of startLines) {
      if (curLines.has(k)) continue;
      const colon = k.indexOf(':');
      const secKey = k.slice(0, colon);
      const lbl = k.slice(colon + 1);
      const targetSec = aiSections.find((s) => s.key === secKey);
      if (!targetSec) continue;
      const idx = targetSec.lines.findIndex((l) => labelOf(l) === lbl && l === startLine);
      if (idx >= 0) targetSec.lines.splice(idx, 1);
    }
    for (const [k, { sec: curSec, line: curLine }] of curLines) {
      if (startLines.get(k) === curLine) continue; // untouched by user
      const targetSec = aiSections.find((s) => s.key === curSec.key) ?? (() => {
        const created: SheetSection = { title: curSec.title, key: curSec.key, implicit: curSec.implicit, locked: curSec.locked, lines: [] };
        aiSections.push(created);
        return created;
      })();
      const idx = targetSec.lines.findIndex((l) => labelOf(l) === labelOf(curLine));
      if (idx >= 0) targetSec.lines[idx] = curLine;
      else targetSec.lines.push(curLine);
    }
    merged.push({ ...cur, text: printSheet(aiSections), firstReadDone: aiSheet.firstReadDone || cur.firstReadDone, updatedAt: Math.max(cur.updatedAt, aiSheet.updatedAt) });
  }
  // Keep any sheets created by the user in the meantime
  for (const cur of currentSheets) {
    if (!seen.has(cur.id)) merged.push(cur);
  }
  return merged;
}

/** Match keys for a sheet/character: full name, aliases, and unambiguous first name (FIC-16). */
export function sheetMentionKeys(sheet: Pick<TextSheet, 'name' | 'aliases'>, allNames: readonly string[]): string[] {
  const keys = [sheet.name.trim(), ...(sheet.aliases ?? []).map((a) => a.trim())].filter(Boolean);
  const first = sheet.name.trim().split(/\s+/)[0];
  if (first && first.length >= 2) {
    const shared = allNames.filter((n) => fold(n.trim().split(/\s+/)[0] ?? '') === fold(first)).length > 1;
    if (!shared && !keys.some((k) => fold(k) === fold(first))) keys.push(first);
  }
  return keys;
}

export function isSheetMentioned(sheet: Pick<TextSheet, 'name' | 'aliases'>, allNames: readonly string[], text: string): boolean {
  if (!text.trim()) return false;
  const keywords = sheetMentionKeys(sheet, allNames);
  return firstMention({ keywords }, text) >= 0;
}

/** Shared visible cues for narration, Sheet AI and the protagonist coach. Never look at private plans here. */
export function castTriggers(story: Story) {
  const names = story.cast.map((c) => c.name);
  const aliases = new Map<string, string[]>();
  if (story.sheets?.settings.enabled) {
    for (const sheet of story.sheets.list) if (sheet.castId && sheet.status !== 'archived') aliases.set(sheet.castId, sheet.aliases);
  }
  const dynamic = story.packs?.dynamicCast;
  return story.cast.map((character) => {
    const ctx = dynamic ? character.context : undefined;
    const alsoCalled = [...(ctx?.aliases ?? []), ...(aliases.get(character.id) ?? [])];
    const keys = dynamic && story.dynamicCast?.matchNames === false
      ? [] : sheetMentionKeys({ name: character.name, aliases: alsoCalled }, names);
    if (ctx?.keywords) keys.push(...ctx.keywords);
    return { character, keys, negative: ctx?.negativeKeywords };
  });
}

export function mentionedCast(story: Story, text: string): Set<string> {
  const find = mentionFinder(text);
  const ids = new Set<string>();
  for (const { character, keys, negative } of castTriggers(story)) {
    const mode = profileMode(character);
    if (mode === 'dormant' || (mode === 'manual' && !character.context?.manualActive)) continue;
    if (find(keys) >= 0 && find(negative) < 0) ids.add(character.id);
  }
  return ids;
}

export function sheetTriggered(sheet: TextSheet, names: readonly string[], text: string, linked?: ReadonlySet<string>): boolean {
  return !blocked(sheet.context, text) && (
    !!sheet.castId && !!linked?.has(sheet.castId) || isSheetMentioned(sheet, names, text) || !!sheet.context && matchesTrigger(sheet.context, text)
  );
}

/** Both character panels group sheets by visible mentions, not by possible future arrivals. */
export function sceneRoster(story: Story): TextSheet[] {
  const list = story.sheets?.list ?? [];
  const names = [...new Set([...story.cast.map((c) => c.name), ...list.map((s) => s.name)])];
  const hidden = new Set(story.cast.filter((c) => profileMode(c) === 'dormant').map((c) => c.id));
  const recent = story.turns.slice(-20).map((t) => visibleTurnText(t));
  const linked = story.packs?.dynamicCast ? mentionedCast(story, recent.slice(-2).join('\n')) : undefined;
  return list.filter((s) => {
    if (s.status !== 'active' || (s.castId && hidden.has(s.castId))) return false;
    if (s.isProtagonist || s.send === 'always') return true;
    const lookback = s.context?.keepTurns ?? 2;
    return sheetTriggered(s, names, lookback ? recent.slice(-lookback).join('\n') : '', linked);
  });
}

const contextLabel = (line: string) => labelOf(line.trim().replace(/:$/, '').replace(/:(?=\S)/, ': '));

export function sheetRuleKey(section: string, field = ''): string {
  return `${sectionKey(headingOf(section) ?? section.trim())}\n${contextLabel(field)}`;
}

/** Select lines for a model without modifying the stored sheet. A line override beats its section. */
export function sheetContextText(sheet: Pick<TextSheet, 'text' | 'context'>, active: boolean, scan: string): string {
  const rules = sheet.context?.rules;
  if (!rules?.length) return active ? sheet.text.trim() : '';
  const byTarget = new Map(rules.filter((r) => r.section.trim()).map((r) => [sheetRuleKey(r.section, r.field), includeField(r, active, scan)]));
  const visible: SheetSection[] = [];
  for (const section of parseSheet(sheet.text)) {
    const sectionId = `${section.key}\n`;
    const fallback = byTarget.get(sectionId);
    const lines = section.lines.filter((line) => byTarget.get(sectionId + contextLabel(line)) ?? fallback ?? active);
    if (lines.length) visible.push({ ...section, lines });
  }
  return printSheet(visible);
}

/** FIC-16: Activates `waiting` sheets whose character appears in `scanText`. Zero AI calls. */
export function wakeWaitingSheets(
  sheets: readonly TextSheet[], allNames: readonly string[], scanText: string,
  story?: Story, present?: ReadonlySet<string> | null,
): { sheets: TextSheet[]; woken: string[] } {
  if (!scanText.trim() && !present?.size) return { sheets: [...sheets], woken: [] };
  const linked = story?.packs?.dynamicCast ? mentionedCast(story, scanText) : undefined;
  const hidden = new Set(story?.cast.filter((c) => profileMode(c) === 'dormant').map((c) => c.id));
  const woken: string[] = [];
  const next = sheets.map((s) => {
    if (s.status !== 'waiting' || (s.castId && hidden.has(s.castId))) return s;
    if ((s.castId && present?.has(s.castId)) || sheetTriggered(s, allNames, scanText, linked)) {
      woken.push(s.id);
      return { ...s, status: 'active' as const };
    }
    return s;
  });
  return { sheets: next, woken };
}

/** Short rendering of a sheet when overflowing the 6,000-char budget: Vitals + Conditions only (FIC-27). */
export function shortSheetText(text: string): string {
  const secs = parseSheet(text).filter((s) => s.key === 'Vitals' || s.key === 'Conditions');
  return printSheet(secs);
}

export interface SceneSheetsSelection {
  text: string;
  included: string[];
  shortened: string[];
  omitted: string[];
  chars: number;
}

/** Current values only, filtered by sheet, section and field. Never replay these from historical turns. */
export function selectSceneSheets(story: Story, pendingInput: string, activeCast?: ReadonlySet<string>, history = story.turns): SceneSheetsSelection {
  const st = story.sheets;
  if (!st?.settings.enabled || !st.list.length) return { text: '', included: [], shortened: [], omitted: [], chars: 0 };

  const allNames = [...new Set([...story.cast.map((c) => c.name), ...st.list.map((s) => s.name)])];
  const recent = history.slice(-20).reverse().map((t) => mentionFinder(visibleTurnText(t)));
  const scan = `${pendingInput}\n${visibleProseOnly(history.at(-1)?.narration ?? '')}`;
  const hidden = new Set(story.cast.filter((c) => profileMode(c) === 'dormant').map((c) => c.id));
  const active = st.list.filter((s) => !(s.castId && hidden.has(s.castId)) && s.status !== 'archived' &&
    (s.status === 'active' || s.send === 'always' || sheetTriggered(s, allNames, pendingInput, activeCast)));
  const hero = active.find((s) => s.isProtagonist) ?? active.find((s) => s.castId && story.cast.find((c) => c.id === s.castId)?.isPlayer);

  const blocks: string[] = [];
  const included: string[] = [];

  const heroText = hero && hero.send !== 'never' ? sheetContextText(hero, true, scan) : '';
  if (hero && heroText) {
    const heroTitle = hero.name.trim() ? `${hero.name.trim()} (the protagonist)` : 'The protagonist';
    blocks.push(`### ${heroTitle}\n${heroText}`);
    included.push(hero.name || 'The protagonist');
  }

  // Others: Always first, then most recently mentioned in visible text (never hidden <notes>)
  const others = active.filter((s) => s !== hero && s.send !== 'never' && s.text.trim());
  const recencyRank = (s: TextSheet): number => {
    if (s.send === 'always') return -1;
    if (blocked(s.context, pendingInput)) return Infinity;
    if (sheetTriggered(s, allNames, pendingInput, activeCast)) return 0;
    const keys = [...sheetMentionKeys(s, allNames), ...(s.context?.keywords ?? [])];
    const index = recent.slice(0, s.context?.keepTurns ?? 2).findIndex((find) => find(keys) >= 0 && find(s.context?.negativeKeywords) < 0);
    return index < 0 ? Infinity : index + 1;
  };
  const candidates = others
    .map((s) => ({ s, rank: recencyRank(s) }))
    .sort((a, b) => a.rank - b.rank);

  for (const { s, rank } of candidates) {
    const text = sheetContextText(s, Number.isFinite(rank), scan);
    if (!text) continue;
    blocks.push(`### ${s.name}\n${text}`);
    included.push(s.name);
  }

  const text = blocks.join('\n\n');
  return { text, included, shortened: [], omitted: [], chars: text.length };
}

/** Undoes one SheetChangeLog entry if the target line hasn't changed again later (ACT-28, FIC-35). */
export function undoSheetChange(sheets: readonly TextSheet[], history: readonly SheetChangeLog[], changeId: string): { ok: true; sheets: TextSheet[]; history: SheetChangeLog[] } | { ok: false; reason: string } {
  const entry = history.find((c) => c.id === changeId);
  if (!entry || entry.undone) return { ok: false, reason: 'Change not found or already undone.' };
  const target = sheets.find((s) => s.id === entry.sheetId);
  if (!target) return { ok: false, reason: 'That sheet no longer exists.' };

  if (entry.result === 'created') {
    if (entry.after !== undefined && target.text !== entry.after) {
      return { ok: false, reason: 'This line changed again later.' };
    }
    return {
      ok: true,
      sheets: sheets.filter((s) => s.id !== entry.sheetId),
      history: history.map((c) => (c.id === changeId ? { ...c, undone: true } : c)),
    };
  }

  const secs = parseSheet(target.text);
  if (entry.result === 'changed' && entry.before !== undefined && entry.after !== undefined) {
    let found = false;
    for (const s of secs) {
      const idx = s.lines.indexOf(entry.after);
      if (idx >= 0) { s.lines[idx] = entry.before; found = true; break; }
    }
    if (!found) return { ok: false, reason: 'This line changed again later.' };
  } else if (entry.result === 'added' && entry.after !== undefined) {
    let found = false;
    for (const s of secs) {
      const idx = s.lines.indexOf(entry.after);
      if (idx >= 0) { s.lines.splice(idx, 1); found = true; break; }
    }
    if (!found) return { ok: false, reason: 'This line changed again later.' };
  } else if (entry.result === 'removed' && entry.before !== undefined) {
    const where = entry.section || homeOf(entry.before);
    const key = sectionKey(where);
    let sec = secs.find((s) => s.key === key);
    if (!sec) { sec = { title: where, key, implicit: false, locked: false, lines: [] }; secs.push(sec); }
    sec.lines.push(entry.before);
  } else {
    return { ok: false, reason: 'This change cannot be undone automatically.' };
  }

  const nextText = printSheet(secs);
  return {
    ok: true,
    sheets: sheets.map((s) => (s.id === target.id ? { ...s, text: nextText, updatedAt: Date.now() } : s)),
    history: history.map((c) => (c.id === changeId ? { ...c, undone: true } : c)),
  };
}

export function defaultSheetsSettings(enabled = false, endpoint?: string): TextSheetsSettings {
  return {
    enabled,
    updates: 'every',
    every: 3,
    model: initialPickerModel(endpoint),
    maxTokens: '',
    others: true,
    narrate: true,
  };
}

export function defaultStorySheets(enabled = false, endpoint?: string): StorySheets {
  return {
    settings: defaultSheetsSettings(enabled, endpoint),
    list: [],
    excluded: [],
    readToTurn: 0,
    history: [],
    pendingActions: [],
    manualFixes: [],
  };
}

// ---------- Legacy mechanics -> text sheets conversion (RET-8..16) ----------

const CURRENCY_LIKE = /^(gold|oro|silver|plata|copper|cobre|coins|monedas|credits|creditos|money|dinero|gems|gemas|dollars|euros)$/i;

function convertOneLegacySheet(sh: MechSheet, currency: string, extraSections: Array<{ title: string; lines: string[] }>): TextSheet {
  const vitals: string[] = [];
  const money: string[] = [];
  const attrs: string[] = [];
  const equip: string[] = [];
  const inv: string[] = [];
  const skills: string[] = [];
  const conds: string[] = [];
  const notes: string[] = [];

  for (const st of sh.stats) {
    if (typeof st.value === 'number' && typeof st.max === 'number' && st.max > 0) {
      vitals.push(`${st.name} ${st.value}/${st.max}`);
    } else if (VITAL_RE.test(fold(st.name))) {
      vitals.push(`${st.name} ${st.value}`);
    } else if (fold(st.name) === fold(currency) || CURRENCY_LIKE.test(st.name.trim())) {
      money.push(`${st.name} ${st.value}`);
    } else if (typeof st.value === 'number') {
      attrs.push(`${st.name} ${st.value}`);
    } else {
      attrs.push(`${st.name}: ${st.value}`);
    }
  }
  for (const it of sh.items) {
    const qty = it.qty > 1 ? ` x${it.qty}` : ' x1';
    const note = it.notes?.trim() ? ` - ${it.notes.trim()}` : '';
    const line = `${it.name}${qty}${note}`;
    if (it.equipped) equip.push(line);
    else inv.push(line);
  }
  for (const ab of sh.abilities) {
    const text = ab.text.replace(/\s+/g, ' ').trim();
    skills.push(text ? `${ab.name}: ${text}` : ab.name);
  }
  for (const c of sh.conditions) {
    conds.push(c.note?.trim() ? `${c.name} (${c.note.trim()})` : c.name);
  }
  if (sh.notes.trim()) {
    for (const line of sh.notes.split(/\r?\n/)) {
      const t = line.trim();
      if (t) notes.push(t);
    }
  }

  const sections: SheetSection[] = [];
  if (vitals.length) sections.push({ title: 'Vitals', key: 'Vitals', implicit: true, locked: false, lines: vitals });
  if (attrs.length) sections.push({ title: 'Attributes', key: 'Attributes', implicit: false, locked: false, lines: attrs });
  if (conds.length) sections.push({ title: 'Conditions', key: 'Conditions', implicit: false, locked: false, lines: conds });
  if (equip.length) sections.push({ title: 'Equipment', key: 'Equipment', implicit: false, locked: false, lines: equip });
  if (inv.length) sections.push({ title: 'Inventory', key: 'Inventory', implicit: false, locked: false, lines: inv });
  if (skills.length) sections.push({ title: 'Skills', key: 'Skills', implicit: false, locked: false, lines: skills });
  if (money.length) sections.push({ title: 'Money', key: 'Money', implicit: false, locked: false, lines: money });
  if (notes.length) sections.push({ title: 'Notes', key: 'Notes', implicit: false, locked: false, lines: notes });
  for (const extra of extraSections) {
    if (extra.lines.length) sections.push({ title: extra.title, key: sectionKey(extra.title), implicit: false, locked: false, lines: extra.lines });
  }

  return {
    id: sh.id,
    name: sh.name,
    aliases: [...sh.aliases],
    castId: sh.castId,
    ...(sh.kind === 'protagonist' ? { isProtagonist: true } : {}),
    text: printSheet(sections),
    // RET-8: absent becomes active (scene presence is now detected by name).
    status: sh.status === 'archived' ? 'archived' : 'active',
    send: 'auto',
    aiUpdates: true,
    origin: 'converted',
    firstReadDone: true,
    updatedAt: sh.updatedAt,
  };
}

function convertMechanicsSnapshot(m: Mechanics): TextSheet[] {
  const bySheet = new Map<string, Array<{ title: string; lines: string[] }>>();
  for (const st of m.customStores ?? []) {
    if (st.kind !== 'character_table' || !st.rows?.length) continue;
    const cols = st.columns ?? [];
    for (const row of st.rows) {
      if (!row.sheetId) continue;
      const keyCol = st.keyColumn ?? cols[0]?.name ?? 'Name';
      const keyVal = String(row.cells[keyCol] ?? row.id);
      const rest = cols.filter((c) => c.name !== keyCol).map((c) => `${c.name} ${row.cells[c.name] ?? ''}`).join(', ');
      const list = bySheet.get(row.sheetId) ?? [];
      let sec = list.find((x) => x.title === st.name);
      if (!sec) { sec = { title: st.name, lines: [] }; list.push(sec); }
      sec.lines.push(rest ? `${keyVal}: ${rest}` : keyVal);
      bySheet.set(row.sheetId, list);
    }
  }
  return m.sheets.map((sh) => convertOneLegacySheet(sh, m.settings.currency, bySheet.get(sh.id) ?? []));
}

/**
 * RET-8..16: Deterministic, idempotent conversion of legacy `story.mechanics` into `story.sheets`.
 * Original `story.mechanics` is preserved inertly (RET-13). Returns the same story reference when nothing needs converting.
 */
export function migrateLegacyMechanics(story: Story, endpoint?: string): Story {
  const m = story.mechanics;
  if (!m || story.sheets) return story;
  const hasAny = m.settings.enabled || m.sheets.length > 0 || (m.customStores?.length ?? 0) > 0 || (m.customFunctions?.length ?? 0) > 0 || !!m.journal || !!m.settings.rules.trim();
  if (!hasAny) return story;

  const extraBySheet = new Map<string, Array<{ title: string; lines: string[] }>>();
  const heroExtras: Array<{ title: string; lines: string[] }> = [];
  const addedCodex: CodexEntry[] = [...story.codex];

  // Journal -> protagonist Journal & Quests sections
  if (m.journal) {
    const jLines: string[] = [];
    if (m.journal.situation.trim()) jLines.push(m.journal.situation.trim());
    for (const o of m.journal.objectives) if (o.trim()) jLines.push(`- ${o.trim()}`);
    if (jLines.length) heroExtras.push({ title: 'Journal', lines: jLines });
    const qLines: string[] = [];
    for (const q of m.journal.quests) {
      if (q.status === 'done') qLines.push(`- [x] ${q.title}`);
      else if (q.status === 'failed') qLines.push(`${q.title} - failed`);
      else qLines.push(`- [ ] ${q.title}${q.progress?.trim() ? ` - ${q.progress.trim()}` : ''}`);
    }
    if (qLines.length) heroExtras.push({ title: 'Quests', lines: qLines });
  }

  // Custom stores
  for (const st of m.customStores ?? []) {
    if (st.kind === 'character_table') {
      const cols = st.columns ?? [];
      const keyCol = st.keyColumn ?? cols[0]?.name ?? 'Name';
      for (const row of st.rows ?? []) {
        if (!row.sheetId) continue;
        const keyVal = String(row.cells[keyCol] ?? row.id);
        const rest = cols.filter((c) => c.name !== keyCol).map((c) => `${c.name} ${row.cells[c.name] ?? ''}`).join(', ');
        const list = extraBySheet.get(row.sheetId) ?? [];
        let sec = list.find((x) => x.title === st.name);
        if (!sec) { sec = { title: st.name, lines: [] }; list.push(sec); }
        sec.lines.push(rest ? `${keyVal}: ${rest}` : keyVal);
        extraBySheet.set(row.sheetId, list);
      }
      continue;
    }
    const contentLines: string[] = st.kind === 'text'
      ? (st.text ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
      : (st.rows ?? []).map((row) => {
          const cols = st.columns ?? [];
          const keyCol = st.keyColumn ?? cols[0]?.name ?? 'Name';
          const keyVal = String(row.cells[keyCol] ?? row.id);
          const rest = cols.filter((c) => c.name !== keyCol).map((c) => `${c.name} ${row.cells[c.name] ?? ''}`).join(', ');
          return rest ? `${keyVal}: ${rest}` : keyVal;
        });
    const fullText = contentLines.join('\n');
    if (!fullText) continue;
    if (!st.includeInContext) {
      if (!addedCodex.some((e) => fold(e.title) === fold(st.name))) {
        addedCodex.push({
          id: newId('x'),
          slug: uniqueSlug(addedCodex, st.name),
          title: st.name,
          description: st.description || 'Converted table/note',
          content: fullText,
          category: 'record',
          writable: true,
          origin: 'author',
          pinned: false,
          revealed: true,
        });
      }
    } else if (fullText.length > 2000) {
      if (!addedCodex.some((e) => fold(e.title) === fold(st.name))) {
        addedCodex.push({
          id: newId('x'),
          slug: uniqueSlug(addedCodex, st.name),
          title: st.name,
          description: st.description || 'Converted table/note',
          content: fullText,
          category: 'record',
          writable: true,
          origin: 'author',
          pinned: false,
          revealed: true,
          keywords: [st.name],
        });
      }
    } else {
      heroExtras.push({ title: st.name, lines: contentLines });
    }
  }

  // Campaign rules -> pinned codex rule entry "Campaign rules"
  if (m.settings.rules.trim() && !addedCodex.some((e) => fold(e.title) === 'campaign rules')) {
    addedCodex.push({
      id: newId('x'),
      slug: uniqueSlug(addedCodex, 'Campaign rules'),
      title: 'Campaign rules',
      description: 'Converted from legacy campaign rules',
      content: m.settings.rules.trim(),
      category: 'rule',
      writable: true,
      origin: 'author',
      pinned: true,
      revealed: true,
    });
  }

  // Convert sheets (auto-linking castId by name when absent)
  const castByName = new Map(story.cast.map((c) => [fold(c.name), c.id]));
  const heroSheet = m.sheets.find((s) => s.kind === 'protagonist');
  const list: TextSheet[] = m.sheets.map((sh) => {
    const extras = [...(extraBySheet.get(sh.id) ?? []), ...(sh === heroSheet ? heroExtras : [])];
    const converted = convertOneLegacySheet(sh, m.settings.currency, extras);
    return converted.castId ? converted : { ...converted, castId: castByName.get(fold(sh.name)) ?? null };
  });
  if (!heroSheet && heroExtras.length) {
    const player = story.cast.find((c) => c.isPlayer);
    list.unshift({
      id: newId('sh'),
      name: player?.name || 'Protagonist',
      aliases: [],
      castId: player?.id ?? null,
      isProtagonist: true,
      text: printSheet(heroExtras.map((e) => ({ title: e.title, key: sectionKey(e.title), implicit: false, locked: false, lines: e.lines }))),
      status: 'active',
      send: 'auto',
      aiUpdates: true,
      origin: 'converted',
      firstReadDone: true,
      updatedAt: Date.now(),
    });
  }

  // RET-8: Chapter mechanicsEvidence -> append to chapter summary when sheets were enabled
  const chapters = m.settings.enabled
    ? story.chapters.map((c) => {
        if (!c.mechanicsEvidence?.trim()) return c;
        if (c.summary.includes('App mechanics record:')) return c;
        return { ...c, summary: `${c.summary.trimEnd()}\n\nApp mechanics record:\n${c.mechanicsEvidence.trim()}` };
      })
    : story.chapters;

  // RET-15: Convert snapshots & swipes so Retry and Undo work right away
  const turns = story.turns.map((t) => ({
    ...t,
    ...(t.snapshot?.mechanics && !t.snapshot.sheets
      ? { snapshot: { ...t.snapshot, sheets: convertMechanicsSnapshot(t.snapshot.mechanics) } }
      : {}),
    ...(t.swipes
      ? {
          swipes: t.swipes.map((sw) =>
            sw.after?.mechanics && !sw.after.sheets
              ? { ...sw, after: { ...sw.after, sheets: convertMechanicsSnapshot(sw.after.mechanics) } }
              : sw,
          ),
        }
      : {}),
  }));

  // RET-9: Mode mapping
  const enabled = m.settings.enabled;
  const updates = !enabled ? 'every' : m.settings.functions ? 'every' : 'manual';
  const customFunctions = (m.customFunctions ?? []).map((f) => f.name);

  const sheets: StorySheets = {
    settings: {
      ...defaultSheetsSettings(enabled, endpoint),
      updates,
    },
    list,
    excluded: [],
    readToTurn: story.turns.length,
    history: [],
    pendingActions: [],
    manualFixes: [],
    convertedNotice: {
      ...(customFunctions.length ? { customFunctions } : {}),
    },
  };

  return { ...story, codex: addedCodex, chapters, turns, sheets };
}

/** Ensures a story's sheets stay in sync when a cast member is renamed (FIC-19). */
export function syncCastRenameInSheets(sheets: StorySheets | undefined, castId: string, oldName: string, newName: string): StorySheets | undefined {
  if (!sheets || !oldName.trim() || !newName.trim() || fold(oldName) === fold(newName)) return sheets;
  let changed = false;
  const list = sheets.list.map((s) => {
    if (s.castId !== castId) return s;
    changed = true;
    const aliases = s.aliases.some((a) => fold(a) === fold(oldName)) ? s.aliases : [...s.aliases, oldName.trim()];
    return { ...s, name: newName.trim(), aliases };
  });
  return changed ? { ...sheets, list } : sheets;
}
