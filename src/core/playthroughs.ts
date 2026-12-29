// Several runs of one story. The open run is the story itself; the others wait compressed inside it, so they are
// encrypted, synced and exported together, and images are stored once.
import { authoredOpening, clone } from './factory.ts';
import { newId } from './ids.ts';
import { lastReplyAt } from './libraryIndex.ts';
import { fromBase64, toBase64 } from './media.ts';
import { collectStoryMediaRefs, remapStoryMediaIds } from './mediaRefs.ts';
import { visibleProseOnly } from './notes.ts';
import { restoreSnapshot, rewindEffects } from './runTurn.ts';
import { sheetContent } from './sheets.ts';
import { addLedgers } from './spend.ts';
import { hydrateStory } from './storage.ts';
import type { Playthrough, Snapshot, StoredPlaythrough, Story, TextSheet, Turn } from './types.ts';

export const MAX_PLAYTHROUGHS = 50;
export const PLAYTHROUGH_NAME_MAX = 80;
/** A saved story, with every playthrough in it, has to fit in one encrypted record. The rest of that limit is room to go on playing. */
const MAX_STORY_BYTES = 30 * 1024 * 1024;
const MAX_RUN_CHARS = 64 * 1024 * 1024;
const FIRST_ID = 'first';

/** What belongs to the story and not to one run of it. The policy also stays out of packed data, as it does from exports. */
const SHARED = ['id', 'title', 'cover', 'createdAt', 'app_global_policy', 'spend', 'playthroughs', 'playthrough'] as const;

/** What a story holds besides its turns, by the names on screen. The first two are shared, so a run that is put away does not keep them. */
const PARTS: readonly (readonly [name: string, ...keys: (keyof Story)[]])[] = [
  ['the title', 'title'], ['the cover', 'cover'],
  ['Protagonist & cast', 'cast'], ['Sheets', 'sheets'], ['Codex & lore', 'codex'], ['Memory', 'chapters', 'memory', 'arcs', 'threads', 'coreMemories'],
  ['Custom prompts', 'premise', 'prompts'], ['Gallery', 'backgrounds', 'foregrounds'], ['Packs', 'packs', 'localRules', 'dynamicCast', 'narratorGuide'],
  ['Story settings', 'play'],
];
export const SHARED_PARTS = 0b11, ALL_PARTS = 2 ** PARTS.length - 1;
/** The parts in which two versions of a story differ, one bit each. */
export const differingParts = (a: Story, b: Story): number => PARTS.reduce((bits, [, ...keys], i) =>
  bits | (keys.some((k) => a[k] !== b[k] && JSON.stringify(a[k]) !== JSON.stringify(b[k])) ? 1 << i : 0), 0);
export const partNames = (bits: number): string =>
  PARTS.filter((_, i) => bits & (1 << i)).map(([name]) => name).join(', ').replace(/, ([^,]*)$/, ' and $1');

export const activePlaythrough = (story: Story): Playthrough => story.playthrough ?? { id: FIRST_ID, name: 'Playthrough 1', createdAt: story.createdAt };

export interface PlaythroughInfo extends Playthrough { turns: number; updatedAt: number; last: string; active: boolean }

const lastLine = (story: Story): string => {
  const text = visibleProseOnly(story.turns.at(-1)?.narration ?? '').replace(/^>.*$/gm, ' ').replace(/[*_#`]/g, '').replace(/\s+/g, ' ').trim();
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
};

/** Every run, oldest first. */
export function playthroughList(story: Story): PlaythroughInfo[] {
  return [
    { ...activePlaythrough(story), turns: story.turns.length, updatedAt: story.updatedAt, last: lastLine(story), active: true },
    ...(story.playthroughs ?? []).map(({ id, name, createdAt, updatedAt, turns, last }) => ({ id, name, createdAt, updatedAt, turns, last, active: false })),
  ].sort((a, b) => a.createdAt - b.createdAt);
}

export function nextPlaythroughName(story: Story): string {
  const names = playthroughList(story).map((p) => p.name);
  const top = Math.max(names.length, ...names.map((n) => Number(/^Playthrough (\d+)$/.exec(n)?.[1] ?? 0)));
  return `Playthrough ${top + 1}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Snapshots repeat the same characters and sheets turn after turn, farther apart than gzip can see. Each distinct one is
 * kept once in `pool` and referred to as {"$": index}.
 */
function fold(story: unknown): { pool: unknown[]; story: unknown } {
  const pool: unknown[] = [], seen = new Map<string, number>();
  const refer = (v: unknown) => {
    const text = JSON.stringify(v);
    let at = seen.get(text);
    if (at === undefined) { at = pool.push(v) - 1; seen.set(text, at); }
    return { $: at };
  };
  const walk = (v: unknown, inside: boolean): unknown => {
    if (Array.isArray(v)) return v.map((x) => (inside && isObj(x) ? refer(x) : walk(x, inside)));
    if (!isObj(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, inside || k === 'snapshot' || k === 'after')]));
  };
  return { pool, story: walk(story, false) };
}

function unfold(folded: Record<string, unknown>): Record<string, unknown> {
  const pool = Array.isArray(folded.pool) ? folded.pool : [];
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObj(v)) return v;
    if (typeof v.$ === 'number' && Object.keys(v).length === 1) return structuredClone(pool[v.$]);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  const story = walk(folded.story);
  if (!isObj(story)) throw new Error('damaged');
  return story;
}

async function squeeze(own: unknown): Promise<string> {
  const plain = JSON.stringify(own), text = JSON.stringify(fold(JSON.parse(plain)));
  if (JSON.stringify(unfold(JSON.parse(text) as Record<string, unknown>)) !== plain) throw new Error('This playthrough could not be packed safely. Nothing was changed.');
  const packed = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return toBase64(new Uint8Array(await new Response(packed).arrayBuffer()));
}

async function expand(data: string): Promise<Record<string, unknown>> {
  const bytes = fromBase64(data);
  if (!bytes) throw new Error('damaged');
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += value;
    if (text.length > MAX_RUN_CHARS) { await reader.cancel(); throw new Error('too large'); }
  }
  return unfold(JSON.parse(text) as Record<string, unknown>);
}

const slot = (i: number) => `image:${i}`;

async function pack(story: Story, as: Playthrough): Promise<StoredPlaythrough> {
  const own: Record<string, unknown> = { ...story };
  for (const key of SHARED) delete own[key];
  const media = [...collectStoryMediaRefs(own)];
  const named = remapStoryMediaIds(own, new Map(media.map((id, i) => [id, slot(i)])));
  const playedAt = lastReplyAt(story);
  return { ...as, updatedAt: story.updatedAt, turns: story.turns.length, ...(playedAt ? { playedAt } : {}), last: lastLine(story), media, data: await squeeze(named) };
}

/** A stored run as a full story under the shared part of `story`. */
async function unpack(story: Story, run: StoredPlaythrough): Promise<Story> {
  let found: Story | null = null;
  try {
    const raw = remapStoryMediaIds(await expand(run.data), new Map(run.media.map((id, i) => [slot(i), id])));
    // Packed data from an imported file never brings a policy or replaces the story's identity.
    for (const key of SHARED) delete raw[key];
    found = hydrateStory({ ...raw, id: story.id, title: story.title, createdAt: story.createdAt, updatedAt: run.updatedAt });
  } catch { /* reported below */ }
  if (!found || found.turns.length !== run.turns) throw new Error(`“${run.name}” could not be read. Nothing was changed.`);
  return found;
}

const shared = (story: Story): Partial<Story> => Object.fromEntries(SHARED.filter((k) => k !== 'playthroughs' && k !== 'playthrough' && story[k] !== undefined).map((k) => [k, story[k]]));

function finish(story: Story, content: Story, active: Playthrough, others: StoredPlaythrough[]): Story {
  const { cover: _cover, app_global_policy: _policy, playthroughs: _others, ...own } = content;
  const next: Story = { ...own, ...shared(story), id: story.id, playthrough: active, ...(others.length ? { playthroughs: others } : {}), updatedAt: Date.now() };
  if (new Blob([JSON.stringify(next)]).size > MAX_STORY_BYTES) throw new Error('This story is too large for another playthrough. Delete one you no longer need, or keep this one as a separate story.');
  return next;
}

function checkRoom(count: number): void {
  if (count > MAX_PLAYTHROUGHS) throw new Error(`A story can hold up to ${MAX_PLAYTHROUGHS} playthroughs. Delete one first.`);
}

const cleanName = (name: string, fallback: string) => name.replace(/\s+/g, ' ').trim().slice(0, PLAYTHROUGH_NAME_MAX) || fallback;

/** Puts the open run away and makes `content` the open one, as a new run. */
export async function addOpenPlaythrough(story: Story, content: Story, name = ''): Promise<Story> {
  checkRoom((story.playthroughs?.length ?? 0) + 2);
  const kept = await pack(story, activePlaythrough(story));
  return finish(story, content, { id: newId('pt'), name: cleanName(name, nextPlaythroughName(story)), createdAt: Date.now() }, [...(story.playthroughs ?? []), kept]);
}

export async function openPlaythrough(story: Story, id: string): Promise<Story> {
  const run = story.playthroughs?.find((p) => p.id === id);
  if (!run) throw new Error('That playthrough no longer exists.');
  const [content, kept] = [await unpack(story, run), await pack(story, activePlaythrough(story))];
  return finish(story, content, { id: run.id, name: run.name, createdAt: run.createdAt }, story.playthroughs!.map((p) => (p.id === id ? kept : p)));
}

export function renamePlaythrough(story: Story, id: string, name: string): Story {
  const active = activePlaythrough(story);
  if (id === active.id) return { ...story, playthrough: { ...active, name: cleanName(name, active.name) } };
  return { ...story, playthroughs: story.playthroughs?.map((p) => (p.id === id ? { ...p, name: cleanName(name, p.name) } : p)) };
}

/** Deletes a run. Deleting the open one opens the most recently played of the rest. */
export async function removePlaythrough(story: Story, id: string): Promise<Story> {
  const others = story.playthroughs ?? [];
  if (!others.length) throw new Error('A story keeps at least one playthrough. Delete the story from the library instead.');
  const next = id === activePlaythrough(story).id
    ? await openPlaythrough(story, others.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)).id)
    : { ...story, updatedAt: Date.now() };
  const left = next.playthroughs!.filter((p) => p.id !== id);
  const { playthroughs: _old, ...rest } = next;
  return left.length ? { ...rest, playthroughs: left } : rest;
}

/** Brings another story in, with all its runs, as closed runs of this one. Its images must already carry this story's ids. */
export async function absorbStory(story: Story, other: Story): Promise<Story> {
  checkRoom((story.playthroughs?.length ?? 0) + (other.playthroughs?.length ?? 0) + 2);
  let holder: Story = { ...story, spend: addLedgers(story.spend, other.spend) };
  const add = async (content: Story, name: string, createdAt: number) => {
    const taken = playthroughList(holder).some((p) => p.name.toLowerCase() === name.toLowerCase());
    const run = await pack(content, { id: newId('pt'), name: taken ? nextPlaythroughName(holder) : cleanName(name, nextPlaythroughName(holder)), createdAt });
    if ((await unpack(story, run)).turns.length !== content.turns.length) throw new Error('The copy could not be verified. Nothing was changed.');
    holder = { ...holder, playthroughs: [...(holder.playthroughs ?? []), run] };
  };
  await add(other, other.playthrough?.name ?? (other.title === story.title ? '' : other.title), other.createdAt);
  for (const run of other.playthroughs ?? []) await add(await unpack(other, run), run.name, run.createdAt);
  return finish(holder, holder, activePlaythrough(story), holder.playthroughs!);
}

/**
 * Two devices played on from the same save, and `story` is the version that was stored. Adds every run of `mine` with turns
 * it does not have, as closed runs. Null when none would be lost.
 */
export async function keepUnsynced(story: Story, mine: Story): Promise<Story | null> {
  const stored = story.playthroughs ?? [];
  const known = [story.turns];
  for (const run of stored) known.push((await unpack(story, run).catch(() => null))?.turns ?? []);
  /** What is on screen and every other version of the reply. */
  const texts = (t: Turn) => [t.narration, ...(t.swipes ?? []).map((s) => s.narration)];
  const lacks = (turns: Turn[]) => !known.some((run) => turns.every((t) => run.some((k) => k.id === t.id && k.input === t.input && texts(t).every((x) => texts(k).includes(x)))));
  let holder = story;
  const add = (run: StoredPlaythrough) => {
    const runs = playthroughList(holder), taken = (name: string) => runs.some((r) => r.name.toLowerCase() === name.toLowerCase());
    const plain = run.name.replace(/ \(unsynced turns(?: \d+)?\)$/, '').slice(0, PLAYTHROUGH_NAME_MAX - 24);
    let name = run.name;
    for (let n = 1; taken(name); n++) name = `${plain} (unsynced turns${n > 1 ? ` ${n}` : ''})`;
    holder = { ...holder, playthroughs: [...(holder.playthroughs ?? []), { ...run, name, id: runs.some((r) => r.id === run.id) ? newId('pt') : run.id }] };
  };
  if (lacks(mine.turns)) add(await pack(mine, activePlaythrough(mine)));
  for (const run of mine.playthroughs ?? []) {
    if (stored.some((s) => s.data === run.data)) continue;
    const turns = (await unpack(mine, run).catch(() => null))?.turns;
    if (!turns || lacks(turns)) add(run);
  }
  if (holder === story) return null;
  checkRoom(holder.playthroughs!.length + 1);
  return finish(holder, holder, activePlaythrough(story), holder.playthroughs!);
}

/** The state captured before anything happened, when the story still holds it. */
function startOf(story: Story): Snapshot | null {
  const [first, second] = story.turns;
  return first?.snapshot ?? (first && openingText(story) !== null ? second?.snapshot ?? null : null);
}

/** The author's own first message. An alternative generated later does not replace it. */
function openingText(story: Story): string | null {
  const first = story.turns[0];
  if (!first || first.kind !== 'opening') return null;
  return first.swipes?.find((s) => s.source === 'author')?.narration ?? (first.source === 'author' ? first.narration : null);
}

/**
 * The story as it was before the first turn, with the settings, prompts, profiles and artwork it has now. `exact` is false
 * when that state is no longer known: then the package supplies what it can, and the rest is a best guess.
 */
export function freshStart(story: Story, keepAdded = false): { story: Story; exact: boolean } {
  const start = startOf(story), text = story.openings?.length ? null : openingText(story);
  const next = clone(story);
  const played = next.turns.length > (openingText(story) === null ? 0 : 1);
  const template = next.packageBase?.sheets;
  rewindEffects(next, 0);
  next.turns = text === null ? [] : [authoredOpening(text)];
  const cast = next.cast, sheets = next.sheets?.list ?? [];
  if (start) {
    restoreSnapshot(next, start);
    // A snapshot remembers the portrait of its time. A new playthrough shows today's artwork.
    const now = new Map(cast.map((c) => [c.id, c]));
    next.cast = next.cast.map((c) => { const { portrait: _old, ...rest } = c, live = now.get(c.id); return !live ? c : live.portrait ? { ...rest, portrait: live.portrait } : rest; });
  } else if (played) {
    const known = next.packageBase?.cast && new Set(next.packageBase.cast.map((c) => c.id));
    next.cast = next.cast.filter((c) => c.isPlayer || !known || known.has(c.id)).map((c) => ({ ...c, present: c.isPlayer }));
    if (next.sheets && template) {
      const texts = new Map(template.map((s) => [s.id, s.text]));
      next.sheets.list = next.sheets.list.flatMap((s): TextSheet[] => (texts.has(s.id) ? [{ ...s, ...sheetContent(texts.get(s.id)!) }] : []));
    }
  }
  if (keepAdded) {
    const known = new Set(next.cast.map((c) => c.id));
    next.cast.push(...cast.filter((c) => !known.has(c.id)).map((c) => ({ ...c, present: false })));
    if (next.sheets) {
      const have = new Set(next.sheets.list.map((s) => s.id));
      next.sheets.list = [...next.sheets.list, ...sheets.filter((s) => !have.has(s.id))];
    }
  } else {
    next.codex = next.codex.filter((e) => e.origin !== 'ai');
    next.coreMemories = next.packageBase?.coreMemories?.length ? [...next.packageBase.coreMemories] : undefined;
  }
  if (next.sheets) next.sheets = { ...next.sheets, readToTurn: 0, history: [], pendingActions: [], manualFixes: [] };
  next.chapters = [];
  for (const key of ['arcs', 'deletedRanges', 'threads', 'codexSuggestions', 'ignoredSuggestions', 'codexBase', 'profileBase', 'sceneDirection', 'telemetryLog'] as const) delete next[key];
  return { story: next, exact: !!start || !played };
}
