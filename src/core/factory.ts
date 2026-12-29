import type { Character, RpgSchema, Sheet, Snapshot, Story, TextSheet, Turn } from './types.ts';
import { newId } from './ids.ts';

export const MAX_CAST = 40;
/** Story-wide gallery bounds, shared by the parser and the gallery UI. */
export const MAX_BACKGROUNDS = 200;
export const MAX_FOREGROUNDS = 200;
export const GALLERY_LABEL_MAX = 80;

/** A creator-written opening turn (no model call). */
export function authoredOpening(text: string, at = Date.now()): Turn {
  return {
    id: newId('t'),
    kind: 'opening',
    input: '',
    narration: text,
    createdAt: at,
    source: 'author',
    model: null,
    usage: null,
    toolEvents: [],
    exchange: [],
    snapshot: null,
    rounds: [],
    prefixHash: null,
    firstDiff: null,
  };
}

export function emptySheet(): Sheet {
  return { stats: [], inventory: [], skills: [], custom: '' };
}

export function defaultRpg(enabled = false): RpgSchema {
  return {
    enabled,
    stats: [
      { name: 'HP', kind: 'number', max: 'Max HP', default: '10' },
      { name: 'Max HP', kind: 'number', default: '10' },
      { name: 'Level', kind: 'number', default: '1' },
      { name: 'XP', kind: 'number', default: '0' },
    ],
  };
}

export function newCharacter(p: Partial<Character> & { name: string }): Character {
  return {
    id: newId('c'),
    role: '',
    appearance: '',
    personality: '',
    notes: '',
    present: false,
    hue: 30,
    isPlayer: false,
    sheet: emptySheet(),
    ...p,
  };
}

/** Deep copy through JSON: every story value is plain data. */
export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Rebuild records when a version becomes active rather than copying them into every undo point. */
export function snapshotSheets(list: readonly TextSheet[]): TextSheet[] {
  return list.map(({ records: _records, ...sheet }) => sheet);
}

export function takeSnapshot(s: Story): Snapshot {
  const activeLegacyMech = !s.sheets && !!s.mechanics;
  return clone({
    // Retain visibility rules if a deleted character is restored, not a copy of every long custom field per turn.
    cast: s.cast.map((c) => c.context?.fields ? { ...c, context: { ...c.context, fields: undefined } } : c),
    ...(activeLegacyMech ? { codex: s.codex } : {}),
    scene: s.scene,
    ...(s.sheets ? { sheets: snapshotSheets(s.sheets.list), readToTurn: s.sheets.readToTurn, ...(s.sheets.readPart ? { readPart: s.sheets.readPart } : {}) } : {}),
    ...(activeLegacyMech ? { mechanics: s.mechanics } : {}),
  });
}

/** A codex slug unique among the entries, derived from the title. */
export function uniqueSlug(codex: readonly { slug: string }[], title: string): string {
  const base = slugify(title) || 'entry';
  let slug = base;
  for (let i = 2; codex.some((e) => e.slug === slug); i++) slug = `${base}-${i}`;
  return slug;
}

export function slugify(t: string): string {
  return (
    t
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 60) || 'entry'
  );
}

/** Resolve "you"/"player"/"protagonist" to the player character, else a case-insensitive name match. */
export function findCharacter(cast: Character[], name: string): Character | undefined {
  const n = name.trim().toLowerCase();
  if (!n) return undefined;
  if (['you', 'player', 'protagonist', 'yourself'].includes(n)) {
    const p = cast.find((c) => c.isPlayer);
    if (p) return p;
  }
  return cast.find((c) => c.name.trim().toLowerCase() === n);
}

// Latin accents are dropped so "Jose" finds "José"; other combining marks (Devanagari vowel signs, kana voicing) stay inside the word.
const nameWords = (s: string): string[] => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

export type CharacterLookup = { character: Character; issue?: undefined } | { character: null; issue: string };

/**
 * For functions acting on an existing character: the exact name or "You", else the one cast member whose name holds
 * every word given ("Serayne" → "Serayne Vale"). Otherwise an issue naming the candidates or the nearest names.
 */
export function lookupCharacter(cast: Character[], name: string): CharacterLookup {
  const exact = findCharacter(cast, name);
  if (exact) return { character: exact };
  const label = (c: Character) => `"${c.isPlayer ? 'You' : c.name}"`;
  const q = nameWords(name);
  const matches = q.length ? cast.filter((c) => { const w = new Set(nameWords(c.name)); return q.every((x) => w.has(x)); }) : [];
  if (matches.length === 1) return { character: matches[0]! };
  if (matches.length > 1) return { character: null, issue: `"${name}" matches ${matches.map(label).join(', ')}. Use the full name.` };
  const near = cast.filter((c) => nameWords(c.name).some((w) => q.includes(w))).slice(0, 3);
  return { character: null, issue: `Unknown character "${name}".${near.length ? ` Did you mean ${near.map(label).join(' or ')}?` : ''}` };
}
