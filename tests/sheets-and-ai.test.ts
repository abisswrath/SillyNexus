import { describe, expect, it } from 'vitest';
import {
  applySheetOps,
  applySheetUpdate,
  defaultStorySheets,
  mergeManualEdits,
  migrateLegacyMechanics,
  parseSheet,
  readSheetUpdate,
  selectSceneSheets,
  undoSheetChange,
  wakeWaitingSheets,
} from '../src/core/sheets.ts';
import {
  buildSheetUpdateRequest,
  estimateNextSheetUpdate,
  executeSheetUpdate,
  planPendingSheets,
  resolveSheetAiPricing,
  shouldAutoRunSheetAi,
} from '../src/core/sheetAi.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { authoredOpening } from '../src/core/factory.ts';
import { parseMenuBlock } from '../src/core/menus.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { buildRequest, prefixHash } from '../src/core/prompts.ts';
import { runTurn, undoLast, type Transport } from '../src/core/runTurn.ts';
import { deleteMessage, retryLast, selectSwipe } from '../src/core/actions.ts';
import { parseSave, serializeSave } from '../src/core/storage.ts';
import { createSheet, defaultMechanics } from '../src/core/mechanics/index.ts';
import type { GenerateOk, TextSheet } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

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
    const annotated = applySheetUpdate('## Kael\nHP: 14/25 (rested)\n[Common] Vial x1 - open\nNotes:\nMood: Afraid', [
      makeHeroSheet(`${original}Notes:\r\n- Mood: Calm`),
    ]);
    expect(annotated.sheets[0]!.text).toContain('HP: 14/25 (rested)');
    expect(annotated.sheets[0]!.text).toContain('- [Common] Vial (x1) - open\r\nNotes:\r\n- Mood: Afraid');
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
    const hugeNote = 'Long backstory detail. '.repeat(260); // ~5,980 chars each -> >12,000 chars combined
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
          text: `Vitals:\nHP: 18/18\n\nConditions:\n- Focused\n\nNotes:\n${hugeNote}`,
          status: 'active', send: 'always', aiUpdates: true, origin: 'user', updatedAt: 1,
        },
        {
          id: 'sh_2', name: 'Bram', aliases: [], castId: null,
          text: `Vitals:\nHP: 25/25\n\nConditions:\n- Bruised\n\nNotes:\n${hugeNote}`,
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
