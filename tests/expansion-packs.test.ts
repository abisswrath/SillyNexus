import { describe, expect, it } from 'vitest';
import { DEFAULT_PRESENTATION, DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { createSampleStory } from './fixtures.ts';
import { applyCodexTriggers, loreBlock, triggeredLoreEntries } from '../src/core/lore.ts';
import {
  applyPackPreset,
  estimateStoryPackImpacts,
  isPackEnabled,
  resolveStoryPacks,
  toggleStoryPack,
} from '../src/core/packs.ts';
import { buildRequest, buildSystem } from '../src/core/prompts.ts';
import { parseReadingColors, readingColorVars, resolveReadingPalette } from '../src/core/readingTheme.ts';
import { parsePresentation, parseStory } from '../src/core/storage.ts';
import type { CodexEntry, Story } from '../src/core/types.ts';

function makeCodexEntry(overrides: Partial<CodexEntry> = {}): CodexEntry {
  return {
    id: 'x_1',
    slug: 'lantern-guild',
    title: 'Lantern Guild for {{user}}',
    description: 'Triggers on lantern',
    content: 'The Lantern Guild watches over {{user}} at the harbor.',
    category: 'faction',
    writable: true,
    origin: 'author',
    pinned: false,
    revealed: true,
    keywords: ['lantern'],
    ...overrides,
  };
}

function baseStory(): Story {
  const s = createSampleStory();
  s.title = 'Expansion Test';
  s.codex = [];
  delete s.codexBase;
  s.chapters = [];
  s.turns = [];
  s.sheets = undefined;
  s.play = {
    model: '',
    temperature: '',
    maxTokens: '',
    perspective: 'second',
    protagonistControl: 'directed',
    responseLength: 'medium',
    streaming: true,
    notes: false,
    menus: { enabled: false },
    media: { enabled: false, model: '', prompt: '', turnTemplate: '' },
  };
  s.cast = [
    {
      id: 'c_hero',
      name: 'Lyra',
      role: 'Traveler',
      appearance: 'Dark cloak',
      personality: 'Curious',
      notes: '',
      present: true,
      hue: 260,
      isPlayer: true,
      sheet: { stats: [], inventory: [], skills: [], custom: '' },
    },
  ];
  return s;
}

describe('Expansion Packs system', () => {
  it('preserves legacy story defaults when story.packs is absent', () => {
    const s = baseStory();
    const resolved = resolveStoryPacks(s);
    expect(resolved.codex).toBe(true);
    expect(resolved.impersonate).toBe(true);
    expect(resolved.sheets).toBe(false);
    expect(resolved.menus).toBe(false);
    expect(resolved.notes).toBe(false);
  });

  it('toggles codex and memory off with 0 prompt leakage while preserving stored data', () => {
    let s = baseStory();
    s.codex = [
      makeCodexEntry({ id: 'x_pin', slug: 'pin', title: 'Pinned Rule', content: 'Always obey the Rift Pact.', pinned: true, keywords: [] }),
      makeCodexEntry({ id: 'x_kw', slug: 'kw', title: 'Harbor Secret', content: 'Hidden vault under the docks.', pinned: false, keywords: ['harbor'] }),
    ];
    s.chapters = [{ id: 'ch_1', number: 1, title: 'Arrival', summary: 'Lyra arrived at the floating docks.', fromTurn: 0, toTurn: 5, frozenAt: Date.now() }];

    const testSettings = { ...DEFAULT_SETTINGS, model: 'test-model', provider: undefined, reasoning: undefined };
    expect(buildSystem(s)).toContain('Always obey the Rift Pact.');
    expect(buildSystem(s)).toContain('Lyra arrived at the floating docks.');
    const reqOn = buildRequest(s, testSettings, 'I inspect the harbor.');
    expect(reqOn.ok && reqOn.lore?.length).toBe(1);

    // Disable codex & memory packs — data remains stored, prompt tokens drop to 0
    s = toggleStoryPack(s, 'codex', false);
    s = toggleStoryPack(s, 'memory', false);
    expect(s.codex).toHaveLength(2);
    expect(s.chapters).toHaveLength(1);
    expect(buildSystem(s)).not.toContain('Always obey the Rift Pact.');
    expect(buildSystem(s)).not.toContain('Lyra arrived at the floating docks.');
    const reqOff = buildRequest(s, testSettings, 'I inspect the harbor.');
    expect(reqOff.ok && (reqOff.lore?.length ?? 0)).toBe(0);

    const impacts = estimateStoryPackImpacts(s);
    expect(impacts.items.find((i) => i.id === 'codex')?.promptTokens).toBe(0);
    expect(impacts.items.find((i) => i.id === 'memory')?.promptTokens).toBe(0);

    // Re-enabling immediately brings data back into context
    s = toggleStoryPack(s, 'codex', true);
    s = toggleStoryPack(s, 'memory', true);
    expect(buildSystem(s)).toContain('Always obey the Rift Pact.');
    expect(buildSystem(s)).toContain('Lyra arrived at the floating docks.');
  });

  it('applies 1-click presets and syncs underlying feature flags', () => {
    const pure = applyPackPreset(baseStory(), 'pure-novel');
    expect(isPackEnabled(pure, 'sheets')).toBe(false);
    expect(isPackEnabled(pure, 'menus')).toBe(false);
    expect(isPackEnabled(pure, 'theatre')).toBe(false);
    expect(isPackEnabled(pure, 'notes')).toBe(true);
    expect(pure.play?.notes).toBe(true);
    expect(pure.play?.media.enabled).toBe(false);

    const rpg = applyPackPreset(baseStory(), 'rpg-classic');
    expect(isPackEnabled(rpg, 'sheets')).toBe(true);
    expect(isPackEnabled(rpg, 'menus')).toBe(true);
    expect(isPackEnabled(rpg, 'functions')).toBe(true);
    expect(rpg.sheets?.settings.enabled).toBe(true);
    expect(rpg.play?.menus?.enabled).toBe(true);
  });

  it('round-trips story.packs through parseStory', () => {
    const s = toggleStoryPack(toggleStoryPack(baseStory(), 'codex', false), 'impersonate', false);
    const parsed = parseStory(JSON.parse(JSON.stringify(s)));
    expect(parsed).not.toBeNull();
    expect(parsed!.packs?.codex).toBe(false);
    expect(parsed!.packs?.impersonate).toBe(false);
  });
});

describe('Codex v2 mechanics', () => {
  it('suppresses matches when a negative keyword is present and resolves {{user}}', () => {
    const entry = makeCodexEntry({
      keywords: ['bank'],
      negativeKeywords: ['river bank', 'muddy'],
      title: 'Iron Bank of {{user}}',
      content: '{{user}} holds a sealed ledger here.',
    });

    const blocked = triggeredLoreEntries([entry], [], 'We sat down on the muddy river bank.', 'Lyra');
    expect(blocked.blocks).toEqual([]);

    const matched = triggeredLoreEntries([entry], [], 'We walked up to the Iron Bank doors.', 'Lyra');
    expect(matched.ids).toEqual(['x_1']);
    expect(matched.blocks[0]).toBe(loreBlock({ title: 'Iron Bank of Lyra', content: 'Lyra holds a sealed ledger here.' }));
  });

  it('unlocks unlockable entries and consumes readOnce entries after firing', () => {
    const secret = makeCodexEntry({
      id: 'x_secret',
      keywords: ['eclipse'],
      unlockable: true,
      revealed: false,
      readOnce: true,
      consumed: false,
      lockedHint: 'Listen for the bell.',
    });

    const first = triggeredLoreEntries([secret], [], 'The eclipse begins tonight.', 'Lyra');
    expect(first.ids).toEqual(['x_secret']);

    const updated = applyCodexTriggers([secret], first.ids);
    expect(updated[0]!.revealed).toBe(true);
    expect(updated[0]!.consumed).toBe(true);

    // Must not trigger a second time once consumed
    const second = triggeredLoreEntries(updated, [], 'Another eclipse mention.', 'Lyra');
    expect(second.blocks).toEqual([]);
  });

  it('round-trips all new Codex v2 flags through parseStory', () => {
    const s = baseStory();
    s.codex = [
      makeCodexEntry({
        category: 'achievement',
        negativeKeywords: ['decoy'],
        autoExpand: true,
        readOnce: true,
        consumed: true,
        unlockable: true,
        revealed: false,
        hiddenFromPlayer: true,
        spoiler: true,
        lockedHint: 'Check the clocktower at dusk.',
      }),
    ];
    const parsed = parseStory(JSON.parse(JSON.stringify(s)));
    const e = parsed?.codex[0];
    expect(e?.category).toBe('achievement');
    expect(e?.negativeKeywords).toEqual(['decoy']);
    expect(e?.autoExpand).toBe(true);
    expect(e?.readOnce).toBe(true);
    expect(e?.consumed).toBe(true);
    expect(e?.unlockable).toBe(true);
    expect(e?.revealed).toBe(false);
    expect(e?.hiddenFromPlayer).toBe(true);
    expect(e?.spoiler).toBe(true);
    expect(e?.lockedHint).toBe('Check the clocktower at dusk.');
  });
});

describe('Reading colors & stage presentation preferences', () => {
  it('parses valid reading colors and rejects malformed values', () => {
    expect(parseReadingColors({ preset: 'ember', dialogue: '#FFB347', narration: 'javascript:alert(1)' })).toEqual({
      preset: 'ember',
      dialogue: '#ffb347',
    });
    const palette = resolveReadingPalette({ preset: 'moonlight' });
    expect(palette.dialogue).toBe('#8ecae6');
    const vars = readingColorVars({ preset: 'moonlight' }) as Record<string, string>;
    expect(vars['--dialogue']).toBe('#8ecae6');
  });

  it('persists clearStageOnGenerate and clamped narrationBackdrop without altering phoneTextBackdrop default', () => {
    const p = parsePresentation({
      clearStageOnGenerate: true,
      narrationBackdrop: 42,
      readingColors: { preset: 'ember' },
    });
    expect(p.clearStageOnGenerate).toBe(true);
    expect(p.narrationBackdrop).toBe(42);
    expect(p.readingColors?.preset).toBe('ember');
    expect(p.phoneTextBackdrop).toBe(DEFAULT_PRESENTATION.phoneTextBackdrop);
    expect(parsePresentation({ narrationBackdrop: 250 }).narrationBackdrop).toBe(100);
    expect(parsePresentation({ narrationBackdrop: -10 }).narrationBackdrop).toBe(0);
  });
});
