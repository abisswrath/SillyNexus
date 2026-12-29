import { describe, expect, it } from 'vitest';
import type { ChatBody, GenerateOk, Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { buildRequest, buildStateBlock, buildSystem, codexChanges, profilesOf } from '../src/core/prompts.ts';
import { takeSnapshot } from '../src/core/factory.ts';
import { retryLast } from '../src/core/actions.ts';
import { pruneSnapshots, runTurn } from '../src/core/runTurn.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { hydrateStory, parseSave, parseStory, serializeSave } from '../src/core/storage.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'm1', provider: undefined, reasoning: undefined };
const reply = (content: string): GenerateOk => ({
  ok: true, content, reasoning: null, usage: null, providerExtras: {}, requestId: null, model: 'm1',
  finishReason: 'stop', request: { url: 'mock://', body: '' },
});
const addEntry = (s: Story, slug: string, title: string, category: string, description: string, content: string) => {
  s.codex.push({ ...s.codex[0]!, id: `new-${slug}`, slug, title, category, description, content, pinned: false, revealed: true } as Story['codex'][number]);
};
function scripted(answers: GenerateOk[], bodies: ChatBody[] = []): Transport {
  let i = 0;
  return async (body) => {
    bodies.push(structuredClone(body));
    const a = answers[i++];
    if (!a) throw new Error('unexpected request');
    return a;
  };
}

async function played(): Promise<Story> {
  const r = await runTurn(createSampleStory(), settings, 'go', scripted([reply('Fine.')]));
  if (!r.ok) throw new Error('turn failed');
  return r.story;
}

it('sends only the current storyteller and profile after edits, including old saves and retries', async () => {
  const start = createSampleStory(false);
  start.prompts.narrator = 'closing-style-v1';
  const original = { name: 'Atlas-old', personality: 'quiet-voice-v1', notes: 'private-note-v1' };
  Object.assign(start.cast[1]!, original);
  start.profileBase = profilesOf(start.cast); // fixture from before current-only profiles
  const r = await runTurn(start, settings, 'Wait.', scripted([reply('The clock strikes.')]));
  if (!r.ok) throw Error('fixture turn failed');
  const current = hydrateStory(JSON.parse(JSON.stringify(r.story)))!;
  current.prompts.narrator = 'closing-style-v2';
  Object.assign(current.cast[1]!, { name: 'Atlas-new', personality: 'clear-voice-v2', notes: '' });
  const next = buildRequest(current, settings, 'Listen.');
  if (!next.ok) throw Error(next.reason);
  const check = (b: ChatBody) => {
    const text = JSON.stringify(b.messages);
    for (const gone of ['closing-style-v1', ...Object.values(original)]) expect(text).not.toContain(gone);
    for (const fresh of ['closing-style-v2', 'Atlas-new', 'clear-voice-v2']) expect(text.split(fresh)).toHaveLength(2);
  };
  check(next.body);
  expect(buildSystem(current)).toBe(next.body.messages[0]!.content);
  expect(next.body.messages).toContainEqual({ role: 'assistant', content: 'The clock strikes.' });
  const resent: ChatBody[] = [];
  const retried = await retryLast(current, settings, scripted([reply('A second chime.')], resent));
  if (!retried.ok) throw Error('retry failed');
  check(resent[0]!);
  expect(buildSystem(retried.story)).toBe(buildSystem(current));
  expect(current.turns[0]!.snapshot!.cast[1]).toMatchObject(original);
});

describe('SN-022 D3: pinned codex text is sent once (there is no index since SN-030)', () => {
  it('renders only pinned entries in full, never an index, and sends no changes before an edit', async () => {
    const start = createSampleStory();
    start.codex.find((e) => e.slug === 'tide-lantern')!.pinned = true;
    const s = await runTurn(start, settings, 'go', scripted([reply('Fine.')]));
    if (!s.ok) throw new Error('turn failed');
    const sys = buildSystem(s.story);
    expect(sys).toContain('### The Tide Lantern\nAn iron-caged lantern');
    expect(sys).not.toContain('- vesper-quay [location]');
    expect(codexChanges(s.story)).toBe('');
  });

  it('sends the current text of a pin in the system message, or in the state while the narrator may rewrite it, and notes what left', async () => {
    const start = createSampleStory();
    start.codex.find((e) => e.slug === 'tide-lantern')!.pinned = true;
    const r = await runTurn(start, settings, 'go', scripted([reply('Fine.')]));
    if (!r.ok) throw new Error('turn failed');
    const t = r.story;
    const lantern = t.codex.find((e) => e.slug === 'tide-lantern')!;
    lantern.content = lantern.content.replace('older than the town charter', 'OUT SINCE THE STORM');
    // Pinned halfway through the story: it does not ride at full price in every message until the next chapter.
    const quay = t.codex.find((e) => e.slug === 'vesper-quay')!;
    Object.assign(quay, { pinned: true, content: 'A QUAY PINNED LATER.' });
    expect(buildSystem(t)).toContain('### The Tide Lantern\nAn iron-caged lantern OUT SINCE THE STORM');
    expect(buildSystem(t)).not.toContain('older than the town charter');
    expect(buildSystem(t)).toContain('A QUAY PINNED LATER.');
    expect(buildStateBlock(t)).toBe('');

    Object.assign(lantern, { writable: true });
    Object.assign(quay, { writable: false });
    t.packs = { ...t.packs, narratorTools: true };
    expect(buildSystem(t)).not.toContain('An iron-caged lantern');
    expect(buildStateBlock(t)).toContain('Pinned codex entries, current text:\n### The Tide Lantern\nAn iron-caged lantern OUT SINCE THE STORM');
    expect(buildStateBlock(t)).not.toContain('A QUAY PINNED LATER.');
    lantern.pinned = false;
    expect(buildSystem(t)).not.toContain('An iron-caged lantern');
    expect(codexChanges(t)).toContain('No longer pinned: The Tide Lantern');
    t.codex = t.codex.filter((e) => e.slug !== 'tide-lantern');
    expect(codexChanges(t)).toBe('Removed from the codex: The Tide Lantern (tide-lantern)');
    expect(buildSystem(t)).not.toContain('An iron-caged lantern');
  });

  it('does not render unpinned entries or add a mid-chapter entry to the request', async () => {
    const s = await played();
    addEntry(s, 'gull-omen', 'Gull Omen', 'lore', 'Gulls fly inland before storms.', 'Old saying.');
    expect(buildSystem(s)).not.toContain('gull-omen');
    expect(buildStateBlock(s)).not.toContain('gull-omen');
  });

  it('keeps the base on an id-preserving reload and drops it on an import', async () => {
    const s = await played();
    expect(s.codexBase?.length).toBe(3);
    expect(hydrateStory(JSON.parse(JSON.stringify(s)))!.codexBase).toEqual(s.codexBase);
    const imported = parseSave(serializeSave([s]));
    if (!imported.ok) throw new Error(imported.reason);
    expect(imported.stories[0]!.codexBase).toBeUndefined();
  });

  it('gives a copy new ids that still match across its undo snapshots, so nothing reads as changed', async () => {
    const start = createSampleStory();
    for (const e of start.codex) e.revealed = true;
    start.codex[0]!.pinned = true;
    const r = await runTurn(start, settings, 'go', scripted([reply('Fine.')]));
    if (!r.ok) throw new Error('turn failed');
    expect(r.story.turns.at(-1)!.snapshot).not.toBeNull();
    const imported = parseSave(serializeSave([r.story]));
    if (!imported.ok) throw new Error(imported.reason);
    const copy = imported.stories[0]!;
    expect(copy.codex[0]!.id).not.toBe(r.story.codex[0]!.id);
    // Modern v0.11+ snapshots omit unchanged codex entries so large lorebooks are never multiplied across undo history.
    expect(copy.turns.at(-1)!.snapshot!.codex).toBeUndefined();
    expect(copy.turns.at(-1)!.snapshot!.cast.map((c) => c.id)).toEqual(copy.cast.map((c) => c.id));
    expect(codexChanges(copy)).toBe('');
    expect(buildStateBlock(copy)).toBe('');
    expect(buildSystem(copy)).toBe(buildSystem(r.story));
  });

  it('prunes non-latest swipe/sheet caches and enforces a snapshot byte budget while keeping at least 5 undo turns', async () => {
    const start = createSampleStory();
    start.codex = Array.from({ length: 10 }, (_, i) => ({
      id: `cx_${i}`, slug: `entry-${i}`, title: `Entry ${i}`, description: 'Lore', content: 'L'.repeat(15_000),
      category: 'lore' as const, writable: false, origin: 'author' as const, pinned: false, revealed: true, keywords: [`kw${i}`],
    }));
    let s = start;
    // Take 25 snapshots of a story with large cast bios (~450 KB/snapshot) so total exceeds 6 MB.
    s.cast = Array.from({ length: 30 }, (_, i) => ({
      ...start.cast[0]!, id: `c_${i}`, name: `Char ${i}`, isPlayer: i === 0,
      appearance: 'A'.repeat(5000), personality: 'P'.repeat(5000), notes: 'N'.repeat(5000),
    }));
    const snap = takeSnapshot(s);
    // Snapshot omits 150 KB of codex completely.
    expect(snap.codex).toBeUndefined();
    expect(JSON.stringify(snap).length).toBeLessThan(JSON.stringify(s.cast).length + 4000);

    const turns = Array.from({ length: 25 }, (_, i) => ({
      id: `t_${i}`, kind: 'action' as const, input: `Act ${i}`, narration: `Reply ${i}`,
      createdAt: i + 1, source: 'api' as const, model: 'm', usage: null, toolEvents: [], exchange: [],
      rounds: [], prefixHash: null, firstDiff: null,
      snapshot: takeSnapshot(s),
      preReplySheets: [{ id: 'sh1', name: 'Hero', aliases: [], castId: 'c_0', isProtagonist: true, text: 'S'.repeat(5000), status: 'active' as const, send: 'auto' as const, aiUpdates: true, origin: 'user' as const, updatedAt: 1 }],
      sheetUpdate: { status: 'updated' as const, changes: [], rejected: [], rawResponse: 'raw', sheets: [{ id: 'sh1', name: 'Hero', aliases: [], castId: 'c_0', isProtagonist: true, text: 'S'.repeat(5000), status: 'active' as const, send: 'auto' as const, aiUpdates: true, origin: 'user' as const, updatedAt: 1 }] },
      swipes: [{ narration: `Alt ${i}`, reasoning: null, toolEvents: [], exchange: [], rounds: [], usage: null, model: 'm', createdAt: i + 1, guidance: '', after: takeSnapshot(s) }],
    }));
    pruneSnapshots(turns);
    // Non-latest turns drop preReplySheets, non-mechanical swipe.after, and cached sheetUpdate.sheets/rawResponse.
    expect(turns[23]!.preReplySheets).toBeUndefined();
    expect(turns[23]!.swipes![0]!.after).toBeNull();
    expect(turns[23]!.sheetUpdate!.sheets).toBeUndefined();
    expect(turns[23]!.sheetUpdate!.rawResponse).toBeUndefined();
    // Latest turn keeps full swipe/sheet restore data.
    expect(turns[24]!.preReplySheets).toBeDefined();
    expect(turns[24]!.swipes![0]!.after).not.toBeNull();
    expect(turns[24]!.sheetUpdate!.sheets).toBeDefined();
    // At least the 5 newest snapshots survive, while older ones beyond the 6 MB byte cap are pruned.
    const surviving = turns.filter((t) => t.snapshot !== null);
    expect(surviving.length).toBeGreaterThanOrEqual(5);
    expect(surviving.length).toBeLessThan(20);
    for (let i = 20; i < 25; i++) expect(turns[i]!.snapshot).not.toBeNull();
  });

  it('still gives repeated stored ids in one list distinct ids on a copy', () => {
    const raw = JSON.parse(JSON.stringify(createSampleStory()));
    raw.cast[2].id = raw.cast[1].id;
    raw.codex[1].id = raw.codex[0].id;
    const copy = parseStory(raw)!;
    expect(new Set(copy.cast.map((c) => c.id)).size).toBe(copy.cast.length);
    expect(new Set(copy.codex.map((e) => e.id)).size).toBe(copy.codex.length);
  });
});
