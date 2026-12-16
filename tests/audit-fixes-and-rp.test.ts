import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend, type PlainStoryRemote } from '../src/core/localStories.ts';
import { computeNetPanelDiff, replayPanelActions } from '../src/core/panelActions.ts';
import { continueLast, forkStoryAtTurn, retryLast, selectSwipe } from '../src/core/actions.ts';
import { freezeChapters } from '../src/core/chapters.ts';
import { isNotesOnlyReply } from '../src/core/notes.ts';
import { openingTurn } from '../src/core/openings.ts';
import { buildHistoryPrefix, buildRequest, buildSystem } from '../src/core/prompts.ts';
import { runTurn, type Transport } from '../src/core/runTurn.ts';
import { parseStory } from '../src/core/storage.ts';
import { normalizeUsage } from '../src/core/usage.ts';
import type { Chapter, Story, StoryArc } from '../src/core/types.ts';

function replyQueue(replies: string[]): Transport {
  let i = 0;
  return async (body) => ({
    ok: true,
    content: replies[Math.min(i++, replies.length - 1)] ?? 'Fallback.',
    reasoning: null,
    usage: null,
    providerExtras: {},
    model: body.model,
    finishReason: 'stop',
    requestId: null,
    request: { url: 'http://127.0.0.1/mock', body: JSON.stringify(body) },
  });
}

const testSettings = { ...DEFAULT_SETTINGS, model: 'test-model', provider: undefined, reasoning: undefined, historyLimit: 0 };

function makeRemoteMock() {
  const stories = new Map<string, Story>();
  const deleted = new Map<string, number>();
  let failNextPutStatus: number | null = null;

  const remote: PlainStoryRemote = {
    async listPlainStories() {
      return {
        ok: true,
        stories: [...stories.values()].map((s) => ({ id: s.id, title: s.title, createdAt: s.createdAt, updatedAt: s.updatedAt, turns: s.turns.length })),
        deleted: [...deleted.entries()].map(([id, at]) => ({ id, at })),
      };
    },
    async getPlainStory(id) {
      const s = stories.get(id);
      return s ? { ok: true, story: structuredClone(s) } : { ok: false, status: 404, message: 'Not found' };
    },
    async putPlainStory(id, story) {
      if (failNextPutStatus !== null) {
        const status = failNextPutStatus;
        failNextPutStatus = null;
        return { ok: false, status, message: `HTTP ${status}` };
      }
      const typed = story as Story;
      deleted.delete(id);
      stories.set(id, structuredClone(typed));
      return { ok: true, updatedAt: typed.updatedAt };
    },
    async deletePlainStory(id) {
      stories.delete(id);
      deleted.set(id, Date.now());
      return { ok: true, status: 200 };
    },
    async missingPlainMedia() { return { ok: true, missing: [] }; },
    async putPlainMedia() { return true; },
    async getPlainMedia() { return null; },
  };

  return {
    remote,
    stories,
    deleted,
    failNextPut(status: number) { failNextPutStatus = status; },
  };
}

describe('F01: localStories durable pending edits & conflict preservation', () => {
  it('preserves local edit A after 503 upload failure even when remote receives newer edit B', async () => {
    const backend = createMemoryLocalStoryBackend();
    const mock = makeRemoteMock();
    const ctl = createLocalStoryController({ backend, remote: mock.remote, saveDelayMs: 5 });
    ctl.setRemote(true);

    const s = createSampleStory();
    s.title = 'Base Title';
    const created = await ctl.create(s, [], true);
    expect(created.ok).toBe(true);
    const id = created.ok ? created.value : '';

    // Simulate 503 on local edit A
    mock.failNextPut(503);
    const open = ctl.getSnapshot().open!;
    const revA = open.story.updatedAt + 100;
    ctl.update(open.epoch, { ...open.story, title: 'Local Edit A', updatedAt: revA });
    await ctl.flush();
    await new Promise((r) => setTimeout(r, 25));

    // Another device writes newer edit B to server
    const remoteB = structuredClone(mock.stories.get(id)!);
    remoteB.title = 'Remote Edit B';
    remoteB.updatedAt = revA + 500;
    mock.stories.set(id, remoteB);

    // Sync MUST NOT overwrite Local Edit A with Remote Edit B
    await ctl.sync();
    const storedAfterSync = await backend.getStory(id);
    expect(storedAfterSync?.title).toBe('Local Edit A');
    expect(ctl.getSnapshot().open?.story.title).toBe('Local Edit A');
    expect(ctl.getSnapshot().open?.newer).toBe(true);

    // Closing, syncing again, and reopening still preserves Local Edit A
    await ctl.close();
    await ctl.sync();
    expect((await backend.getStory(id))?.title).toBe('Local Edit A');
    await ctl.open(id);
    expect(ctl.getSnapshot().open?.story.title).toBe('Local Edit A');
    expect(ctl.getSnapshot().open?.newer).toBe(true);
  });

  it('preserves local edit A after 503 when remote tombstones the story', async () => {
    const backend = createMemoryLocalStoryBackend();
    const mock = makeRemoteMock();
    const ctl = createLocalStoryController({ backend, remote: mock.remote, saveDelayMs: 5 });
    ctl.setRemote(true);

    const s = createSampleStory();
    s.title = 'Base';
    const created = await ctl.create(s, [], true);
    const id = created.ok ? created.value : '';

    mock.failNextPut(503);
    const open = ctl.getSnapshot().open!;
    const revA = open.story.updatedAt + 100;
    ctl.update(open.epoch, { ...open.story, title: 'Unsynced Local A', updatedAt: revA });
    await ctl.flush();
    await new Promise((r) => setTimeout(r, 25));

    // Remote device deletes the story with a newer tombstone
    mock.stories.delete(id);
    mock.deleted.set(id, revA + 500);

    await ctl.sync();
    expect((await backend.getStory(id))?.title).toBe('Unsynced Local A');
    expect(ctl.getSnapshot().open?.story.title).toBe('Unsynced Local A');
    expect(ctl.getSnapshot().open?.newer).toBe(true);
  });
});

describe('F04 & F05: panelActions primary stat diff, locked duplicates, and drop quantities', () => {
  it('diffs primary stat value in "Strength 12 (+1 melee)" instead of trailing bonus (F04)', () => {
    const base = 'Attributes:\nUnspent points: 2\nStrength: 12 (+1 melee)\n';
    const played = replayPanelActions(base, [{ id: 'a1', type: 'point', name: 'Strength', by: 1 }]);
    expect(played.text).toContain('Strength: 13 (+1 melee)');
    const diff = computeNetPanelDiff(base, played.text);
    expect(diff.points).toEqual([{ name: 'Strength', from: 12, to: 13 }]);
  });

  it('respects locked duplicate slots and reports multi-unit dropped quantities (F05)', () => {
    const base = [
      'Equipment:',
      '!Left hand: Gold Ring',
      'Right hand: Gold Ring',
      '',
      'Inventory:',
      'Health Potion x4',
    ].join('\n');

    const played = replayPanelActions(base, [
      { id: 'u1', type: 'unequip', item: 'Gold Ring' },
      { id: 'd1', type: 'drop', item: 'Health Potion' },
      { id: 'd2', type: 'drop', item: 'Health Potion' },
    ]);

    expect(played.droppedNotices).toEqual([]);
    expect(played.text).toContain('!Left hand: Gold Ring');
    expect(played.text).not.toContain('Right hand: Gold Ring');
    expect(played.text).toContain('Health Potion x2');

    const diff = computeNetPanelDiff(base, played.text);
    expect(diff.unequip).toEqual(['Gold Ring']);
    expect(diff.drop).toEqual(['Health Potion x2']);
  });
});

describe('F07 & F08: Extend Sheet AI cursor and swipe lore/failed sheet restoration', () => {
  it('rewinds readToTurn on Extend and restores per-swipe lore without advancing cursor on failed Sheet AI', async () => {
    const s = createSampleStory();
    s.turns = [];
    s.codex = [
      { id: 'x1', slug: 'tower', title: 'Watchtower', description: '', content: 'Tower v1', category: 'location', writable: true, origin: 'author', pinned: false, revealed: true, keywords: ['tower'] },
    ];
    s.sheets = {
      settings: { enabled: true, updates: 'every', every: 3, model: '', maxTokens: '', others: true, narrate: true },
      list: [], excluded: [], readToTurn: 0, history: [], pendingActions: [], manualFixes: [],
    };
    const transport = replyQueue(['First reply.', 'Extended fragment.', 'Second reply.']);
    const r1 = await runTurn(s, testSettings, 'I walk to the tower.', transport);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    // Simulate turn 0 already read by Sheet AI, then Extend -> readToTurn must rewind to 0 (F07)
    r1.story.sheets!.readToTurn = 1;
    const ext = await continueLast(r1.story, testSettings, transport);
    expect(ext.ok).toBe(true);
    if (!ext.ok) return;
    expect(ext.story.sheets!.readToTurn).toBe(0);

    // Edit codex, retry (creating swipe 1 with new lore), mark swipe 0 sheetUpdate as failed, then switch back to swipe 0 (F08)
    r1.story.turns[0]!.sheetUpdate = { status: 'failed', changes: [], rejected: [], sheets: [] };
    r1.story.codex[0]!.content = 'Tower v2 edited';
    const ret = await retryLast(r1.story, testSettings, transport);
    expect(ret.ok).toBe(true);
    if (!ret.ok) return;
    expect(ret.story.turns[0]!.lore?.[0]).toContain('Tower v2 edited');

    const back = selectSwipe(ret.story, 0, 0);
    expect(back).not.toBeNull();
    expect(back!.turns[0]!.lore?.[0]).toContain('Tower v1');
    expect(back!.sheets!.readToTurn).toBe(0);
  });
});

describe('F09, F12, F17, F20, F21: persistence, arc safety, cache aliases, openings, and notes-only replies', () => {
  it('keeps the newest 200 sheet history entries and preserves protagonist beyond MAX_CAST (F09)', () => {
    const s = createSampleStory();
    s.cast = Array.from({ length: 42 }, (_, idx) => ({
      id: `c_${idx}`, name: `Char ${idx}`, role: '', appearance: '', personality: '', notes: '',
      present: false, hue: 10, isPlayer: idx === 41, sheet: { stats: [], inventory: [], skills: [], custom: '' },
    }));
    s.sheets = {
      settings: { enabled: true, updates: 'every', every: 3, model: '', maxTokens: '', others: true, narrate: true },
      list: [{ id: 'sh_1', name: 'Hero', aliases: [], castId: null, text: 'HP: 10', status: 'active', send: 'auto', aiUpdates: true, origin: 'user', updatedAt: 1 }],
      excluded: [], readToTurn: 0, pendingActions: [], manualFixes: [],
      history: Array.from({ length: 205 }, (_, idx) => ({
        id: `sc_${idx + 1}`, at: idx + 1, sheetId: 'sh_1', sheetName: 'Hero', by: 'ai' as const, result: 'changed' as const, after: `Entry ${idx + 1}`,
      })),
    };
    const parsed = parseStory(JSON.parse(JSON.stringify(s)));
    expect(parsed!.cast.some((c) => c.isPlayer)).toBe(true);
    expect(parsed!.sheets!.history).toHaveLength(200);
    expect(parsed!.sheets!.history[0]!.after).toBe('Entry 6');
    expect(parsed!.sheets!.history.at(-1)!.after).toBe('Entry 205');
  });

  it('rejects a stale Part if a source chapter was edited concurrently (F12)', () => {
    const s = createSampleStory();
    const ch1: Chapter = { id: 'ch_1', number: 1, title: 'Ch 1', summary: 'Original summary', fromTurn: 0, toTurn: 5, frozenAt: 1 };
    s.chapters = [{ ...ch1, summary: 'User edited summary!' }];
    const arc: StoryArc = { id: 'arc_1', number: 1, title: 'Part 1', summary: 'Stale arc', fromTurn: 0, toTurn: 5, chapters: [ch1], createdAt: 2 };
    const frozen = freezeChapters(s, [], { arc, chapterIds: ['ch_1'] });
    expect(frozen.arcFrozen).toBeUndefined();
    expect(frozen.discarded).toContain('edited');
    expect(frozen.story.chapters[0]!.summary).toBe('User edited summary!');
  });

  it('normalizes DeepSeek and NanoGPT cache read aliases without double summing (F17)', () => {
    const u1 = normalizeUsage({ prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 800 });
    expect(u1?.cacheReadTokens).toBe(800);
    const u2 = normalizeUsage({ prompt_tokens: 1000, completion_tokens: 100 }, { x_nanogpt_pricing: { cacheReadInputTokens: 750 } });
    expect(u2?.cacheReadTokens).toBe(750);
  });

  it('resolves {{user}} in authored openings (F20) and hides notes-only replies from history (F21)', () => {
    const s = createSampleStory();
    s.turns = [];
    s.cast = [{ id: 'c_p', name: 'Aiden', role: 'Scout', appearance: '', personality: '', notes: '', present: true, hue: 200, isPlayer: true, sheet: { stats: [], inventory: [], skills: [], custom: '' } }];
    s.openings = [{ id: 'op_1', title: 'Intro', narration: 'Welcome back, {{user}}.' }];
    const res = openingTurn(s, 'op_1');
    expect(typeof res !== 'string' && res.turn.narration).toBe('Welcome back, Aiden.');

    expect(isNotesOnlyReply('<notes>Secret twist: Mara is the spy.</notes>')).toBe(true);
    expect(isNotesOnlyReply('She nods.\n<notes>plan</notes>')).toBe(false);

    s.turns = [{
      id: 't1', kind: 'action', input: 'Hello', narration: '<notes>Secret twist</notes>',
      createdAt: 1, source: 'api', model: 'm', usage: null, toolEvents: [], exchange: [], snapshot: null, rounds: [], prefixHash: null, firstDiff: null,
    }];
    const prefix = buildHistoryPrefix(s, testSettings);
    expect(prefix.messages.some((m) => m.role === 'assistant')).toBe(false);
  });
});

describe('RP enhancements: Continue world-only, temporary scene direction, and zero-inference branching', () => {
  it('supports independent world-only Continue control and volatile sceneDirection with auto-clear', async () => {
    const s = createSampleStory();
    s.play = { ...s.play!, continueControl: 'world' };
    expect(buildSystem(s)).toContain('advance ONLY the world and other characters');

    const sysBefore = buildSystem(s);
    s.sceneDirection = { text: 'Keep suspense high; let Mara hesitate.', scope: 'next_turn' };
    // Volatile tail only: system prompt stays byte-identical (0 cache invalidation)
    expect(buildSystem(s)).toBe(sysBefore);

    const req = buildRequest(s, testSettings, 'I knock on the door.');
    expect(req.ok && String(req.body.messages.at(-1)!.content)).toContain('[Temporary scene direction: Keep suspense high; let Mara hesitate.]');

    const transport = replyQueue(['Mara opens the door slowly.']);
    const ran = await runTurn(s, testSettings, 'I knock on the door.', transport);
    expect(ran.ok).toBe(true);
    if (ran.ok) {
      expect(ran.story.sceneDirection).toBeUndefined();
    }
  });

  it('forks a story cleanly at any turn with a retained snapshot at zero inference cost', async () => {
    const s = createSampleStory();
    s.turns = [];
    const transport = replyQueue(['Turn 1 scene.', 'Turn 2 scene.']);
    const r1 = await runTurn(s, testSettings, 'Enter tavern.', transport);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const r2 = await runTurn(r1.story, testSettings, 'Fight guard.', transport);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;

    const branch = forkStoryAtTurn(r2.story, 0);
    expect(branch).not.toBeNull();
    expect(branch!.id).not.toBe(r2.story.id);
    expect(branch!.turns).toHaveLength(1);
    expect(branch!.turns[0]!.narration).toBe('Turn 1 scene.');
    expect(branch!.spend).toBeUndefined();
  });
});
