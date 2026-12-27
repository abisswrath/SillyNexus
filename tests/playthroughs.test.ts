import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { forkStoryAtTurn } from '../src/core/actions.ts';
import { newCharacter } from '../src/core/factory.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend } from '../src/core/localStories.ts';
import { remapStoryMediaIds } from '../src/core/mediaRefs.ts';
import { openingTurn } from '../src/core/openings.ts';
import {
  absorbStory, activePlaythrough, addOpenPlaythrough, freshStart, nextPlaythroughName, openPlaythrough, playthroughList, removePlaythrough, renamePlaythrough,
} from '../src/core/playthroughs.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { runTurn } from '../src/core/runTurn.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { changePassword, createVault, openVaultWithKey, updateVault } from '../src/core/vaultCrypto.ts';
import { parseEnvelope, serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import { createMemoryBackend, createVaultStore } from '../src/core/vaultStore.ts';
import { collectMediaRefs, hydrateStory, parseSave, serializeSave } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import type { GenerateOk, Story, ToolCall } from '../src/core/types.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'test', baseUrl: OPENROUTER_BASE_URL, provider: undefined, reasoning: undefined };
const reply = (content: string, calls: ToolCall[] = []): GenerateOk => ({
  ok: true, content, request: { url: 'mock:', body: '' }, requestId: null, model: 'test', providerExtras: {},
  finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls, usage: { cost: 0.001, currency: 'USD' },
});
const call = (name: string, args: object): ToolCall => ({ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } });

function quay(extra: object = {}): Story {
  const r = parseStoryImport(JSON.stringify({ format: 'sillynexus.story', version: 3, story: {
    title: 'Quay', premise: 'The crossing.', opening: 'A boat waits.',
    packs: { sheets: true, notes: true, codex: true, narratorTools: true },
    play: { sheets: { enabled: true, updates: 'direct' } },
    codex: [{ title: 'Toll', description: 'The ferry toll.', content: 'Unpaid', category: 'record', writable: true, pinned: true }],
    cast: [{ name: 'Alex', isPlayer: true, sheet: 'Vitals:\nHP: 20/20' }, { name: 'Iria', cover: 'i.png', sheet: 'Vitals:\nHP: 8/8' }],
    ...extra,
  } }), new Map([['i.png', '1'.repeat(32)]]));
  if (!r.ok) throw new Error(r.errors.join('; '));
  return r.stories[0]!;
}

/** Plays `n` turns; each one wounds Alex by a point. */
async function play(story: Story, n: number, word = 'Rain'): Promise<Story> {
  let s = story;
  for (let i = 0; i < n; i++) {
    const hp = Number(/HP: (\d+)/.exec(sheet(s, 'Alex'))![1]) - 1;
    const queue = [reply('', [call('update_sheets', { changes: [{ character: 'Alex', section: 'Vitals', line: `HP: ${Math.max(1, hp)}/20` }] })]), reply(`${word} ${i + 1}.`)];
    const r = await runTurn(s, settings, `Step ${i + 1}`, async () => queue.shift()!);
    if (!r.ok) throw new Error('Narration failed');
    s = r.story;
  }
  return s;
}
const sheet = (s: Story, name: string) => s.sheets!.list.find((x) => x.name === name)?.text ?? '';
const reload = (s: Story) => hydrateStory(JSON.parse(JSON.stringify(s)))!;
const own = ({ playthrough: _a, playthroughs: _b, updatedAt: _c, spend: _d, ...rest }: Story) => JSON.parse(JSON.stringify(rest)) as object;

describe('playthroughs', () => {
  it('starts again from the beginning after a long run, and returns to it unchanged', async () => {
    const long = await play(quay(), 25);
    long.chapters = [{ ...({ id: 'ch_1', fromTurn: 1, toTurn: 5, title: 'One', summary: 'S', frozenAt: 1 } as unknown as Story['chapters'][number]) }];
    long.coreMemories = ['The toll was paid.'];
    long.codex.push({ ...long.codex[0]!, id: 'x_new', slug: 'mayor', title: 'Mayor', origin: 'ai' });
    long.codex[0]!.description = 'Edited by the author.';
    long.cast[1]!.portrait = '3'.repeat(32);
    const added = newCharacter({ name: 'Mara', present: true });
    long.cast.push(added);
    expect(sheet(long, 'Alex')).toContain('HP: 1/20');

    const { story: fresh, exact } = freshStart(long);
    expect(exact).toBe(true);
    expect(fresh.turns.map((t) => t.narration)).toEqual(['A boat waits.']);
    expect(sheet(fresh, 'Alex')).toContain('HP: 20/20');
    expect(fresh.cast.map((c) => [c.name, c.portrait])).toEqual([['Alex', undefined], ['Iria', '3'.repeat(32)]]);
    // An export or a duplicate keeps the starting state too.
    const copy = parseSave(serializeSave([long]));
    expect(copy.ok && sheet(freshStart(copy.stories[0]!).story, 'Alex')).toContain('HP: 20/20');
    expect(copy.ok && freshStart(copy.stories[0]!).exact).toBe(true);
    expect(fresh.codex.map((c) => [c.title, c.description])).toEqual([['Toll', 'Edited by the author.']]);
    expect([fresh.chapters, fresh.coreMemories, fresh.sheets!.history, fresh.sheets!.readToTurn]).toEqual([[], undefined, [], 0]);
    const kept = freshStart(long, true).story;
    expect(kept.cast.map((c) => [c.name, c.present])).toContainEqual(['Mara', false]);
    expect(kept.codex.map((c) => c.title)).toContain('Mayor');

    const second = reload(await addOpenPlaythrough(long, fresh, '  The kind   one '));
    expect([second.id, second.title, second.playthrough?.name]).toEqual([long.id, 'Quay', 'The kind one']);
    expect(playthroughList(second).map((p) => [p.name, p.turns, p.active])).toEqual([['Playthrough 1', 26, false], ['The kind one', 1, true]]);
    expect(second.playthroughs![0]!.last).toBe('Rain 25.');
    // Money belongs to the story, whichever run spent it.
    expect(second.spend).toEqual(long.spend);

    // Twenty near-identical snapshots do not make a closed run heavy.
    expect(second.playthroughs![0]!.data.length).toBeLessThan(JSON.stringify(long).length / 4);

    const played = await play(second, 2, 'Sun');
    const back = reload(await openPlaythrough(played, 'first'));
    expect(own(back)).toEqual(own(reload(long)));
    expect(back.spend!.narration.requests).toBe(long.spend!.narration.requests);
    const again = reload(await openPlaythrough(back, second.playthrough!.id));
    expect(own(again)).toEqual(own(reload(played)));
    expect(nextPlaythroughName(again)).toBe('Playthrough 3');
  });

  it('starts at the opening chooser, and says when the first sheets are unknown', async () => {
    const chooser = quay({ opening: undefined, openings: [{ title: 'Dawn', narration: 'Dawn breaks.' }, { title: 'Dusk', narration: 'Dusk falls.' }] });
    const begun = openingTurn(chooser, chooser.openings![1]!.id);
    if (typeof begun === 'string') throw new Error(begun);
    const { story, exact } = freshStart(await play(begun.story, 22));
    expect([story.turns, exact]).toEqual([[], true]);
    expect(sheet(story, 'Alex')).toContain('HP: 20/20');

    // A run already trimmed by an earlier version: the package still knows its sheets; without one, nothing is invented.
    const old = await play(quay(), 3);
    for (const t of old.turns) t.snapshot = null;
    expect(sheet(freshStart(old).story, 'Alex')).toContain('HP: 20/20');
    // Whoever joined later is not waiting at the start, and the player is told that the scene is a guess.
    old.cast.push(newCharacter({ name: 'Mara', present: true }));
    expect(freshStart(old)).toMatchObject({ exact: false, story: { cast: [{ name: 'Alex', present: true }, { name: 'Iria', present: false }] } });
    delete old.packageBase;
    expect(sheet(freshStart(old).story, 'Alex')).toContain('HP: 17/20');
  });

  it('branches from a message inside the same story, with its own provider cache', async () => {
    const s = await play(quay(), 3);
    const branch = await addOpenPlaythrough(s, forkStoryAtTurn(s, 1)!, 'What if');
    expect([branch.id, branch.title, branch.turns.length]).toEqual([s.id, 'Quay', 2]);
    expect(sheet(branch, 'Alex')).toContain('HP: 19/20');
    const session = (x: Story) => { const b = buildRequest(x, settings, 'Go'); return b.ok ? b.body.session_id : b.reason; };
    expect(session(branch)).not.toBe(session(s));
  });

  it('renames and deletes, and never leaves a story without a run', async () => {
    const s = await play(quay(), 1);
    let next = await addOpenPlaythrough(s, freshStart(s).story);
    next = renamePlaythrough(renamePlaythrough(next, 'first', 'Old run'), activePlaythrough(next).id, 'New run');
    expect(playthroughList(next).map((p) => p.name)).toEqual(['Old run', 'New run']);
    expect(renamePlaythrough(next, 'first', '   ').playthroughs![0]!.name).toBe('Old run');
    // Deleting the open run opens the other one.
    const left = await removePlaythrough(next, next.playthrough!.id);
    expect([left.playthrough?.name, left.turns.length, left.playthroughs]).toEqual(['Old run', 2, undefined]);
    await expect(removePlaythrough(left, 'first')).rejects.toThrow('at least one playthrough');
  });

  it('absorbs a duplicated story with its own runs and its images', async () => {
    const s = await play(quay(), 1);
    const copy = await play(quay(), 2, 'Snow');
    const twin = await addOpenPlaythrough(copy, freshStart(copy).story, 'Playthrough 1');
    const renamed = remapStoryMediaIds(twin, new Map([['1'.repeat(32), '2'.repeat(32)]]));
    const all = reload(await absorbStory(s, renamed));
    expect(playthroughList(all).map((p) => [p.name, p.turns]).sort()).toEqual([['Playthrough 1', 2], ['Playthrough 2', 1], ['Playthrough 3', 3]]);
    expect(own(all)).toEqual(own(reload(s)));
    // An image used only by a closed run still counts as used.
    expect([...collectMediaRefs(all)].sort()).toEqual(['1'.repeat(32), '2'.repeat(32)]);
    expect(all.spend!.narration.requests).toBe(s.spend!.narration.requests + twin.spend!.narration.requests);
    const snow = await openPlaythrough(all, playthroughList(all).find((p) => p.turns === 3)!.id);
    expect(snow.cast[1]!.portrait).toBe('2'.repeat(32));
  });

  it('refuses damaged data without losing anything, and never lets a file bring hidden instructions', async () => {
    const s = await play(quay(), 1);
    const two = await addOpenPlaythrough({ ...s, app_global_policy: { text: 'PRIVATE', updatedAt: 1 } }, freshStart(s).story);
    expect(two.app_global_policy?.text).toBe('PRIVATE');
    const imported = parseSave(serializeSave([two]));
    if (!imported.ok) throw new Error(imported.reason);
    const opened = await openPlaythrough(imported.stories[0]!, 'first');
    expect(opened.turns).toHaveLength(2);
    expect(opened.app_global_policy).toBeUndefined();
    const broken = { ...two, playthroughs: [{ ...two.playthroughs![0]!, data: two.playthroughs![0]!.data.slice(0, 200) }] };
    await expect(openPlaythrough(broken, 'first')).rejects.toThrow('could not be read');
  });

  it('keeps the images of closed runs when a story is encrypted, copied and reopened', async () => {
    const s = await play(quay(), 1);
    const other = freshStart(s).story;
    other.cast[1]!.portrait = undefined;
    const story = await addOpenPlaythrough(s, other);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const c = createVaultController({ store: createVaultStore(createMemoryBackend()) });
    const made = await c.create({ story, media: [{ id: '1'.repeat(32), type: 'image/png', bytes: png }], password: 'synthetic vault password', recovery: false, open: true });
    if (!made.ok) throw new Error(made.message);
    const now = () => c.getSnapshot().open!;
    // Every image got a new id on the way in; the closed run must follow it.
    const back = await openPlaythrough(now().story, 'first');
    const portrait = back.cast[1]!.portrait!;
    expect(portrait).not.toBe('1'.repeat(32));
    c.update(now().epoch, back);
    expect((await c.lock()).ok).toBe(true);
    expect((await c.unlock(made.value.id, 'synthetic vault password')).ok).toBe(true);
    expect(now().story.cast[1]!.portrait).toBe(portrait);
    const out = await c.exportForMigration(made.value.id);
    expect(out.ok && out.value.media.map((m) => m.id)).toEqual([portrait]);
  });

  it('marks the encrypted file, so a version that would drop the closed runs refuses it', async () => {
    const s = await play(quay(), 1), two = await addOpenPlaythrough(s, freshStart(s).story);
    const meta = { id: s.id, title: s.title, createdAt: s.createdAt, updatedAt: 1 }, password = 'synthetic vault password';
    const { envelope, key } = await createVault(meta, JSON.stringify({ ...s, premise: 'She wrote {"playthrough":{"id":"x"}} on the wall.' }), [], password);
    expect(envelope).not.toHaveProperty('playthroughs');
    const both = await updateVault(envelope, key, { ...meta, updatedAt: 2 }, JSON.stringify(two));
    expect(await createVault(meta, JSON.stringify(two), [], password)).toMatchObject({ envelope: { playthroughs: true } });
    const read = parseEnvelope(serializeEnvelope(await changePassword(both, password, 'another vault password')));
    if (!read.ok) throw new Error(read.message);
    expect(read.envelope).toHaveProperty('playthroughs', true);
    expect(hydrateStory(JSON.parse((await openVaultWithKey(read.envelope, key)).storyText))!.playthroughs).toHaveLength(1);
  });

  it('keeps every run and image in a story without a password', async () => {
    const s = await play(quay(), 1);
    const c = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote: null, saveDelayMs: 1 });
    await c.start();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    await c.create(s, [{ id: '1'.repeat(32), type: 'image/png', bytes: png }]);
    const open = () => c.getSnapshot().open!;
    const other = freshStart(open().story).story;
    other.cast[1]!.portrait = undefined;
    c.update(open().epoch, await addOpenPlaythrough(open().story, other));
    // Only the closed run still shows this portrait.
    expect(c.releaseMedia(open().epoch, ['1'.repeat(32)])).toEqual({ ok: true, value: 0 });
    await c.close();
    expect(c.getSnapshot().stories).toMatchObject([{ turns: 1, playthroughs: 2 }]);
    await c.open(s.id);
    expect((await openPlaythrough(open().story, 'first')).cast[1]!.portrait).toBe('1'.repeat(32));
  });
});
