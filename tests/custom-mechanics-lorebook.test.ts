import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CUSTOM_PRESETS,
  createSheet,
  defaultMechanics,
  executeCalls,
  parseMechanics,
  remapIds,
  renderSheetsBlock,
  toolCatalogue,
} from '../src/core/mechanics/index.ts';
import { receiptFacts } from '../src/core/mechanics/chapterEvidence.ts';
import { MechanicalOutcomes } from '../src/components/MechanicalOutcomes.tsx';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { buildRequest, buildStateBlock, prefixHash } from '../src/core/prompts.ts';
import { createSampleStory } from './fixtures.ts';
import type { Mechanics, ToolCall } from '../src/core/types.ts';

function enabledMechanics(): Mechanics {
  let m = defaultMechanics();
  m.settings.enabled = true;
  m.settings.functions = true;
  m.settings.dice = 'dm';
  const created = createSheet(m, { name: 'Lyra', kind: 'npc', stats: [{ name: 'HP', value: 12, max: 20 }] }, []);
  if (typeof created === 'string') throw new Error(created);
  return created;
}

const call = (name: string, args: object, id = 'c1'): ToolCall => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

describe('Custom Functions and Custom Data Stores', () => {
  it('executes character-attached tables, standalone tables, and text blocks deterministically with clamping', () => {
    let m = enabledMechanics();
    for (const preset of CUSTOM_PRESETS) m = preset.apply(m);

    const catalogue = toolCatalogue(m.settings, m.customFunctions);
    const names = catalogue.map((t) => t.function.name);
    expect(names).toContain('update_relationship');
    expect(names).toContain('change_faction_rep');
    expect(names).toContain('record_clue');
    expect(names).toContain('tick_clock');

    const res = executeCalls(m, [
      call('update_relationship', { character: 'Lyra', delta: 65, mood: 'Curious', note: 'Shared a lantern' }, 'c1'),
      call('update_relationship', { character: 'Lyra', delta: 60 }, 'c2'), // clamps to 100
      call('change_faction_rep', { faction: 'Iron Guild', delta: -30, standing: 'Wary' }, 'c3'),
      call('record_clue', { clue: 'The harbor bell rings twice before high tide.' }, 'c4'),
      call('tick_clock', { clock: 'Eclipse Rising', ticks: 4, outcome: 'Rift widens' }, 'c5'),
    ], { receipts: [], round: 1, cast: [], settings: m.settings, rng: () => 4 });

    expect(res.receipts.every((r) => r.ok)).toBe(true);
    const relStore = res.mechanics.customStores!.find((s) => s.name === 'Relationships')!;
    expect(relStore.rows).toHaveLength(1);
    expect(relStore.rows![0]!.cells.Affinity).toBe(100);
    expect(relStore.rows![0]!.cells.Mood).toBe('Curious');

    const factionStore = res.mechanics.customStores!.find((s) => s.name === 'Factions')!;
    expect(factionStore.rows![0]!.cells.Reputation).toBe(-30);
    expect(factionStore.rows![0]!.cells.Standing).toBe('Wary');

    const clueStore = res.mechanics.customStores!.find((s) => s.name === 'Clues & Secrets')!;
    expect(clueStore.text).toContain('harbor bell rings twice');

    const clockStore = res.mechanics.customStores!.find((s) => s.name === 'Progress Clocks')!;
    expect(clockStore.rows![0]!.cells.Segments).toBe(4);

    // Context rendering includes all custom stores cleanly.
    const rendered = renderSheetsBlock(res.mechanics, DEFAULT_PROMPTS);
    expect(rendered.text).toContain('[Character Table] Relationships');
    expect(rendered.text).toContain('Affinity: 100/100');
    expect(rendered.text).toContain('[Table] Factions');
    expect(rendered.text).toContain('[Notes] Clues & Secrets');

    // Player outcomes render structured change tables for custom functions, and chapter evidence captures them.
    const html = renderToStaticMarkup(createElement(MechanicalOutcomes, { receipts: res.receipts }));
    expect(html).toContain('update_relationship');
    expect(html).toContain('Clamped to limit');
    expect(receiptFacts(res.receipts[0]!).length).toBeGreaterThan(0);

    // Persistence round-trip & sheet ID remapping preserve custom stores and functions.
    const hydrated = parseMechanics(JSON.parse(JSON.stringify(res.mechanics)), []);
    expect(hydrated?.customStores).toHaveLength(4);
    expect(hydrated?.customFunctions).toHaveLength(4);
    const oldSheetId = hydrated!.sheets[0]!.id;
    const remapped = remapIds(hydrated!, new Map([[oldSheetId, 'sh_remapped_1']]), new Map());
    expect(remapped.customStores!.find((s) => s.kind === 'character_table')!.rows![0]!.sheetId).toBe('sh_remapped_1');
  });

  it('rolls back atomically when a multi-action custom function fails mid-way and rejects bad arguments', () => {
    const m = enabledMechanics();
    m.customFunctions = [{
      id: 'cf_heal_and_check',
      name: 'ritual_heal',
      description: 'Heal a sheet and remove a condition',
      enabled: true,
      parameters: [
        { name: 'target', type: 'string', description: 'Sheet name', required: true },
        { name: 'amount', type: 'integer', description: 'Heal amount', required: true },
      ],
      actions: [
        { kind: 'sheet_stat_add', sheet: '{{target}}', field: 'HP', value: '{{amount}}' },
        { kind: 'sheet_item_remove', sheet: '{{target}}', field: 'Healing Herb', value: '1' },
      ],
    }];

    // Lyra lacks "Healing Herb": HP change from action 1 must roll back atomically.
    const failRes = executeCalls(m, [call('ritual_heal', { target: 'Lyra', amount: 5 })], {
      receipts: [], round: 1, cast: [], settings: m.settings,
    });
    expect(failRes.receipts[0]!.ok).toBe(false);
    expect(failRes.receipts[0]!.code).toBe('insufficient_stock');
    expect(failRes.mechanics.sheets[0]!.stats[0]!.value).toBe(12);

    // Invalid argument type is rejected cleanly.
    const badRes = executeCalls(m, [call('ritual_heal', { target: 'Lyra', amount: 'five' })], {
      receipts: [], round: 1, cast: [], settings: m.settings,
    });
    expect(badRes.receipts[0]!.ok).toBe(false);
    expect(badRes.receipts[0]!.code).toBe('invalid_arguments');
  });

  it('gates subsequent custom actions on the previous roll_dice outcome via when: roll_pass / roll_fail', () => {
    const m = enabledMechanics();
    m.customStores = [{
      id: 'cs_board', name: 'Clues', kind: 'text', description: 'Board', includeInContext: true, text: '', rev: 0,
    }];
    m.customFunctions = [{
      id: 'cf_investigate',
      name: 'investigate_clue',
      description: 'Roll and append clue only on pass, or mark fatigue on fail',
      enabled: true,
      parameters: [{ name: 'clue', type: 'string', description: 'Clue', required: true }],
      actions: [
        { kind: 'roll_dice', note: 'Investigate', value: '1d20+4', target: '12' },
        { kind: 'text_append', when: 'roll_pass', storeId: 'cs_board', value: '- {{clue}}' },
        { kind: 'sheet_condition_add', when: 'roll_fail', sheet: 'Lyra', field: 'Rattled', note: 'Missed lead' },
      ],
    }];

    // Low roll: 2 + 4 = 6 vs 12 -> fails: clue MUST NOT be appended, fail-condition IS added.
    const failRoll = executeCalls(m, [call('investigate_clue', { clue: 'Hidden key' })], {
      receipts: [], round: 1, cast: [], settings: m.settings, rng: () => 2,
    });
    expect(failRoll.receipts[0]!.ok).toBe(true);
    expect(failRoll.mechanics.customStores![0]!.text).toBe('');
    expect(failRoll.mechanics.sheets[0]!.conditions.map((c) => c.name)).toEqual(['Rattled']);

    // High roll: 14 + 4 = 18 vs 12 -> passes: clue IS appended, fail-condition is NOT added.
    const passRoll = executeCalls(m, [call('investigate_clue', { clue: 'Hidden key' })], {
      receipts: [], round: 1, cast: [], settings: m.settings, rng: () => 14,
    });
    expect(passRoll.receipts[0]!.ok).toBe(true);
    expect(passRoll.mechanics.customStores![0]!.text).toBe('- Hidden key');
    expect(passRoll.mechanics.sheets[0]!.conditions).toEqual([]);
  });

  it('sends a keyword entry with the message that mentions it, without touching the cached prefix', () => {
    const story = createSampleStory(false);
    story.codex = [
      {
        id: 'x_pin', slug: 'pinned-law', title: 'Crown Law', description: 'Always pinned',
        content: 'Never break curfew.', category: 'rule', writable: true, origin: 'author', pinned: true, revealed: true,
      },
      {
        id: 'x_kw', slug: 'ember-gate', title: 'The Ember Gate', description: 'Keyword lore',
        content: 'The Ember Gate opens only under a blood moon.', category: 'location', writable: true, origin: 'author', pinned: false, revealed: true,
        keywords: ['ember gate', 'blood moon'],
      },
    ];
    const reqQuiet = buildRequest(story, DEFAULT_SETTINGS, 'I buy bread at the bakery.');
    const reqMatch = buildRequest(story, DEFAULT_SETTINGS, 'I ask the guard about the Ember Gate.');
    expect(reqQuiet.ok && reqMatch.ok).toBe(true);
    if (!reqQuiet.ok || !reqMatch.ok) return;

    // The system prefix is identical; only the message that mentions a keyword carries the entry.
    expect(prefixHash(reqQuiet.body)).toBe(prefixHash(reqMatch.body));
    expect(reqQuiet.body.messages.at(-1)!.content).not.toContain('The Ember Gate');
    expect(reqMatch.body.messages.at(-1)!.content).toContain('[Codex reference]\n### The Ember Gate\nThe Ember Gate opens only under a blood moon.');
    // Lore no longer rides in the per-turn state block.
    expect(buildStateBlock(story)).not.toContain('The Ember Gate');
  });
});
