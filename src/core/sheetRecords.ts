import { SHEET_GROUPS, type SheetEntry, type SheetGroup, type SheetSectionName } from './types.ts';
import { fold, parseLine } from './lines.ts';

export const SHEET_SECTIONS = Object.values(SHEET_GROUPS).flat();
const groups = new Map<string, SheetGroup>();
for (const group of Object.keys(SHEET_GROUPS) as SheetGroup[]) {
  for (const section of SHEET_GROUPS[group]) groups.set(section, group);
}

export const sheetGroup = (key: string) => groups.get(key);
export const isSheetSection = (key: string): key is SheetSectionName => groups.has(key);

/** A trait can be words (Race: Human+, Resistances: None). Anything longer is prose, not a sheet value. */
const MAX_TRAIT_CHARS = 200;
const nonGameLabel = /^(?:notes?|notas?|backstory|biography|biografia|historia|memories|memory|recuerdos?|lore|quests?|misiones?|objectives?|objetivos?|relationships?|relaciones?|personality|personalidad|appearance|apariencia|dialogue|dialogo|summary|resumen)$/;

const FOR_SALE = /\s*\((?:to sell|for sale)\)/i;

/** Only gameplay rows become records. The original line remains available for lossless edits. */
export function sheetEntry(key: string, line: string): SheetEntry | null {
  if (!isSheetSection(key)) return null;
  const whole = line.trim().replace(/^!\s*/, '').replace(/^[-*•]\s+/, '');
  const forSale = key === 'Inventory' && FOR_SALE.test(whole);
  const raw = forSale ? whole.replace(FOR_SALE, '').trim() : whole;
  if (!raw || /^[#>{}|<]/.test(raw)) return null;
  const pair = /^([^:]{1,60}?)\s*:\s*(.+)$/u.exec(raw);
  if (pair && nonGameLabel.test(fold(pair[1]!))) return null;
  const entry: SheetEntry = { section: key, name: raw, ...(line.trim().startsWith('!') ? { locked: true } : {}), ...(forSale ? { forSale: true } : {}) };
  const shape = parseLine(key === 'Inventory' ? raw.replace(/\s*\([x×]\s?(\d{1,6})\)(?=\s*(?:[-–—]|$))/u, ' x$1') : raw, 'stats');
  if (key === 'Inventory') {
    if (shape.kind === 'item') {
      entry.name = shape.name;
      entry.quantity = shape.qty ?? 1;
      if (shape.tag) entry.tag = shape.tag;
      if (shape.note) entry.detail = shape.note;
    } else {
      const [head, ...detail] = raw.split(/\s+[-–—]\s+/);
      entry.name = head!;
      entry.quantity = 1;
      if (detail.length) entry.detail = detail.join(' - ');
    }
  } else if (sheetGroup(key) === 'abilities' || key === 'Conditions') {
    const parts = pair ?? /^(.+?)\s+[-–—]\s+(.+)$/u.exec(raw);
    const head = parts?.[1]?.trim() ?? raw;
    const rank = /^(.+?)\s*\(([^)]{1,28})\)$/u.exec(head);
    entry.name = rank?.[1]?.trim() ?? head;
    if (rank) entry.tag = rank[2]!.trim();
    if (parts) entry.detail = parts[2]!.trim();
  } else if (key === 'Equipment') {
    if (pair) { entry.name = pair[1]!.trim(); entry.value = pair[2]!.trim(); }
  } else if (shape.kind === 'gauge') {
    entry.name = shape.label;
    entry.value = shape.value;
    entry.max = shape.max;
    if (shape.note) entry.detail = shape.note;
  } else if (shape.kind === 'gain') {
    entry.name = shape.label;
    entry.value = shape.diff;
    if (shape.note) entry.detail = shape.note;
  } else {
    const gauge = /^(.{1,40}?)\s*:?\s+(\d[\d.,]*)\s*\/\s*(\d[\d.,]*)\s*(\p{L}{1,10})$/u.exec(raw);
    const coins = key === 'Money' ? /^(\d[\d.,]*)\s+(\p{L}[\p{L} ]{0,30})$/u.exec(raw) : null;
    if (gauge) {
      entry.name = gauge[1]!.trim();
      entry.value = gauge[2]!;
      entry.max = gauge[3]!;
      entry.detail = gauge[4]!;
    } else if (coins) {
      entry.name = coins[2]!.trim();
      entry.value = coins[1]!;
    } else if (pair) {
      entry.name = pair[1]!.trim();
      entry.value = pair[2]!.trim();
    } else if (shape.kind === 'stat' || shape.kind === 'key') {
      entry.name = shape.label;
      entry.value = shape.value;
    } else return null;
    if (entry.value.length > MAX_TRAIT_CHARS) return null;
  }
  return entry.name ? entry : null;
}

export function sheetEntryLine(entry: SheetEntry): string {
  const name = entry.name.trim();
  const value = entry.value?.trim();
  const tag = entry.tag?.trim();
  const detail = entry.detail?.trim();
  const prefix = entry.locked ? '! ' : '';
  if (entry.section === 'Inventory') {
    return `${prefix}${tag ? `[${tag}] ` : ''}${name} x${entry.quantity ?? 1}${detail ? ` - ${detail}` : ''}${entry.forSale ? ' (to sell)' : ''}`;
  }
  if (sheetGroup(entry.section) === 'abilities' || entry.section === 'Conditions') {
    return `${prefix}${name}${tag ? ` (${tag})` : ''}${detail ? `: ${detail}` : ''}`;
  }
  return `${prefix}${name}${value ? `: ${value}` : ''}${entry.max?.trim() ? `/${entry.max.trim()}` : ''}${detail ? ` (${detail})` : ''}`;
}
