import { GALLERY_LABEL_MAX, MAX_BACKGROUNDS, MAX_FOREGROUNDS } from '../core/factory.ts';
import { labelFromFile } from './stats.ts';

/** Mirrors the store's story-wide bounds (factory.ts): one flat gallery per kind. */
export const BACKGROUND_LIMITS = { entries: MAX_BACKGROUNDS, label: GALLERY_LABEL_MAX } as const;
export const FOREGROUND_LIMITS = { entries: MAX_FOREGROUNDS, label: GALLERY_LABEL_MAX } as const;

/**
 * The cast member a foreground file name starts with ("mira_smile.png", "Mira - angry.webp"), or undefined.
 * The name must be followed by a separator or the end of the name; the longest matching name wins.
 */
export function matchCharacter(fileName: string, names: string[]): string | undefined {
  const base = labelKey(fileName.replace(/\.[a-z0-9]+$/i, ''));
  let best: string | undefined;
  for (const n of names) {
    const k = labelKey(n);
    if (!k || !(base === k || base.startsWith(`${k} `))) continue;
    if (!best || k.length > labelKey(best).length) best = n;
  }
  return best;
}

export interface Limits {
  entries: number;
  label: number;
}
/** A gallery entry; an empty `media` is a placeholder waiting for an image. */
export interface Slot {
  label: string;
  media: string;
}
export interface ImportEntry {
  name: string;
  media: string;
}
export type ImportKind = 'filled' | 'added' | 'renamed' | 'rejected';
export interface ImportItem {
  name: string;
  kind: ImportKind;
  label: string;
  /** Truncation or renaming that happened, reported to the user. */
  note?: string;
  /** Why a file was rejected. */
  reason?: string;
}

/** Comparison key: case, underscores, hyphens and whitespace are not significant. */
export function labelKey(label: string): string {
  return label.normalize('NFC').toLowerCase().replace(/[_\-\s]+/g, ' ').trim();
}

/**
 * Decides where each file goes without touching storage: fills a unique empty placeholder
 * with the same normalized label, otherwise appends (suffixing a taken label), otherwise rejects.
 * Occupied entries are never overwritten, and ambiguous placeholder matches are never guessed.
 * The same call with real media ids yields the resulting slot list.
 */
export function planImport(entries: ImportEntry[], existing: Slot[], limits: Limits): { items: ImportItem[]; slots: Slot[] } {
  const slots = existing.map((s) => ({ ...s }));
  const items: ImportItem[] = [];
  for (const e of entries) {
    const full = labelFromFile(e.name, Number.MAX_SAFE_INTEGER);
    const label = full.slice(0, limits.label).trim() || 'image';
    const notes: string[] = [];
    if (label.length < full.length) notes.push(`name shortened from ${full.length} to ${label.length} characters`);
    const key = labelKey(label);
    const empties = slots.filter((s) => !s.media && labelKey(s.label) === key);
    if (empties.length > 1) {
      items.push({ name: e.name, kind: 'rejected', label, reason: `matches ${empties.length} empty placeholders (${empties.map((s) => `"${s.label}"`).join(', ')}); fill one with its own Add image button` });
      continue;
    }
    const target = empties[0];
    if (target) {
      target.media = e.media;
      items.push({ name: e.name, kind: 'filled', label: target.label, ...(notes.length ? { note: notes.join('; ') } : {}) });
      continue;
    }
    if (slots.length >= limits.entries) {
      items.push({ name: e.name, kind: 'rejected', label, reason: `the gallery is full (${limits.entries} entries)` });
      continue;
    }
    const taken = new Set(slots.map((s) => labelKey(s.label)));
    let final = label;
    for (let i = 2; taken.has(labelKey(final)); i++) {
      const tail = ` ${i}`;
      final = `${label.slice(0, limits.label - tail.length).trimEnd()}${tail}`;
    }
    if (final !== label) notes.push(`"${label}" was already used, renamed to "${final}"`);
    slots.push({ label: final, media: e.media });
    items.push({ name: e.name, kind: final !== label ? 'renamed' : 'added', label: final, ...(notes.length ? { note: notes.join('; ') } : {}) });
  }
  return { items, slots };
}

/** Human-readable one-line outcome for a planned or stored file. */
export function describeItem(i: ImportItem): string {
  if (i.kind === 'rejected') return `${i.name}: not imported, ${i.reason}`;
  const where = i.kind === 'filled' ? 'filled the empty slot' : 'added as';
  return `${i.name}: ${where} "${i.label}"${i.note ? ` (${i.note})` : ''}`;
}
