import { describe, expect, it } from 'vitest';
import {
  applySheetOps,
  applySheetUpdate,
  defaultStorySheets,
  editSheetEntry,
  mergeManualEdits,
  migrateLegacyMechanics,
  parseSheet,
  readSheetUpdate,
  selectSceneSheets,
  sheetContent,
  sheetContextText,
  undoSheetChange,
  wakeWaitingSheets,
} from '../src/core/sheets.ts';
import {
  afterUpdate,
  buildSheetUpdateRequest,
  estimateNextSheetUpdate,
  executeSheetUpdate,
  planPendingSheets,
  resolveSheetAiPricing,
  sheetsReadTo,
  shouldAutoRunSheetAi,
} from '../src/core/sheetAi.ts';
import { DEFAULT_SETTINGS, defaultMemory } from '../src/core/defaults.ts';
import { buildArcRequest, buildChapterRequest } from '../src/core/chapters.ts';
import { buildMediaRequest } from '../src/core/mediaPicker.ts';
import { authoredOpening, newCharacter } from '../src/core/factory.ts';
import { parseMenuBlock } from '../src/core/menus.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { buildRequest, prefixHash } from '../src/core/prompts.ts';
import { runTurn, undoLast, type RunResult, type Transport } from '../src/core/runTurn.ts';
import { continueLast, deleteFrom, deleteMessage, editTurn, forkStoryAtTurn, retryFrom, retryLast, selectSwipe } from '../src/core/actions.ts';
import { parseSave, serializeSave } from '../src/core/storage.ts';
import { createSheet, defaultMechanics } from '../src/core/mechanics/index.ts';
import type { Character, GenerateOk, Story, TextSheet } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';
import { applyBuiltSheets, applyReconciliation, reconcileSheets, reconciliationPages, sheetDifferences } from '../src/core/sheetReconcile.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };

const okReply = (content: string, model = settings.model): GenerateOk => ({
  ok: true,
  content,
  model,
  finishReason: 'stop',
  usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160, cost: 0.0002 },
  providerExtras: {},
  requestId: null,
  request: { url: 'mock:', body: '' },
});

function makeHeroSheet(text: string): TextSheet {
  return {
    id: 'sh_hero',
    name: 'Kael',
    aliases: ['The Wanderer'],
    castId: null,
    isProtagonist: true,
    text,
    status: 'active',
    send: 'auto',
    aiUpdates: true,
    origin: 'user',
    updatedAt: 1,
  };
}

describe('Gameplay records', () => {
  it('keeps stats, counted items, skills, spells and special actions separate through editing, refresh and undo', () => {
    const source = 'Vitales:\r\nHP: 8/10\r\nInventario:\r\n[Rare] Vial (x3) - sealed\r\nHabilidades:\r\nHide (I): brief cover\r\nHechizos:\r\nMist (I): 2 MP\r\nAcciones especiales:\r\nDash: 4 Focus\r\nNotas:\r\nA private oath.';
    const updated = editSheetEntry(source, 'Spells', 0, { section: 'Spells', name: 'Mist', tag: 'II', detail: '3 MP' });
    expect(updated).toBe(source.replace('Mist (I): 2 MP', 'Mist (II): 3 MP'));
    const hero = { ...makeHeroSheet(updated), ...sheetContent(updated) };
    expect(hero.records).toEqual({
      stats: [{ section: 'Vitals', name: 'HP', value: '8', max: '10' }],
      inventory: [{ section: 'Inventory', name: 'Vial', quantity: 3, tag: 'Rare', detail: 'sealed' }],
      abilities: [
        { section: 'Skills', name: 'Hide', tag: 'I', detail: 'brief cover' },
        { section: 'Spells', name: 'Mist', tag: 'II', detail: '3 MP' },
        { section: 'Special actions', name: 'Dash', detail: '4 Focus' },
      ],
    });
    const reply = applySheetUpdate('## Kael\nSpells:\nMist (III): 4 MP\nSpecial actions:\n+ Leap (I): 3 Focus\nNotes:\n+ Add a memory', [hero]);
    expect(reply.sheets[0]?.records?.abilities[1]).toMatchObject({ tag: 'III', detail: '4 MP' });
    expect(reply.sheets[0]?.records?.abilities.at(-1)).toMatchObject({ section: 'Special actions', name: 'Leap' });
    expect(reply.sheets[0]?.text).not.toContain('Add a memory');
    expect(reply.rejected).toHaveLength(1);
    const undo = undoSheetChange(reply.sheets, reply.changes, reply.changes.find(c => c.result === 'changed')!.id);
    expect(undo.ok && undo.sheets[0]?.records?.abilities[1]).toMatchObject({ tag: 'II', detail: '3 MP' });
    expect(() => editSheetEntry(updated, 'Inventory', 0, { section: 'Inventory', name: 'Vial', quantity: 0 })).toThrow(/quantity/);
  });

  it('retains unfiled data locally, inherits old skill privacy rules and prevents off-topic AI records', async () => {
    const story = createSampleStory();
    const hero = makeHeroSheet('Vitals:\nHP: 7/10\nBackstory: Unfiled\nSkills:\nScout\nSpells:\nHush\nNotes:\nPrivate note\nQuest log:\nA secret map');
    hero.context = { rules: [{ section: 'Skills', mode: 'never' }] };
    story.sheets = { ...defaultStorySheets(true), list: [hero] };
    const saved = hydrateStory(structuredClone(story))!;
    expect(saved.sheets!.list[0]!.text).toContain('Private note');
    expect(sheetContextText(saved.sheets!.list[0]!, true, '')).toBe('Vitals:\nHP: 7/10');
    const r = await executeSheetUpdate(saved, 0, 1, settings.baseUrl, { includeUsage: true, fallbackModel: 'test', generate: async body => {
      expect(body.messages[1]!.content).not.toMatch(/Unfiled|Scout|Hush|Private note|A secret map/);
      return okReply('## Kael\nVitals:\nHP: 6/10\nSpells:\n+ Charm\nBiography:\n+ Born at sea\n## Ada (new)\nNotes:\n+ Just passing through');
    } });
    expect(r.record.sheets).toHaveLength(1);
    expect(r.record.sheets?.[0]?.text).toBe(hero.text.replace('7/10', '6/10'));
    expect(r.record.rejected.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps traits in words, sale marks and items that share a base name', () => {
    const text = 'Attributes:\nRace: Human+\nResistances: None yet\nBiography: Born at sea\nInventory:\nPotion x2 (to sell)\nArrow (fire) x3\nArrow (ice) x2';
    expect(sheetContextText({ text }, true, '')).toBe(text.replace('\nBiography: Born at sea', ''));
    expect(sheetContent(text).records?.inventory[0]).toMatchObject({ name: 'Potion', quantity: 2, forSale: true });
    expect(editSheetEntry(text, 'Inventory', 0, { section: 'Inventory', name: 'Potion', quantity: 5, forSale: true })).toContain('Potion x5 (to sell)');
    expect(editSheetEntry(text, 'Inventory', 1, { section: 'Inventory', name: 'Arrow (fire)', quantity: 1 })).toContain('Arrow (fire) x1\nArrow (ice) x2');
    expect(editSheetEntry(text, 'Inventory', undefined, { section: 'Inventory', name: 'Arrow (stone)', quantity: 1 })).toContain('Arrow (stone) x1');
    expect(() => editSheetEntry(text, 'Inventory', undefined, { section: 'Inventory', name: 'Arrow (ice)', quantity: 1 })).toThrow(/already in this section/);
  });

  it('carries reconciled values through Undo of the last turn', async () => {
    const story = createSampleStory();
    story.sheets = { ...defaultStorySheets(true), list: [makeHeroSheet('Money:\nGold: 50\nVitals:\nHP: 10/10')] };
    const turn = await runTurn(story, settings, 'Wait.', async () => okReply('Quiet.'));
    if (!turn.ok) throw new Error('Turn failed');
    const list = [{ ...turn.story.sheets!.list[0]!, text: 'Money:\nGold: 12\nVitals:\nHP: 4/10' }];
    const fixed = applyReconciliation(turn.story, { sheets: list, changes: [], skipped: [] });
    expect(undoLast(fixed)!.sheets!.list[0]!.text).toBe(list[0]!.text);
    turn.story.sheets!.pendingActions = [{ id: 'p', type: 'drop', item: 'Map' }];
    const refused = await reconcileSheets(turn.story, settings.baseUrl, { includeUsage: true, signal: new AbortController().signal,
      onProgress: () => {}, onRequest: () => {}, generate: async () => { throw new Error('Paid for nothing'); } });
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('protagonist panel') });
  });

  it('does not read the story again after Undo when corrected or rebuilt sheets had covered it', async () => {
    const story = createSampleStory();
    story.sheets = { ...defaultStorySheets(true), list: [makeHeroSheet('Money:\nGold: 50\nVitals:\nHP: 10/10')] };
    const turn = await runTurn(story, settings, 'Wait.', async () => okReply('A stone hits you.'));
    if (!turn.ok) throw new Error('Turn failed');
    const hero = turn.story.sheets!.list[0]!;
    hero.text = hero.text.replace('10/10', '6/10');
    const sheets = [{ ...hero, text: hero.text.replace('50', '12') }];
    for (const saved of [applyReconciliation(turn.story, { sheets, changes: [], skipped: [] }), applyBuiltSheets(turn.story, { sheets, changes: [] })]) {
      expect(saved.sheets).toMatchObject({ readToTurn: 2, list: [{ text: 'Money:\nGold: 12\nVitals:\nHP: 6/10' }] });
      expect(undoLast(saved)!.sheets).toMatchObject({ readToTurn: 1, list: [{ text: 'Money:\nGold: 12\nVitals:\nHP: 10/10' }] });
    }
  });

  it('shows only changed fields in a review, retaining duplicates and grouping by section', () => {
    expect(sheetDifferences('HP: 8/10\nInventory:\nOil x2\nOil x1\nMoney:\nGold: 15', 'HP: 8/10\nInventory:\nOil x1\nMap\nMoney:\nGold: 8')).toEqual([
      { section: 'Inventory', before: 'Oil x2\nOil x1', after: 'Oil x1' },
      { section: 'Inventory', before: '', after: 'Map' },
      { section: 'Money', before: 'Gold: 15', after: 'Gold: 8' },
    ]);
  });
});

describe('Full-story sheet reconciliation', () => {
  it('reads the selected story from the first frozen turn, stages final values across pages, and offers one undo per sheet', async () => {
    const story = createSampleStory(false);
    story.turns = Array.from({ length: 14 }, (_, i) => authoredOpening(`Visible part ${i}. ${'word '.repeat(740)}<notes>hidden note</notes>`));
    story.chapters = [{ id: 'ch_1', fromTurn: 0, toTurn: 7, title: 'First', number: 1, summary: 'short summary', frozenAt: 1 }];
    story.sheets = { ...defaultStorySheets(true), readToTurn: 14, list: [makeHeroSheet('Money:\nGold: 8\n!Gems: 2\nInventory:\nApple x3\nRope x2')] };
    const initial = structuredClone(story);
    const pages = reconciliationPages(story);
    expect(pages).toHaveLength(2);
    const seen: string[] = [];
    const result = await reconcileSheets(story, settings.baseUrl, {
      signal: new AbortController().signal, includeUsage: true, onProgress: () => {}, onRequest: () => {},
      generate: async body => {
        seen.push(body.messages[1]!.content);
        return okReply(seen.length === 1
          ? '## Kael\nMoney:\nGold: 15\nGems: 0\n- Gold: 2\nInventory:\n+ Apple x3\n+ Map\n- Rope x2'
          : '## Kael\nMoney:\nGold: 12');
      },
    });
    expect(story).toEqual(initial);
    expect(seen[0]).toContain('Visible part 0.');
    expect(seen[1]).toContain('Visible part 13.');
    expect(seen[1]).toContain('Gold: 15');
    expect(seen.join('')).not.toMatch(/hidden note|short summary/);
    if (!result.ok) throw new Error(result.error);
    expect(result.preview.skipped).toHaveLength(3);
    const after = applyReconciliation(story, result.preview);
    expect(after.sheets!.list[0]!.text).toContain('Gold: 12\n!Gems: 2');
    expect(after.sheets!.list[0]!.text).toMatch(/Apple x3\nMap$/);
    expect(after.sheets!.history).toHaveLength(1);
    const reloaded = hydrateStory(structuredClone(after))!.sheets!;
    const undo = undoSheetChange(reloaded.list, reloaded.history, reloaded.history[0]!.id);
    expect(undo.ok && undo.sheets[0]!.text).toBe(story.sheets.list[0]!.text);
  });

  it('leaves a part without a usable answer unread, and counts "50 gold" as the same balance', async () => {
    const s = createSampleStory();
    s.turns.push(authoredOpening('a'.repeat(42000)));
    s.sheets = { ...defaultStorySheets(true), manualFixes: ['Kael: HP 3'], list: [makeHeroSheet('Money:\n50 gold')] };
    const run = (answers: string[]) => reconcileSheets(s, settings.baseUrl, {
      signal: new AbortController().signal, includeUsage: true, onProgress: () => {}, onRequest: () => {}, generate: async () => okReply(answers.shift()!),
    });
    const result = await run(['## Kael\nMoney:\nGold: 45', 'I think all is well.', '## Nobody at all\nMoney:\nGold: 1']);
    if (!result.ok) throw new Error(result.error);
    expect(result.preview).toMatchObject({ incomplete: { done: 1, total: 3, reason: 'Parts 2, 3 gave no usable answer.' }, changes: [{ after: 'Money:\ngold: 45' }] });
    expect(applyReconciliation(s, result.preview).sheets).toMatchObject({ readToTurn: 0, manualFixes: ['Kael: HP 3'] });
    expect(await run(['?', '?', '?'])).toMatchObject({ ok: false });
    const [then, mine, theirs] = ['50 gold', '60 gold', 'gold: 45'].map(m => ({ ...s.sheets!.list[0]!, text: `Money:\n${m}` }));
    expect(mergeManualEdits([then!], [mine!], [theirs!])[0]!.text).toBe('Money:\n60 gold');
    expect(applySheetOps('Money:\n50 gold', [{ op: 'add', section: 'Money', line: '5 gold' }]).text).toBe('Money:\ngold: 55');
  });

  it('keeps the parts already read when a later one fails, and proposes nothing when none finished', async () => {
    const s = createSampleStory();
    s.turns.push(authoredOpening('a'.repeat(42000)));
    s.sheets = { ...defaultStorySheets(true), list: [makeHeroSheet('Money:\nGold: 8')] };
    for (const cancel of [true, false]) {
      const controller = new AbortController();
      let sent = 0;
      const result = await reconcileSheets(s, settings.baseUrl, {
        signal: controller.signal, includeUsage: true, onProgress: () => {},
        onRequest: () => { sent++; if (cancel) controller.abort(); },
        generate: async () => sent ? { ok: false, error: { code: 'timeout', message: 'Timed out' } } : okReply('## Kael\nMoney:\nGold: 9'),
      });
      expect(result.ok).toBe(!cancel);
      if (result.ok) {
        expect(result.preview).toMatchObject({ incomplete: { done: 1, total: 3 }, changes: [{ after: 'Money:\nGold: 9' }] });
        expect(applyReconciliation(s, result.preview).sheets).toMatchObject({ readToTurn: 0, list: [{ text: 'Money:\nGold: 9' }] });
      }
      expect(sent).toBe(cancel ? 1 : 2);
      expect(s.sheets.list[0]!.text).toContain('Gold: 8');
      expect(s.sheets.readToTurn).toBe(0);
    }
  });
});

describe('Taking back a reply, or adding to it', () => {
  const start = (every?: number): Story => {
    const story = createSampleStory(), st = defaultStorySheets(true);
    story.sheets = { ...st, readToTurn: story.turns.length, list: [makeHeroSheet('Vitals:\nHP: 20/20')],
      settings: { ...st.settings, ...(every ? { updates: 'interval' as const, every } : {}) } };
    return story;
  };
  const done = (r: RunResult): Story => {
    if (!r.ok) throw new Error(r.aborted ? 'aborted' : r.message);
    return r.story;
  };
  const says = (text: string): Transport => async () => okReply(text);
  const play = async (story: Story, text: string) => done(await runTurn(story, settings, 'I hold on.', says(text)));
  const reopen = (story: Story) => {
    const save = parseSave(serializeSave([story]));
    if (!save.ok) throw new Error('Save failed');
    return save.stories[0]!;
  };
  /** One Sheet AI update, saved as the app saves it. `now` is the story by the time the answer arrives. */
  const update = async (read: Story, answer: string, now = read) => {
    const plan = planPendingSheets(read);
    let sent = '';
    const { record } = await executeSheetUpdate(read, plan.fromTurn, plan.toTurn, settings.baseUrl, {
      includeUsage: true, fallbackModel: settings.model, generate: async (body) => { sent = body.messages[1]!.content ?? ''; return okReply(answer); },
    });
    const id = read.turns[plan.toTurn - 1]!.id;
    const story: Story = {
      ...now,
      sheets: { ...now.sheets!, list: record.sheets!, ...sheetsReadTo(read, now, plan.toTurn), history: [...now.sheets!.history, ...record.changes] },
      turns: now.turns.map((t) => (t.id !== id ? t : {
        ...t, sheetUpdate: { ...record, sheets: undefined }, swipes: t.swipes?.map((sw, i) => (i === t.swipeIndex ? { ...sw, sheetUpdate: record } : sw)),
      })),
    };
    return { story, passage: sent.slice(sent.indexOf('PASSAGE')) };
  };
  const sheetNames = (story: Story | null) => story!.sheets!.list.map((s) => s.name);

  it('keeps the characters and sheets the player added or deleted since, and leaves a branch as it was', async () => {
    const base = start(), oren = base.cast.find((c) => c.name === 'Oren Vale')!;
    const sheet = (c: Character): TextSheet => ({ ...makeHeroSheet('Vitals:\nHP: 8/8'), id: `sh_${c.id}`, name: c.name, castId: c.id, aliases: [], isProtagonist: false });
    base.sheets!.list.push(sheet(oren));
    const played = await play(await play(base, 'The ladder creaks.'), 'A captain waves from the pier.');
    const captain = newCharacter({ name: 'Rourke', present: true });
    const edited: Story = {
      ...played, cast: [...played.cast.filter((c) => c.id !== oren.id), captain],
      sheets: { ...played.sheets!, list: [...played.sheets!.list.filter((s) => s.castId !== oren.id), sheet(captain)] },
    };
    const names = (story: Story | null) => [story!.cast.map((c) => c.name), sheetNames(story)];
    let sent = '';
    const retry = done(await retryLast(edited, settings, async (body) => { sent = JSON.stringify(body); return okReply('Another captain.'); }));
    expect(sent).toContain('Rourke');
    for (const story of [
      undoLast(edited), retry, selectSwipe(retry, 2, 0), done(await retryFrom(edited, 1, settings, says('The ladder holds.'))),
      deleteMessage(edited, 2, 'reply'), deleteFrom(edited, 2), deleteFrom(edited, 1, 'reply'),
    ]) expect(names(story)).toEqual(names(edited));
    expect(names(forkStoryAtTurn(edited, 1))).toEqual(names(base));
  });

  it('drops a sheet with the reply that started it and shows it again with that version', async () => {
    const { story } = await update(await play(start(), 'Mira steps out.'), '## Mira (new)\nVitals:\nHP: 14/14');
    const retry = done(await retryLast(story, settings, says('Nobody is there.')));
    for (const s of [undoLast(story), retry, deleteMessage(story, 1, 'reply'), deleteFrom(await play(story, 'She waits.'), 1, 'reply')]) expect(sheetNames(s)).toEqual(['Kael']);
    expect(sheetNames(selectSwipe(retry, 1, 0))).toEqual(['Kael', 'Mira']);
    expect(sheetNames(undoLast(await play(story, 'She waits.')))).toEqual(['Kael', 'Mira']);
  });

  it('reads the earlier replies again when Undo, Retry or Delete takes back the update that had read them', async () => {
    let story = start(3);
    for (const text of ['The first blow lands.', 'The second blow lands.', 'The third blow lands.']) story = await play(story, text);
    const read = reopen((await update(story, '## Kael\nVitals:\nHP: 5/20')).story);
    expect(read.sheets).toMatchObject({ readToTurn: 4, list: [{ text: 'Vitals:\nHP: 5/20' }] });
    const retry = done(await retryLast(read, settings, says('The third blow misses.')));
    for (const s of [undoLast(read), retry, deleteMessage(read, 3, 'reply'), deleteFrom(read, 3)]) {
      expect(s!.sheets).toMatchObject({ readToTurn: 1, list: [{ text: 'Vitals:\nHP: 20/20' }] });
    }
    expect((await update(retry, 'No changes.')).passage).toMatch(/first blow[^]*second blow[^]*misses/);
    expect(selectSwipe(retry, 3, 0)!.sheets).toMatchObject({ readToTurn: 4, list: [{ text: 'Vitals:\nHP: 5/20' }] });
    const earlier = done(await retryFrom(await play(read, 'Silence.'), 3, settings, says('The third blow misses.')));
    expect(selectSwipe(earlier, 3, 0)!.sheets).toMatchObject({ readToTurn: 4, list: [{ text: 'Vitals:\nHP: 5/20' }] });
    // Nothing is read twice when the update had changed nothing.
    expect(undoLast((await update(story, 'No changes.')).story)!.sheets!.readToTurn).toBe(3);
    // A story saved before 0.22.0 does not know how far it had read.
    for (const t of read.turns) delete t.snapshot?.readToTurn;
    expect(undoLast(read)!.sheets!.readToTurn).toBe(3);
  });

  it('does not read later replies twice when an earlier one is deleted', async () => {
    let story = start(3);
    for (const text of ['One.', 'Two.', 'Three.', 'Four.']) story = await play(story, text);
    const { story: read } = await update(story, '## Kael\nVitals:\nHP: 5/20');
    const noReply = deleteMessage(read, 1, 'reply')!;
    expect(planPendingSheets(noReply).waitingTurns).toBe(0);
    const early = await play((await update(await play(start(3), 'One.'), 'No changes.')).story, 'Two.');
    const late = (await update(await play(early, 'Three.'), '## Kael\nVitals:\nHP: 5/20')).story;
    const shorter = undoLast(deleteMessage(deleteMessage(late, 1, 'reply')!, 1)!)!;
    expect((await update(shorter, 'No changes.')).passage).toContain('Two.');
  });

  it('reads only what Extend added to a reply it had already read', async () => {
    const extend = async (story: Story) => done(await continueLast(story, settings, says('Mara drags you away.')));
    const first = await play(start(), 'The blow costs you five.');
    const { story: read } = await update(first, '## Kael\nVitals:\nHP: 15/20');
    const extended = await extend(read);
    const other = done(await retryLast(extended, settings, says('Nothing happens.')));
    // The last one: the answer arrived after Extend had added to the reply it was reading.
    const late = (await update(first, '## Kael\nVitals:\nHP: 15/20', await extend(first))).story;
    for (const story of [extended, reopen(extended), await extend(extended), selectSwipe(other, 1, 0)!, late]) {
      expect(story.sheets!.list[0]!.text).toContain('HP: 15/20');
      const next = await update(story, 'No changes.');
      expect(next.passage).toContain('Mara drags you away.');
      expect(next.passage).not.toMatch(/blow|I hold on/);
      expect(planPendingSheets(next.story).waitingTurns).toBe(0);
    }
    const edited = (narration: string) => editTurn(extended, 1, { narration })!;
    expect(planPendingSheets(edited('The blow costs you five.')).waitingTurns).toBe(0);
    expect((await update(edited('Nothing hits you. Mara drags you away.'), 'No changes.')).passage).toContain('Nothing hits you.');
  });

  it('starts the next update only once the running one is saved, and none after the player stops it', async () => {
    let story = await play(start(), 'One.');
    let running: { job: Promise<void>; signal: AbortSignal } | null = null;
    const passages: string[] = [], waiting: Array<() => void> = [];
    const run = (signal = new AbortController().signal) => afterUpdate(() => running, async () => {
      const read = story;
      if (!planPendingSheets(read).waitingTurns) return;
      const job = (async () => {
        await new Promise<void>((answer) => { waiting.push(answer); });
        const next = await update(read, 'No changes.', story);
        passages.push(next.passage);
        if (!signal.aborted) story = next.story;
        running = null;
      })();
      running = { job, signal };
      await job;
    });
    const first = run();
    story = await play(story, 'Two.');
    const others = [run(), run()];
    waiting.shift()!();
    await first;
    await new Promise((r) => setTimeout(r));
    expect(waiting).toHaveLength(1);
    waiting.shift()!();
    await Promise.all(others);
    expect(passages.map((p) => p.match(/One|Two/g))).toEqual([['One'], ['Two']]);

    story = await play(story, 'Three.');
    const stop = new AbortController(), stopped = run(stop.signal), queued = run();
    stop.abort();
    waiting.shift()!();
    await Promise.all([stopped, queued]);
    expect(passages).toHaveLength(3);
  });
});

describe('Background requests', () => {
  it('stream, so a thinking model is not cut off while it is silent, unless the story turned streaming off', () => {
    const s = createSampleStory();
    s.sheets = { ...defaultStorySheets(true), list: [makeHeroSheet('Money:\nGold: 8')] };
    s.play!.media = { ...s.play!.media!, enabled: true };
    s.memory = { ...defaultMemory(), model: 'm' };
    const bodies = () => {
      const sheet = buildSheetUpdateRequest(s, 0, s.turns.length, settings.baseUrl, true, 'm');
      const chapter = buildChapterRequest(s, { from: 0, to: 1 }, '', settings.baseUrl, true, 'm');
      const part = buildArcRequest(s, [{ id: 'c', title: 'One', summary: 'S', fromTurn: 0, toTurn: 1, frozenAt: 1 }], settings.baseUrl, true, 'm');
      if (!sheet.ok || !chapter.ok || !part.ok) throw new Error('A background request was not built');
      return [sheet.body, chapter.body, part.body, buildMediaRequest(s, 'Dusk.', 'm', true)!];
    };
    for (const body of bodies()) expect(body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    s.play!.streaming = false;
    for (const body of bodies()) expect(body.stream).toBeUndefined();
  });
});

describe('Menu and sheet formats', () => {
  it('gives the narrator valid, enabled cards and the updater only the template meanings in the visible passage', () => {
    const story = createSampleStory(false);
    story.narratorGuide = false;
    story.play!.menus = {
      enabled: true, off: ['attack'],
      custom: [
        { name: 'tide-log', base: 'stats', use: 'changes to the tide gauge', icon: 'bars', color: 'blue' },
        { name: 'oracle', base: 'message', use: 'possible futures', icon: 'eye', color: 'grey' },
      ],
    };
    story.sheets = { ...defaultStorySheets(true), list: [makeHeroSheet('Vitals:\nTide: 11/17')] };
    story.turns = [authoredOpening('> [tide-log quiet] Kael\n> Tide 14/17 => 11/17\n<notes>> [oracle] Tomorrow</notes>')];
    const narration = buildRequest(story, settings, 'Wait.');
    const update = buildSheetUpdateRequest(story, 0, 1, settings.baseUrl, false, settings.model);
    if (!narration.ok || !update.ok) throw new Error('Missing requests');
    const narrator = narration.body.messages[0]!.content;
    const updater = update.body.messages.map((m) => m.content).join('\n');
    expect(narrator).not.toContain('[attack]');
    expect(narrator).toContain('oracle:');
    const example = narrator.match(/^> \[generic\].*(?:\n> .*)+/m)?.[0];
    expect(parseMenuBlock(example ?? '')?.rows).toContainEqual(expect.objectContaining({ kind: 'change' }));
    for (const prompt of [narrator, updater]) {
      expect(prompt).toMatch(/tide-log: .*changes to the tide gauge.*stats/);
      expect(prompt).toContain('A -> B');
      expect(prompt).not.toContain('attack:');
    }
    expect(updater).not.toMatch(/oracle:|possible futures|Tomorrow/);
    expect(updater).toContain('No changes');
    expect(narrator).not.toContain('Tide: 11/17');
    expect(narration.body.messages.at(-1)!.content).toContain('Tide: 11/17');
    story.play!.menus.enabled = false;
    const off = buildSheetUpdateRequest(story, 0, 1, settings.baseUrl, false, settings.model);
    expect(off.ok && off.body.messages.map((m) => m.content).join('\n')).not.toContain('changes to the tide gauge');
  });

  it('keeps custom instructions but supplies missing format and data slots once, without leaking filtered fields', () => {
    const story = createSampleStory(false);
    story.turns = [{ ...authoredOpening('The storm passes.'), panelSummary: 'Already spent one coin.' }];
    story.play!.menus = { enabled: true, uses: { quest: 'Show mission objectives' } };
    story.prompts = {
      ...story.prompts, menus: 'Aim for brevity.', sheets: 'Stay in character.', sheetsTurn: 'Current facts:',
      sheetUpdate: 'Track scars.', sheetUpdateTurn: 'Read this: {{passage}}',
    };
    const original = { ...story.prompts };
    const hero = makeHeroSheet('Vitals:\nFocus: 17/21\nHidden: PRIVATE');
    hero.context = { rules: [{ section: 'Vitals', field: 'Hidden', mode: 'never' }] };
    story.sheets = { ...defaultStorySheets(true), list: [hero] };
    const narration = buildRequest(story, settings, 'Wait.');
    const update = buildSheetUpdateRequest(story, 0, 1, settings.baseUrl, false, settings.model);
    if (!narration.ok || !update.ok) throw new Error('Missing requests');
    const [sys, turn] = update.body.messages;
    expect(narration.body.messages[0]!.content).toContain('Aim for brevity.');
    expect(narration.body.messages[0]!.content).toContain('quest: Show mission objectives');
    expect(sys!.content).toContain('Track scars.');
    expect(sys!.content).toContain('## Character name');
    expect(sys!.content).toContain('No changes');
    expect(turn!.content).toContain('Already spent one coin.');
    for (const request of [narration, update]) {
      const text = request.body.messages.map((m) => m.content).join('\n');
      expect(text.match(/Focus: 17\/21/g)).toHaveLength(1);
      expect(text).not.toContain('PRIVATE');
    }
    expect(story.prompts).toEqual(original);
  });

  it('updates totals in place without reformatting the rest of an authored sheet', () => {
    const original = '  **Vitals**\r\n  HP: 20/25 (base)\r\n! MP: 8/8\r\n\r\n## Money\r\nGold: 30\r\n\r\nInventory:\r\n- [Rare] Vial (x3) - sealed\r\n';
    const result = applySheetUpdate('## Kael\nHP 14\nGold 25\nVial x2', [makeHeroSheet(original)]);
    expect(result.status).toBe('updated');
    expect(result.sheets[0]!.text).toBe(original.replace('20/25', '14/25').replace('30', '25').replace('x3', 'x2'));
    expect(result.changes.map((c) => c.after)).toEqual(['HP: 14/25 (base)', 'Gold: 25', '- [Rare] Vial (x2) - sealed']);
    let sheets = result.sheets;
    for (const entry of result.changes) {
      const undo = undoSheetChange(sheets, result.changes, entry.id);
      if (!undo.ok) throw new Error(undo.reason);
      sheets = undo.sheets;
    }
    expect(sheets[0]!.text).toBe(original);
    const annotated = applySheetUpdate('## Kael\nHP: 14/25 (rested)\n[Common] Vial x1 - open\nConditions:\nMood: Afraid\nNotes:\nMood: Changed', [
      makeHeroSheet(`${original}Conditions:\r\n- Mood: Calm\r\nNotes:\r\n- Mood: Local`),
    ]);
    expect(annotated.sheets[0]!.text).toContain('HP: 14/25 (rested)');
    expect(annotated.sheets[0]!.text).toContain('- [Common] Vial (x1) - open\r\nConditions:\r\n- Mood: Afraid\r\nNotes:\r\n- Mood: Local');
  });

  it('keeps concurrent formatting, locks and deletions while merging independent AI totals', () => {
    const started = makeHeroSheet('Vitals:\nHP: 20/25\nMP: 10/10\n\nMoney:\nGold: 30');
    const current = makeHeroSheet('**Vitals**\n  HP: 20/25\n\n! Money:\nGold: 30\n');
    const proposed = applySheetUpdate('## Kael\nHP: 14/25\nMP: 5/10\nGold: 25', [started]);
    expect(mergeManualEdits([started], [current], proposed.sheets)[0]!.text).toBe(current.text.replace('20/25', '14/25'));
    const locked = makeHeroSheet('! Inventory:\nSpear x2\nEquipment:\nWeapon: Stick');
    expect(applySheetUpdate('## Kael\nEquipment:\nWeapon: Spear', [locked]).sheets[0]!.text).toBe(locked.text);
  });

  it('initializes empty sheets from validated totals, then restores the original sheet on undo', () => {
    const sheet = makeHeroSheet('');
    const initial = applySheetUpdate('## Kael\nVitals:\nHP: 7/10 => 4/10\n+ Inventory: Vial x2', [sheet]);
    expect(initial.sheets[0]!.text).toBe('Vitals:\nHP: 4/10\nInventory:\nVial x2');
    const undo = undoSheetChange(initial.sheets, initial.changes, initial.changes[0]!.id);
    expect(undo.ok && undo.sheets[0]).toMatchObject({ id: sheet.id, name: sheet.name, text: '' });
  });

  it('keeps a narration with an imperfect card and applies independent valid sheet edits only once', async () => {
    const story = createSampleStory(false);
    story.play!.menus = { enabled: true };
    story.sheets = { ...defaultStorySheets(true), list: [makeHeroSheet('Vitals:\nHP: 16/20\nInventory:\nMap x2')] };
    const narration = 'Kael finds another map.\n\n> [status Kael\n> HP: unclear\n\nThe rain stops.';
    let calls = 0;
    const turn = await runTurn(story, settings, 'Search the desk.', async () => { calls++; return okReply(narration); });
    if (!turn.ok) throw new Error('A menu must not block narration');
    const result = await executeSheetUpdate(turn.story, 0, 1, settings.baseUrl, {
      includeUsage: false, fallbackModel: settings.model,
      generate: async () => {
        calls++;
        return okReply([
          '## Kael', 'Inventory:', '+ Map', '> [status] Kael', '> HP 8/20',
          'Vitals:', 'HP: unknown', '##', 'HP: 2/20', '## Unknown', 'HP: 5/10',
          '## Ada (new)', 'Notes:', 'x'.repeat(301), '## Kael (new)', 'Inventory:', '- Map',
          '## Kael', 'Money:', '+ Gold: 3',
        ].join('\n'));
      },
    });
    expect(calls).toBe(2);
    expect(turn.story.turns[0]!.narration).toBe(narration);
    expect(result.record.status).toBe('updated');
    expect(result.record.sheets).toHaveLength(1);
    expect(result.record.sheets![0]!.text).toBe('Vitals:\nHP: 16/20\nInventory:\nMap x3\nMoney:\nGold: 3');
    expect(result.record.changes).toHaveLength(2);
    expect(result.record.rejected.map((r) => r.line)).toEqual(expect.arrayContaining(['HP: unknown', '> [status] Kael', 'x'.repeat(301)]));
  });

  it('does not create blank sheets or overwrite values when no edits are usable', () => {
    const hero = makeHeroSheet('Vitals:\nHP: 16/20\nInventory:\nMap x2');
    for (const reply of [
      '', 'Here is what happened to the hero.', '{"name":"Kael","HP":3}',
      '## Kael\n> [status] Kael\n> HP 8/20',
      '## Kael\nHP: unknown', '## Kael\nVitals:\n+ HP: unknown', '## Kael\n- HP: 12/20',
      '## Kael\nVitals:\nThat is everything.', '## Kael\nAttributes:\nHP 5',
      '## Ada (new)\nNotes:\n' + 'x'.repeat(301),
      '## Ada (new)\nVitals:', '## Ada (new)\n> [status] Ada\n> HP 6/10', '## Kael (new)\nInventory:\n- Map',
    ]) {
      const result = applySheetUpdate(reply, [hero]);
      expect(result.status, reply).toBe('failed');
      expect(result.sheets).toEqual([hero]);
      expect(result.proposed).toEqual([hero]);
      expect(result.changes).toEqual([]);
      expect(result.rejected.length).toBeGreaterThan(0);
    }
    expect(applySheetUpdate('## Kael\nNotes:\n' + 'x'.repeat(301), [makeHeroSheet('')]).status).toBe('failed');
    expect(applySheetUpdate('No changes.', [hero]).status).toBe('no_changes');
    const mixed = applySheetUpdate('## Kael\nVitals:\nHP: 10/20\nThat is everything.\n## Ada (new)\nNotes:\n' + 'x'.repeat(301), [hero]);
    expect(mixed.sheets).toHaveLength(1);
    expect(mixed.sheets[0]!.text).toBe('Vitals:\nHP: 10/20\nInventory:\nMap x2');
    expect(mixed.rejected.map((r) => r.line)).toEqual(expect.arrayContaining(['That is everything.', 'x'.repeat(301)]));
  });

  it('does not treat filtered sheets as empty or allow a guessed field or an unshown sheet to be overwritten', async () => {
    const story = createSampleStory(false);
    const hero = makeHeroSheet('Vitals:\nSecret: 8/10');
    hero.context = { rules: [{ section: 'Vitals', mode: 'never' }] };
    const other = { ...makeHeroSheet('Vitals:\nHP: 40/40'), id: 'away', name: 'Scout', isProtagonist: false };
    story.sheets = { ...defaultStorySheets(true), list: [hero, other] };
    story.turns = [authoredOpening('Kael rests.')];
    const out = await executeSheetUpdate(story, 0, 1, settings.baseUrl, {
      includeUsage: false, fallbackModel: settings.model,
      generate: async () => okReply('## Kael\nVitals:\nSecret: 1/10\n## Scout\nHP: 1/40'),
    });
    expect(out.body?.messages[1]?.content).not.toMatch(/Secret|Scout|\(empty\)/);
    expect(out.applied?.sheets.map((s) => s.text)).toEqual([hero.text, other.text]);
    expect(out.record.changes).toEqual([]);
    hero.text += '\nMoney:\nGold: 10';
    const mixed = await executeSheetUpdate(story, 0, 1, settings.baseUrl, {
      includeUsage: false, fallbackModel: settings.model,
      generate: async () => okReply('## Kael\nVitals:\nSecret: 1/10\nMoney:\nGold: 7'),
    });
    expect(mixed.record.sheets?.[0]?.text).toBe('Vitals:\nSecret: 8/10\nMoney:\nGold: 7');
    expect(mixed.record.changes).toHaveLength(1);
    expect(mixed.record.rejected).toHaveLength(1);
  });

  it('does not apply what a model only considered inside <think>', async () => {
    const story = createSampleStory(false);
    story.sheets = { ...defaultStorySheets(true), list: [makeHeroSheet('Money:\nGold: 10')] };
    story.turns = [authoredOpening('Kael pays three coins.')];
    const out = await executeSheetUpdate(story, 0, 1, settings.baseUrl, {
      includeUsage: false, fallbackModel: settings.model,
      generate: async () => okReply('<think>\n## Kael\nMoney:\nGold: 13\nNo, he pays.\n</think>\n## Kael\nMoney:\nGold: 7'),
    });
    expect(out.record.changes).toHaveLength(1);
    expect(out.record.sheets?.[0]?.text).toBe('Money:\nGold: 7');
  });
});

describe('Phase 2 — Text sheet parsing and Table 7.4 operations', () => {
  it('applies set, arrow syntax, + quantity/currency math, - partial/full removal, and ! lock protection', () => {
    const base = [
      'Vitals:',
      'HP: 20/20',
      '!Sanity: 10/10',
      '',
      'Money:',
      'Gold: 30',
      '',
      'Inventory:',
      '- Health potion (x3)',
      '- Torch (x3)',
      '- Rusty key',
      '',
      '!Secrets:',
      'True name: Aerin',
    ].join('\n');

    const res = applySheetOps(base, [
      { op: 'set', section: 'Vitals', line: 'HP: 20/20 -> 14/20' },
      { op: 'set', section: 'Vitals', line: 'Sanity: 4/10' }, // locked line!
      { op: 'add', section: 'Money', line: 'Gold: 12' }, // currency sum -> 42
      { op: 'add', section: 'Inventory', line: '2x Health potion' }, // qty sum -> x5
      { op: 'remove', section: 'Inventory', line: '1x Torch' }, // partial -> x2
      { op: 'remove', section: 'Inventory', line: 'Rusty key' }, // full removal
      { op: 'set', section: 'Secrets', line: 'True name: Nobody' }, // locked section!
    ]);

    expect(res.text).toContain('HP: 14/20');
    expect(res.text).toContain('!Sanity: 10/10');
    expect(res.text).toContain('Gold: 42');
    expect(res.text).toContain('Health potion (x5)');
    expect(res.text).toContain('Torch (x2)');
    expect(res.text).not.toContain('Rusty key');
    expect(res.text).toContain('True name: Aerin');

    expect(res.log.some((l) => l.result === 'locked' && l.before?.includes('Sanity'))).toBe(true);
    expect(res.log.some((l) => l.result === 'locked' && l.section === 'Secrets')).toBe(true);
  });

  it('creates new sheets respecting maxNew and excluded opt-outs, and flags >50% deletion for review (ACT-26)', () => {
    const hero = makeHeroSheet('Vitals:\nHP: 20/20\nMP: 10/10\n\nInventory:\n- Rope\n- Dagger\n- Map\n- Lantern');
    const created = applySheetUpdate(
      [
        '### Mira (new)',
        'Vitals:',
        'HP: 12/12',
        '',
        '### Ghost (new)',
        'Vitals:',
        'HP: 5/5',
        '',
        '### Extra (new)',
        'Vitals:',
        'HP: 8/8',
      ].join('\n'),
      [hero],
      { maxNew: 1, excluded: ['Ghost'] },
    );
    expect(created.status).toBe('updated');
    expect(created.sheets.some((s) => s.name === 'Mira')).toBe(true);
    expect(created.sheets.some((s) => s.name === 'Ghost')).toBe(false);
    expect(created.sheets.some((s) => s.name === 'Extra')).toBe(false);

    // Mass-delete review guard (removing > 50% of lines in one update)
    const wipe = applySheetUpdate(
      [
        '### Kael',
        'Inventory:',
        '- Rope',
        '- Dagger',
        '- Map',
        '- Lantern',
      ].join('\n'),
      [hero],
      { maxNew: 2 },
    );
    expect(wipe.status).toBe('review');
    // Unapplied sheets stay intact until user confirms
    expect(wipe.sheets[0]!.text).toBe(hero.text);
    expect(wipe.proposed[0]!.text).not.toContain('Lantern');
  });

  it('merges concurrent manual edits without losing Sheet AI updates (ACT-27)', () => {
    const started = [makeHeroSheet('Vitals:\nHP: 20/20\n\nMoney:\nGold: 10\n\nNotes:\nTired')];
    const currentByUser = [makeHeroSheet('Vitals:\nHP: 20/20\n\nMoney:\nGold: 10\n\nNotes:\nFound a secret note')];
    const aiProposed = [makeHeroSheet('Vitals:\nHP: 15/20\n\nMoney:\nGold: 25\n\nNotes:\nTired')];
    const merged = mergeManualEdits(started, currentByUser, aiProposed);
    expect(merged[0]!.text).toContain('HP: 15/20');
    expect(merged[0]!.text).toContain('Gold: 25');
    expect(merged[0]!.text).toContain('Found a secret note');
  });

  it('supports per-line Undo of added, changed, removed and created sheet log entries', () => {
    const hero = makeHeroSheet('Vitals:\nHP: 20/20\n\nInventory:\n- Rope');
    const applied = applySheetUpdate('### Kael\nVitals:\nHP: 12/20\nInventory:\n+ Torch\n- Rope', [hero], { maxNew: 2 });
    expect(applied.status).toBe('updated');
    const hpLog = applied.changes.find((c) => c.result === 'changed' && c.after?.includes('12/20'))!;
    const addLog = applied.changes.find((c) => c.result === 'added' && c.after?.includes('Torch'))!;
    const remLog = applied.changes.find((c) => c.result === 'removed' && c.before?.includes('Rope'))!;

    let curSheets = applied.sheets;
    let curHist = applied.changes;
    for (const entry of [remLog, addLog, hpLog]) {
      const r = undoSheetChange(curSheets, curHist, entry.id);
      expect(r.ok).toBe(true);
      if (r.ok) { curSheets = r.sheets; curHist = r.history; }
    }
    expect(curSheets[0]!.text).toContain('HP: 20/20');
    expect(curSheets[0]!.text).toContain('Rope');
    expect(curSheets[0]!.text).not.toContain('Torch');
  });

  it('wakes waiting sheets on mention (FIC-16), loads all in-scene sheets in full without a total char cap, and ignores hidden <notes>', () => {
    const waiting: TextSheet = {
      id: 'sh_w', name: 'Captain Odalys', aliases: ['Odalys'], castId: null,
      text: 'Vitals:\nHP: 30/30', status: 'waiting', send: 'auto', aiUpdates: true, origin: 'imported', updatedAt: 1,
    };
    const woke = wakeWaitingSheets([waiting], ['Captain Odalys'], 'Odalys steps out of the fog.');
    expect(woke.woken).toEqual(['sh_w']);
    expect(woke.sheets[0]!.status).toBe('active');

    const story = createSampleStory(false);
    const manySkills = Array.from({ length: 260 }, (_, i) => `Technique ${i}: 5 Focus, strike twice`).join('\n');
    story.turns = [{
      id: 't1', kind: 'action', input: 'I wait.', narration: 'Rain falls quietly.\n\n<notes>\n- People: Shadow keeps plotting far away.\n</notes>',
      createdAt: 1, source: 'api', model: null, usage: null, toolEvents: [], exchange: [], snapshot: null, rounds: [], prefixHash: null, firstDiff: null,
    }];
    story.sheets = {
      ...defaultStorySheets(true),
      list: [
        makeHeroSheet('Vitals:\nHP: 20/20'),
        {
          id: 'sh_1', name: 'Lyra', aliases: [], castId: null,
          text: `Vitals:\nHP: 18/18\n\nConditions:\n- Focused\n\nSkills:\n${manySkills}\nNotes:\nUnfiled backstory.`,
          status: 'active', send: 'always', aiUpdates: true, origin: 'user', updatedAt: 1,
        },
        {
          id: 'sh_2', name: 'Bram', aliases: [], castId: null,
          text: `Vitals:\nHP: 25/25\n\nConditions:\n- Bruised\n\nSkills:\n${manySkills}\nNotes:\nUnfiled backstory.`,
          status: 'active', send: 'always', aiUpdates: true, origin: 'user', updatedAt: 1,
        },
        {
          id: 'sh_3', name: 'Shadow', aliases: [], castId: null,
          text: 'Vitals:\nHP: 50/50',
          status: 'active', send: 'auto', aiUpdates: true, origin: 'user', updatedAt: 1,
        },
      ],
    };
    const sel = selectSceneSheets(story, 'We talk with Lyra and Bram.');
    expect(sel.included).toEqual(['Kael', 'Lyra', 'Bram']);
    expect(sel.shortened).toEqual([]);
    expect(sel.omitted).toEqual([]);
    expect(sel.chars).toBeGreaterThan(10000);
    expect(sel.text).toContain('Technique 259');
    expect(sel.text).not.toContain('Unfiled backstory');
    expect(sel.text).not.toContain('(short)');
    expect(sel.text).toContain('### Bram\nVitals:\nHP: 25/25');
    // Character mentioned only in hidden <notes> must not be loaded into scene
    expect(sel.included).not.toContain('Shadow');
  });

  it('updates multiple sheets simultaneously in one Sheet AI call (joint combat + multi-buy/sell + inventory stacking)', () => {
    const hero = makeHeroSheet([
      'Vitals:',
      'HP: 20/20',
      'MP: 30/30',
      '',
      'Money:',
      'Gold: 100',
      '',
      'Inventory:',
      '- Health potion',
      '- Old dagger',
      '- Iron scraps',
    ].join('\n'));
    const arlan: TextSheet = {
      id: 'sh_arlan', name: 'Arlan', aliases: [], castId: null,
      text: 'Vitals:\nHP: 24/24\nMP: 25/25\n\nConditions:\n- Ready',
      status: 'active', send: 'auto', aiUpdates: true, origin: 'user', updatedAt: 1,
    };
    const mara: TextSheet = {
      id: 'sh_mara', name: 'Merchant Mara', aliases: ['Mara'], castId: null,
      text: 'Money:\nGold: 80\n\nInventory:\n- Steel shield\n- Health potion x5',
      status: 'active', send: 'auto', aiUpdates: true, origin: 'user', updatedAt: 1,
    };

    const answer = [
      '## Kael',
      'Vitals:',
      'HP: 15/20',
      'MP: 18/30',
      'Money:',
      'Gold: 65',
      'Inventory:',
      '+ Health potion',
      '+ Steel shield',
      '- Old dagger',
      '- Iron scraps',
      '',
      '## Arlan',
      'Vitals:',
      'HP: 19/24',
      'MP: 11/25',
      'Conditions:',
      '+ Exhausted',
      '',
      '## Merchant Mara',
      'Money:',
      'Gold: 115',
      'Inventory:',
      '+ Old dagger',
      '+ Iron scraps',
      '- Steel shield',
      '- 1x Health potion',
    ].join('\n');

    const res = applySheetUpdate(answer, [hero, arlan, mara], { maxNew: 3 });
    expect(res.status).toBe('updated');
    const nextHero = res.sheets.find((s) => s.name === 'Kael')!;
    const nextArlan = res.sheets.find((s) => s.name === 'Arlan')!;
    const nextMara = res.sheets.find((s) => s.name === 'Merchant Mara')!;

    expect(nextHero.text).toContain('HP: 15/20');
    expect(nextHero.text).toContain('MP: 18/30');
    expect(nextHero.text).toContain('Gold: 65');
    expect(nextHero.text).toContain('Health potion x2');
    expect(nextHero.text).toContain('Steel shield');
    expect(nextHero.text).not.toContain('Old dagger');
    expect(nextHero.text).not.toContain('Iron scraps');

    expect(nextArlan.text).toContain('HP: 19/24');
    expect(nextArlan.text).toContain('MP: 11/25');
    expect(nextArlan.text).toContain('Exhausted');

    expect(nextMara.text).toContain('Gold: 115');
    expect(nextMara.text).toContain('Health potion x4');
    expect(nextMara.text).toContain('Old dagger');
    expect(nextMara.text).not.toContain('Steel shield');
  });

  it('tracks Codex keyword injection: skips re-injection while in context, and re-injects after chapter summary, historyLimit, or edit', async () => {
    let story = createSampleStory(false);
    story.codex = [{
      id: 'x_tower',
      slug: 'obsidian-tower',
      title: 'Obsidian Tower',
      description: 'Ancient spire',
      content: 'Built from volcanic glass, the tower drains ambient mana.',
      category: 'location',
      writable: false,
      origin: 'author',
      pinned: false,
      revealed: true,
      keywords: ['Obsidian Tower'],
    }];

    // Turn 1: mentions Obsidian Tower -> injected & saved in turn.lore
    const r1 = await runTurn(story, settings, 'We approach the Obsidian Tower.', async () => okReply('The black glass looms ahead.'));
    if (!r1.ok) throw new Error(r1.aborted ? 'aborted' : r1.message);
    story = r1.story;
    expect(story.turns[0]!.lore).toHaveLength(1);

    // Turn 2: mentions Obsidian Tower again while Turn 1 is still in live context -> NOT re-injected!
    const b2 = buildRequest(story, settings, 'I touch the Obsidian Tower gate.');
    if (!b2.ok) throw new Error(b2.reason);
    expect(b2.lore).toBeUndefined();

    // If Turn 1 is pushed out by historyLimit=1 (with a Turn 2 in between), Turn 3 mentioning it DOES re-inject!
    const r2 = await runTurn(story, settings, 'We pause outside.', async () => okReply('The wind howls.'));
    if (!r2.ok) throw new Error(r2.aborted ? 'aborted' : r2.message);
    story = r2.story;
    const bCut = buildRequest(story, { ...settings, historyLimit: 1 }, 'We study the Obsidian Tower again.');
    if (!bCut.ok) throw new Error(bCut.reason);
    expect(bCut.lore).toHaveLength(1);

    // If Turn 1 is covered by a frozen chapter summary -> liveFrom advances past Turn 1 -> DOES re-inject!
    const withChapter = {
      ...story,
      chapters: [{ id: 'ch1', number: 1, title: 'Arrival', summary: 'They reached the spire.', fromTurn: 0, toTurn: 1, frozenAt: 10 }],
    };
    const bAfterSummary = buildRequest(withChapter, settings, 'Tell me about the Obsidian Tower.');
    if (!bAfterSummary.ok) throw new Error(bAfterSummary.reason);
    expect(bAfterSummary.lore).toHaveLength(1);

    // If user edits the codex entry while Turn 1 is still in live context -> DOES inject the updated version!
    const editedCodex = {
      ...story,
      codex: story.codex.map((e) => ({ ...e, content: 'Updated lore: the tower amplifies fire spells.' })),
    };
    const bEdited = buildRequest(editedCodex, settings, 'Look at the Obsidian Tower.');
    if (!bEdited.ok) throw new Error(bEdited.reason);
    expect(bEdited.lore?.[0]).toContain('amplifies fire spells');
  });

  it('migrates legacy Mechanics deterministically and idempotently while keeping story.mechanics inert (RET-8..16)', () => {
    const story = createSampleStory(false);
    const m = defaultMechanics();
    Object.assign(m.settings, { enabled: true, functions: true, currency: 'Marks', rules: 'Lamp oil costs 5 Marks.' });
    const withHero = createSheet(m, {
      name: story.cast[0]!.name,
      kind: 'protagonist',
      stats: [{ name: 'HP', value: 18, max: 20 }, { name: 'Marks', value: 12 }],
      items: [{ name: 'Lantern', qty: 1, equipped: true }, { name: 'Oil flask', qty: 2 }],
      abilities: [{ name: 'Sounding Light', text: 'Reveals echoes (2 Mana)' }],
      conditions: [{ name: 'Wet' }],
    }, story.cast);
    if (typeof withHero === 'string') throw new Error(withHero);
    withHero.journal = { situation: 'Harbor fog', objectives: ['Find the watchman'], quests: [{ id: 'q1', title: 'Ring the bell', status: 'active', progress: 'At the pier' }], rev: 1 };
    story.mechanics = withHero;

    const first = migrateLegacyMechanics(story);
    expect(first.sheets?.settings.enabled).toBe(true);
    expect(first.sheets?.list).toHaveLength(1);
    const text = first.sheets!.list[0]!.text;
    expect(text).toContain('HP 18/20');
    expect(text).toContain('Marks 12');
    expect(text).toContain('Lantern');
    expect(text).toContain('Oil flask x2');
    expect(text).toContain('Sounding Light');
    expect(text).toContain('Wet');
    expect(text).toContain('Ring the bell');
    expect(first.codex.some((c) => c.title === 'Campaign rules' && c.pinned)).toBe(true);
    expect(first.mechanics).toBeTruthy(); // RET-13: kept inertly

    // Idempotent second call returns identical reference
    const second = migrateLegacyMechanics(first);
    expect(second).toBe(first);
  });

  it('Anexo A E2E: 5-turn mock flow keeps narration tool-free, prefix 100% cache-stable, updates sheets in background, and survives Retry/Swipe/Delete/Save v3', async () => {
    let story = createSampleStory(false);
    story.sheets = {
      ...defaultStorySheets(true),
      settings: { ...defaultStorySheets(true).settings, model: 'cheap/sheet-ai' },
      list: [makeHeroSheet('Vitals:\nHP: 20/20\n\nMoney:\nGold: 10\n\nInventory:\n- Dagger')],
    };

    const hashes: string[] = [];
    const sheetDiffs = [
      '### Kael\nVitals:\nHP: 17/20\nInventory:\n+ Brass key',
      'No changes.',
      '### Kael\nMoney:\n+ Gold: 5\n\n### Mira (new)\nVitals:\nHP: 14/14',
      '### Kael\nVitals:\nHP: 20/20\nInventory:\n- Brass key',
      '### Mira\nConditions:\n+ Grateful',
    ];

    for (let i = 0; i < 5; i++) {
      const built = buildRequest(story, settings, `Action ${i + 1} with Mira`);
      if (!built.ok) throw new Error(built.reason);
      expect((built.body as unknown as Record<string, unknown>).tools).toBeUndefined();
      hashes.push(prefixHash(built.body));

      const narrTransport: Transport = async () => okReply(`Narration beat ${i + 1}. Mira nods.`);
      const r = await runTurn(story, settings, `Action ${i + 1} with Mira`, narrTransport);
      if (!r.ok) throw new Error(r.aborted ? 'aborted' : r.message);
      story = r.story;

      expect(shouldAutoRunSheetAi(story)).toBe(true);
      const plan = planPendingSheets(story);
      expect(plan.waitingTurns).toBe(1);

      const sheetReq = buildSheetUpdateRequest(story, plan.fromTurn, plan.toTurn, 'https://api.example/v1', true, settings.model);
      expect(sheetReq.ok).toBe(true);
      if (sheetReq.ok) expect(sheetReq.body.model).toBe('cheap/sheet-ai');

      const out = await executeSheetUpdate(story, plan.fromTurn, plan.toTurn, 'https://api.example/v1', {
        includeUsage: true,
        generate: async () => okReply(sheetDiffs[i]!, 'cheap/sheet-ai'),
      });
      expect(out.record.status === 'updated' || out.record.status === 'no_changes').toBe(true);
      const nextList = out.record.sheets ?? story.sheets!.list;
      story = {
        ...story,
        sheets: { ...story.sheets!, list: nextList, readToTurn: plan.toTurn, history: [...story.sheets!.history, ...out.record.changes] },
        turns: story.turns.map((t, idx) => (idx === story.turns.length - 1 ? { ...t, sheetUpdate: out.record } : t)),
      };
    }

    // KV cache prefix hash MUST stay 100% byte-identical across all 5 turns!
    expect(new Set(hashes).size).toBe(1);
    expect(story.sheets!.list.find((s) => s.name === 'Kael')!.text).toContain('Gold: 15');
    expect(story.sheets!.list.find((s) => s.name === 'Kael')!.text).not.toContain('Brass key');
    expect(story.sheets!.list.find((s) => s.name === 'Mira')!.text).toContain('Grateful');

    // Retry + Swipe restores exact per-alternative sheet state (Table 7.7)
    const retried = await retryLast(story, settings, async () => okReply('Alternate beat 5.'));
    if (!retried.ok) throw new Error(retried.aborted ? 'aborted' : retried.message);
    // Retried turn reverted to pre-reply sheets of turn 5 (before Mira became Grateful)
    expect(retried.story.sheets!.list.find((s) => s.name === 'Mira')!.text).not.toContain('Grateful');
    // Swiping back to swipe 0 restores Grateful without another AI call!
    const swipedBack = selectSwipe(retried.story, retried.story.turns.length - 1, 0)!;
    expect(swipedBack.sheets!.list.find((s) => s.name === 'Mira')!.text).toContain('Grateful');

    // Delete reply only preserves input & reverts turn 5's sheet changes
    const delReply = deleteMessage(swipedBack, swipedBack.turns.length - 1, 'reply')!;
    expect(delReply.turns.at(-1)!.narration).toBe('');
    expect(delReply.turns.at(-1)!.input).toContain('Action 5');
    expect(delReply.sheets!.list.find((s) => s.name === 'Mira')!.text).not.toContain('Grateful');

    // Save v3 round-trip preserves all TextSheets, history, and status
    const reparsed = parseSave(serializeSave([swipedBack]));
    expect(reparsed.ok).toBe(true);
    if (reparsed.ok) {
      expect(reparsed.stories[0]!.sheets?.list).toHaveLength(2);
      expect(reparsed.stories[0]!.sheets?.readToTurn).toBe(5);
    }

    // Undo restores turn 4 cleanly
    const undone = undoLast(swipedBack)!;
    expect(undone.turns).toHaveLength(4);
    expect(readSheetUpdate('No changes.', story.sheets!.list).blocks).toEqual([]);
    expect(parseSheet(story.sheets!.list[0]!.text).length).toBeGreaterThan(0);
  });

  it('supports full Sheet AI temperature/provider config and pre-calculates next-call tokens & 0% cache USD baseline', () => {
    const story = createSampleStory(false);
    const st = defaultStorySheets(true);
    st.settings = {
      ...st.settings,
      model: 'deepseek/deepseek-v3',
      temperature: '0.4',
      maxTokens: '2048',
      provider: { id: 'deepinfra', name: 'DeepInfra', model: 'deepseek/deepseek-v3', endpoint: 'https://openrouter.ai/api/v1' },
    };
    st.list = [makeHeroSheet('Vitals:\nHP: 20/20\nMP: 15/15\n\nInventory:\n- Lantern')];
    st.readToTurn = 0;
    story.sheets = st;
    story.turns = [{
      id: 't1', kind: 'action', input: 'I light the lantern and check the cellar.', narration: 'Kael steps down the stone stairs; the damp chill bites for 2 damage.',
      createdAt: 1, source: 'api', model: null, usage: null, toolEvents: [], exchange: [], snapshot: null, rounds: [], prefixHash: null, firstDiff: null,
    }];

    // Custom temperature & maxTokens propagate into request and survive save v3 round-trip
    const built = buildSheetUpdateRequest(story, 0, 1, 'https://openrouter.ai/api/v1', true);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.body.temperature).toBe(0.4);
    expect(built.body.max_tokens).toBe(2048);
    expect(built.body.provider).toEqual({ only: ['deepinfra'], allow_fallbacks: false });

    const reparsed = parseSave(serializeSave([story]));
    expect(reparsed.ok && reparsed.stories[0]!.sheets?.settings.temperature).toBe('0.4');

    // Blank temperature falls back cleanly to 0.2
    const defaultTempStory = { ...story, sheets: { ...st, settings: { ...st.settings, temperature: '' } } };
    const builtDefault = buildSheetUpdateRequest(defaultTempStory, 0, 1, 'https://openrouter.ai/api/v1', true);
    expect(builtDefault.ok && builtDefault.body.temperature).toBe(0.2);

    // Provider pricing takes precedence over catalog defaults (and disables subscription coverage on fixed providers)
    const descriptor = {
      id: 'deepseek/deepseek-v3', name: 'DeepSeek V3', ownedBy: 'deepseek', description: null,
      contextLength: 64000, maxOutputTokens: 8192, inputPerM: 0.50, outputPerM: 1.50, cacheReadPerM: 0.05,
      tieredPricing: false, capabilities: { reasoning: false, toolCalling: true, vision: false, videoInput: false, audioInput: false, structuredOutput: true, pdfUpload: false, parallelToolCalls: true, batchApi: false },
      inputModalities: ['text'], outputModalities: ['text'], reasoningEfforts: null, subscriptionIncluded: true, category: null,
    };
    const discovery = {
      supportsProviderSelection: true,
      auto: { prices: { input: 0.50, output: 1.50, cacheRead: 0.05 }, tps: 50, ttftMs: 400, cacheReadRate: 0.2 },
      providers: [{
        id: 'deepinfra', name: 'DeepInfra', available: true,
        prices: { input: 0.20, output: 0.80, cacheRead: 0.02 },
        quantization: 'fp8', tps: 70, ttftMs: 300, cacheReadRate: 0.1, supportsPromptCaching: true,
        maxInputTokens: 64000, maxOutputTokens: 8192, reasoningEfforts: null,
        privacy: { classification: null, retainsPrompts: false, training: false }, region: null, uptimePct: 99.9, tokenizer: null,
      }],
    };

    const provPricing = resolveSheetAiPricing(st.settings.provider, 'deepseek/deepseek-v3', 'https://openrouter.ai/api/v1', descriptor, discovery);
    expect(provPricing.source).toBe('provider');
    expect(provPricing.label).toBe('DeepInfra');
    expect(provPricing.inputPerM).toBe(0.20);
    expect(provPricing.outputPerM).toBe(0.80);
    expect(provPricing.subscriptionCovered).toBe(false);

    // Pending estimate uses exact uncached (0% cache) input + typical diff output
    const estPending = estimateNextSheetUpdate(story, 'https://openrouter.ai/api/v1', '', provPricing);
    expect(estPending.basis).toBe('pending');
    expect(estPending.turnsCovered).toBe(1);
    expect(estPending.waitingTurns).toBe(1);
    expect(estPending.sheetsIncluded).toBe(1);
    expect(estPending.inputTokens).toBe(estPending.systemTokens + estPending.userTokens);
    expect(estPending.estimatedOutputTokens).toBe(180);
    expect(estPending.outputBasis).toBe('typical');
    const expectedUsd = (estPending.inputTokens / 1_000_000) * 0.20 + (180 / 1_000_000) * 0.80;
    expect(estPending.estimatedTotalUsd).toBeCloseTo(expectedUsd, 8);
    expect(estPending.maxTotalUsd).toBeCloseTo((estPending.inputTokens / 1_000_000) * 0.20 + (2048 / 1_000_000) * 0.80, 8);

    // Caught-up interval story projects 3 replies and uses historical output average when available
    const caughtUp = {
      ...story,
      sheets: { ...st, readToTurn: 1, settings: { ...st.settings, updates: 'interval' as const, every: 3 } },
      turns: [{
        ...story.turns[0]!,
        sheetUpdate: { status: 'updated' as const, changes: [], rejected: [], usage: { promptTokens: 700, completionTokens: 120, totalTokens: 820, cacheReadTokens: 0, cacheWriteTokens: 0, cost: 0.0002, costUsd: 0.0002, diagnostics: {} } },
      }],
    };
    const estProj = estimateNextSheetUpdate(caughtUp, 'https://openrouter.ai/api/v1', '', provPricing);
    expect(estProj.basis).toBe('projected');
    expect(estProj.turnsCovered).toBe(3);
    expect(estProj.outputBasis).toBe('history');
    expect(estProj.estimatedOutputTokens).toBe(120);
  });

  it('gives Sheet AI the pinned rules whole when it builds the sheets', () => {
    const s = createSampleStory(true), rule = { ...s.codex[0]!, category: 'rule' as const, pinned: true };
    s.sheets = defaultStorySheets(true);
    s.premise = 'The town. '.repeat(1000);
    s.codex = [1, 2].map((n) => ({ ...rule, id: `x_rule${n}`, slug: `rule-${n}`, title: `Rule ${n}`, content: `${'Detail. '.repeat(800)}END OF RULE ${n}` }));
    const r = buildSheetUpdateRequest(s, 0, s.turns.length, 'https://api.example/v1', true, 'm1', { buildFromStory: true });
    if (!r.ok) throw new Error(r.reason);
    for (const n of [1, 2]) expect(JSON.stringify(r.body.messages)).toContain(`END OF RULE ${n}`);
  });

  it('allows arbitrarily long character sheets (>20,000 chars) on import and hydration without truncation', () => {
    const hugeSheet = `Vitals:\nHP: 999/999\n\nSkills:\n${Array.from({ length: 420 }, (_, i) => `!Tier ${i + 1} Spell - Detailed arcane formula and casting conditions for entry ${i + 1}`).join('\n')}`;
    expect(hugeSheet.length).toBeGreaterThan(25_000);
    const doc = {
      format: 'sillynexus.story',
      version: 2,
      story: {
        title: 'Endless Grimoire',
        premise: 'A mage carries a massive sheet.',
        opening: 'The grimoire opens.',
        cast: [{ name: 'Ainz', isPlayer: true, sheet: hugeSheet }],
      },
    };
    const imported = parseStoryImport(JSON.stringify(doc));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.stories[0]!.sheets?.list[0]?.text).toBe(hugeSheet);
    const hydrated = hydrateStory(JSON.parse(JSON.stringify(imported.stories[0]!)))!;
    expect(hydrated.sheets?.list[0]?.text).toBe(hugeSheet);
    expect(hydrated.sheets?.list[0]?.text.length).toBe(hugeSheet.length);
  });
});
