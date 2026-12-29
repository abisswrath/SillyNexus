import { DEFAULT_PROMPTS } from './defaults.ts';
import type { Story, Turn } from './types.ts';

/** What the library shows and sorts by without opening a story. */
export interface StoryStats {
  turns: number;
  /** Set when the story holds more than one. */
  playthroughs?: number;
  /** When a reply was last written, in any playthrough. Absent while nobody has played it. */
  playedAt?: number;
  /** Approximate size of the open playthrough: its world and everything written in it. */
  tokens: number;
  /** Tokens sent to and received from the AI, as far as providers reported them. */
  used: number;
}

export interface LibraryStory extends Partial<StoryStats> { id: string; title: string; createdAt: number; updatedAt: number }

/** A story can arrive with an opening and more turns written by its author. Those are there before anyone plays. */
const isPlayed = (t: Turn): boolean => t.source === 'api';

/** When the open playthrough was last played. A retry counts, an edit does not. */
export function lastReplyAt(story: Story): number | undefined {
  const t = story.turns.findLast(isPlayed);
  return t && (Math.max(t.createdAt, ...(t.swipes ?? []).map((s) => s.createdAt)) || story.updatedAt);
}

/** Four characters per token, as everywhere in the app. */
function sizeOf(story: Story): number {
  let n = story.premise.length;
  const add = (...texts: (string | undefined)[]) => { for (const t of texts) n += t?.length ?? 0; };
  for (const [key, text] of Object.entries(story.prompts)) if (text !== DEFAULT_PROMPTS[key as keyof typeof DEFAULT_PROMPTS]) add(text);
  for (const c of story.cast) add(c.name, c.role, c.appearance, c.personality, c.notes, c.context?.summary, ...(c.context?.fields ?? []).flatMap((f) => [f.label, f.text]));
  for (const e of story.codex) add(e.title, e.description, e.content);
  for (const s of story.sheets?.list ?? []) add(s.text);
  for (const o of story.openings ?? []) add(o.narration);
  // The first turn shows one of the openings already counted.
  story.turns.forEach((t, i) => { if (i || isPlayed(t) || !story.openings?.length) add(t.input, t.narration); });
  return Math.ceil(n / 4);
}

export function storyStats(story: Story): StoryStats {
  const at = Math.max(lastReplyAt(story) ?? 0, ...(story.playthroughs ?? []).map((p) => p.playedAt ?? 0));
  return {
    turns: story.turns.length,
    ...(story.playthroughs?.length ? { playthroughs: story.playthroughs.length + 1 } : {}),
    ...(at ? { playedAt: at } : {}),
    tokens: sizeOf(story),
    used: story.spend?.tokens ?? 0,
  };
}

/**
 * When a story was last played, or null when it was not. A locked story has no numbers until it is opened once on this device,
 * nor has one that is still only on the server: until then, a change after it was created is taken as play.
 */
export function playedAt(s: LibraryStory): number | null {
  if (s.tokens !== undefined) return s.playedAt ?? null;
  return s.turns !== 0 && s.updatedAt - s.createdAt > 60_000 ? s.updatedAt : null;
}

export const LIBRARY_SORTS = {
  played: { label: 'Last played', asc: 'Oldest first', desc: 'Latest first', first: 'desc', of: playedAt },
  name: { label: 'Name', asc: 'A to Z', desc: 'Z to A', first: 'asc', of: () => null },
  size: { label: 'Story size (tokens)', asc: 'Smallest first', desc: 'Largest first', first: 'desc', of: (s: LibraryStory) => s.tokens ?? null },
  used: { label: 'Tokens used', asc: 'Fewest first', desc: 'Most first', first: 'desc', of: (s: LibraryStory) => s.used ?? null },
  turns: { label: 'Turns', asc: 'Fewest first', desc: 'Most first', first: 'desc', of: (s: LibraryStory) => s.turns ?? null },
  created: { label: 'Date created', asc: 'Oldest first', desc: 'Newest first', first: 'desc', of: (s: LibraryStory) => s.createdAt },
} as const;
export type LibrarySortKey = keyof typeof LIBRARY_SORTS;
export interface LibrarySort { by: LibrarySortKey; dir: 'asc' | 'desc' }

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Stories without the value sorted by go last in both directions. */
export function sortLibrary<T extends LibraryStory>(list: readonly T[], { by, dir }: LibrarySort): T[] {
  const sign = dir === 'desc' ? -1 : 1, of = LIBRARY_SORTS[by].of;
  const byName = (a: T, b: T) => names.compare(a.title, b.title) || b.updatedAt - a.updatedAt;
  return [...list].sort((a, b) => {
    if (by === 'name') return sign * names.compare(a.title, b.title) || b.updatedAt - a.updatedAt;
    const x = of(a), y = of(b);
    if (x === null || y === null) return x === y ? byName(a, b) : x === null ? 1 : -1;
    return sign * (x - y) || byName(a, b);
  });
}

/** The stories someone has played, latest first. */
export const recentlyPlayed = <T extends LibraryStory>(list: readonly T[]): T[] =>
  sortLibrary(list.filter((s) => playedAt(s) !== null), { by: 'played', dir: 'desc' });

/**
 * Whether the library shows everything the server has, in its two lists: stories without a password and protected ones.
 * Until then an empty library proves nothing, and nobody should be invited to start a first story.
 */
export function serverStories(server: 'checking' | 'down' | 'up', ...lists: { on: boolean; listed: boolean; failed: boolean }[]): 'known' | 'waiting' | 'unreachable' {
  const unknown = lists.filter((l) => l.on && !l.listed);
  if (server === 'down' || unknown.some((l) => l.failed)) return 'unreachable';
  return server === 'checking' || unknown.length ? 'waiting' : 'known';
}

const SORT_KEY = 'sillynexus.library.sort';
export const DEFAULT_LIBRARY_SORT: LibrarySort = { by: 'name', dir: 'asc' };

export function readLibrarySort(): LibrarySort {
  try {
    const [by, dir] = (globalThis.localStorage?.getItem(SORT_KEY) ?? '').split(':');
    if (by && Object.hasOwn(LIBRARY_SORTS, by) && (dir === 'asc' || dir === 'desc')) return { by: by as LibrarySortKey, dir };
  } catch { /* use the default */ }
  return DEFAULT_LIBRARY_SORT;
}
export function saveLibrarySort(s: LibrarySort): void {
  try { globalThis.localStorage?.setItem(SORT_KEY, `${s.by}:${s.dir}`); } catch { /* lasts until the page closes */ }
}

// ---------- numbers of protected stories ----------

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
/** Only on this device. The server never learns how much a protected story was played. */
const STATS_KEY = 'sillynexus.vault.stats.v1';
type Remembered = Record<string, StoryStats & { rev: number }>;

function readRemembered(storage: StorageLike): Remembered {
  try {
    const v: unknown = JSON.parse(storage.getItem(STATS_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Remembered : {};
  } catch { return {}; }
}
function write(storage: StorageLike, all: Remembered): void {
  try { storage.setItem(STATS_KEY, JSON.stringify(all)); } catch { /* the library still works without them */ }
}

/** Called whenever a protected story is readable: on creating, opening and saving it. */
export function rememberStats(storage: StorageLike, story: Story, rev: number): void {
  write(storage, { ...readRemembered(storage), [story.id]: { ...storyStats(story), rev } });
}
export function forgetStats(storage: StorageLike, id?: string): void {
  if (id === undefined) { try { storage.removeItem(STATS_KEY); } catch { /* nothing to clear */ } return; }
  const { [id]: gone, ...rest } = readRemembered(storage);
  if (gone) write(storage, rest);
}
export function rememberedStats(storage: StorageLike): (id: string, updatedAt: number) => Partial<StoryStats> {
  const all = readRemembered(storage);
  return (id, updatedAt) => {
    const found = Object.hasOwn(all, id) ? all[id] : undefined;
    if (!found || typeof found !== 'object' || typeof found.tokens !== 'number') return {};
    const { rev, ...stats } = found;
    // Another device saved it later, most likely by playing it.
    return rev === updatedAt ? stats : { ...stats, playedAt: updatedAt };
  };
}
