import type { ExpansionPackId, Story, StoryPacks, ToolSchema } from './types.ts';
import { EXPANSION_PACK_IDS } from './types.ts';
import { defaultMemory, defaultPlay } from './defaults.ts';
import { defaultStorySheets, NARRATOR_SHEET_FORMAT, selectSceneSheets } from './sheets.ts';
import { buildMemoryText, hasMemoryContent, memoryEndTurn } from './chapters.ts';
import { planCast } from './castContext.ts';
import { profileMode } from './contextSettings.ts';
import type { BuildResult } from './prompts.ts';
import { narrationMenus } from './menus.ts';
import { narratorCatalogue, codexDirectory, isSheetTool, toolInstructions } from './narratorTools.ts';

const forSheets = (t: ToolSchema) => isSheetTool(t.function.name) || t.function.name === 'read_character_sheet';
const approxTokens = (s: string): number => Math.ceil(s.length / 4);

export type PackCategory = 'continuity' | 'rpg' | 'visual' | 'writing';

export interface ExpansionPackDef {
  id: ExpansionPackId;
  name: string;
  shortName: string;
  category: PackCategory;
  summary: string;
  /** Plain-language note of extra API calls incurred when enabled. */
  callsNote: string;
  /** True when the pack can trigger background or on-demand auxiliary LLM calls. */
  hasExtraCalls: boolean;
}

export const EXPANSION_PACKS: readonly ExpansionPackDef[] = [
  {
    id: 'memory',
    name: 'Memory & Chapters',
    shortName: 'Memory',
    category: 'continuity',
    summary: 'Packages older turns into editable chapter summaries, 5-chapter Parts/Arcs and open plot threads.',
    callsNote: '+1 summary every N turns',
    hasExtraCalls: true,
  },
  {
    id: 'codex',
    name: 'Codex & Lorebook',
    shortName: 'Codex',
    category: 'continuity',
    summary: 'Pin essential lore, trigger it by keyword or give the narrator a cue for an on-demand lookup.',
    callsNote: 'No extra calls for pins or keywords',
    hasExtraCalls: false,
  },
  {
    id: 'dynamicCast',
    name: 'Dynamic Cast',
    shortName: 'Dynamic Cast',
    category: 'continuity',
    summary: 'Keep short identities in view and bring in character details when names, aliases or scenes call for them.',
    callsNote: '0 extra calls',
    hasExtraCalls: false,
  },
  {
    id: 'sheets',
    name: 'Character Sheets & Inventory',
    shortName: 'Sheets',
    category: 'rpg',
    summary: 'Track stats, inventory, skills, spells and special actions by character. Review missed changes with Reconcile.',
    callsNote: 'Direct edits or a separate Sheet AI',
    hasExtraCalls: true,
  },
  {
    id: 'menus',
    name: 'Game-Style Menus',
    shortName: 'Menus',
    category: 'rpg',
    summary: 'Renders inline RPG system cards, status boxes, quest notices and message panels in the prose.',
    callsNote: '0 extra calls',
    hasExtraCalls: false,
  },
  {
    id: 'theatre',
    name: 'Visual Scene & Media Picker',
    shortName: 'Theatre',
    category: 'visual',
    summary: 'Background + foreground stage gallery and optional AI media picker that switches art with the scene.',
    callsNote: '0 manual · +1 / reply if picker on',
    hasExtraCalls: true,
  },
  {
    id: 'notes',
    name: 'Director\'s Private Notes',
    shortName: 'Notes',
    category: 'writing',
    summary: 'Hidden short continuity plan the narrator writes to itself between turns (invisible in the reader).',
    callsNote: '0 extra calls (~100 words/reply)',
    hasExtraCalls: false,
  },
  {
    id: 'functions',
    name: 'Local Rules & Custom Functions',
    shortName: 'Functions',
    category: 'rpg',
    summary: 'Apply author-defined rules by keyword or keep them in the narrator’s instructions. No scripts or model tools.',
    callsNote: '0 extra calls',
    hasExtraCalls: false,
  },
  {
    id: 'narratorTools',
    name: 'Narrator Tools',
    shortName: 'Tools',
    category: 'rpg',
    summary: 'Roll dice and, with Codex on, look up “Call when” entries and edit LIVE records before narration. Requires a tool-capable model.',
    callsNote: '+1 narrator call per round of functions, up to 12',
    hasExtraCalls: true,
  },
  {
    id: 'impersonate',
    name: 'Protagonist Coach (Impersonate)',
    shortName: 'Impersonate',
    category: 'writing',
    summary: 'On-demand composer button that drafts 3 editable protagonist action ideas before you send.',
    callsNote: 'On demand only',
    hasExtraCalls: true,
  },
] as const;

export type PackPresetId = 'pure-novel' | 'visual-novel' | 'rpg-classic' | 'social-drama';

export interface PackPreset {
  id: PackPresetId;
  name: string;
  tagline: string;
  packs: Record<ExpansionPackId, boolean>;
}

export const PACK_PRESETS: readonly PackPreset[] = [
  {
    id: 'pure-novel',
    name: 'Pure Story',
    tagline: 'Minimal tokens, 0 extra calls per turn.',
    packs: {
      memory: false,
      codex: true,
      dynamicCast: true,
      sheets: false,
      menus: false,
      theatre: false,
      notes: true,
      functions: false,
      narratorTools: false,
      impersonate: false,
    },
  },
  {
    id: 'visual-novel',
    name: 'Visual Novel',
    tagline: 'Scene art, long-term chapters & keyword lore.',
    packs: {
      memory: true,
      codex: true,
      dynamicCast: true,
      sheets: false,
      menus: false,
      theatre: true,
      notes: true,
      functions: false,
      narratorTools: false,
      impersonate: true,
    },
  },
  {
    id: 'rpg-classic',
    name: 'RPG / Isekai',
    tagline: 'Sheets, game menus, local rules, codex, chapters & visuals.',
    packs: {
      memory: true,
      codex: true,
      dynamicCast: true,
      sheets: true,
      menus: true,
      theatre: true,
      notes: true,
      functions: true,
      narratorTools: false,
      impersonate: true,
    },
  },
  {
    id: 'social-drama',
    name: 'Romance & Social',
    tagline: 'Memories, lorebook, notes & protagonist ideas without combat sheets.',
    packs: {
      memory: true,
      codex: true,
      dynamicCast: true,
      sheets: false,
      menus: true,
      theatre: true,
      notes: true,
      functions: false,
      narratorTools: false,
      impersonate: true,
    },
  },
] as const;

/**
 * Resolves the effective on/off state of every Expansion Pack for a story.
 * Fully backward-compatible: when `story.packs` omits a key, its state is derived from
 * the story's existing settings so legacy stories never change behavior unexpectedly.
 */
export function resolveStoryPacks(story: Story): Record<ExpansionPackId, boolean> {
  const explicit = story.packs ?? {};
  const play = story.play;
  return {
    memory: typeof explicit.memory === 'boolean'
      ? explicit.memory
      : (story.memory?.auto !== false || hasMemoryContent(story)),
    codex: typeof explicit.codex === 'boolean' ? explicit.codex : true,
    dynamicCast: explicit.dynamicCast === true,
    sheets: typeof explicit.sheets === 'boolean' ? explicit.sheets : story.sheets?.settings.enabled === true,
    menus: typeof explicit.menus === 'boolean' ? explicit.menus : play?.menus?.enabled === true,
    theatre: typeof explicit.theatre === 'boolean' ? explicit.theatre : play?.media?.enabled === true,
    notes: typeof explicit.notes === 'boolean' ? explicit.notes : play?.notes === true,
    functions: typeof explicit.functions === 'boolean' ? explicit.functions : story.mechanics?.settings.enabled === true,
    narratorTools: explicit.narratorTools === true,
    impersonate: typeof explicit.impersonate === 'boolean' ? explicit.impersonate : true,
  };
}

export function isPackEnabled(story: Story, id: ExpansionPackId): boolean {
  return resolveStoryPacks(story)[id];
}

/**
 * Toggles a single Expansion Pack on or off for a story while syncing underlying
 * settings and preserving all stored story data (turning a pack off never deletes data).
 */
export function toggleStoryPack(story: Story, id: ExpansionPackId, enabled: boolean, endpoint?: string): Story {
  const resolved = resolveStoryPacks(story);
  const nextPacks: StoryPacks = { ...resolved, [id]: enabled };
  const basePlay = story.play ?? defaultPlay(false, endpoint);

  switch (id) {
    case 'memory': {
      const mem = story.memory ?? defaultMemory();
      return {
        ...story,
        packs: nextPacks,
        memory: { ...mem, auto: enabled },
      };
    }
    case 'codex':
    case 'dynamicCast':
    case 'narratorTools':
      return { ...story, packs: nextPacks };
    case 'sheets': {
      const cur = story.sheets ?? defaultStorySheets(enabled, endpoint);
      const firstEnable = enabled && !story.sheets;
      return {
        ...story,
        packs: nextPacks,
        sheets: {
          ...cur,
          settings: { ...cur.settings, enabled },
          ...(firstEnable ? { readToTurn: story.turns.length } : {}),
        },
      };
    }
    case 'menus':
      return {
        ...story,
        packs: nextPacks,
        play: {
          ...basePlay,
          menus: { ...(basePlay.menus ?? { enabled }), enabled },
        },
      };
    case 'theatre':
      return {
        ...story,
        packs: nextPacks,
        play: {
          ...basePlay,
          media: { ...basePlay.media, enabled },
        },
      };
    case 'notes':
      return {
        ...story,
        packs: nextPacks,
        play: { ...basePlay, notes: enabled },
      };
    case 'functions': {
      const curMech = story.mechanics;
      return {
        ...story,
        packs: nextPacks,
        ...(curMech
          ? {
              mechanics: {
                ...curMech,
                settings: { ...curMech.settings, enabled },
              },
            }
          : {}),
      };
    }
    case 'impersonate':
      return { ...story, packs: nextPacks };
  }
}

export function applyPackPreset(story: Story, presetId: PackPresetId, endpoint?: string): Story {
  const preset = PACK_PRESETS.find((p) => p.id === presetId);
  if (!preset) return story;
  let next = story;
  for (const id of EXPANSION_PACK_IDS) {
    next = toggleStoryPack(next, id, preset.packs[id], endpoint);
  }
  return next;
}

export interface PackImpact {
  id: ExpansionPackId;
  enabled: boolean;
  /** Estimated tokens currently contributed to the narration prompt (0 when disabled). */
  promptTokens: number;
  /** Compact summary of data currently stored inside this story for the pack. */
  dataSummary: string;
}

/**
 * Estimates the per-turn narration prompt token footprint and stored data count of each Expansion Pack.
 * Disabled packs always contribute 0 tokens while still showing how much dormant data is preserved.
 */
export function estimateStoryPackImpacts(story: Story, preview?: BuildResult): { items: PackImpact[]; totalTokens: number; activeCount: number } {
  const resolved = resolveStoryPacks(story);
  // Reuse the actual preview so the cards respect the player's history limit, even after a chapter.
  const history = preview?.ok ? [] : story.turns.slice(memoryEndTurn(story));
  const fallback = preview?.ok ? undefined : planCast(story, history, '');
  const report = preview?.ok ? preview.castReport : fallback?.report;
  const tools = narratorCatalogue(story);
  const items: PackImpact[] = EXPANSION_PACK_IDS.map((id) => {
    const enabled = resolved[id];
    let promptTokens = 0;
    let dataSummary = '';

    switch (id) {
      case 'memory': {
        const chCount = story.chapters.length;
        const arcCount = story.arcs?.length ?? 0;
        const threadCount = (story.threads ?? []).filter((t) => t.status === 'open').length;
        dataSummary = chCount || arcCount
          ? `${chCount} ch${arcCount ? ` · ${arcCount} parts` : ''}${threadCount ? ` · ${threadCount} threads` : ''}`
          : 'No chapters yet';
        if (enabled && hasMemoryContent(story)) {
          promptTokens = approxTokens(buildMemoryText(story));
        }
        break;
      }
      case 'codex': {
        const total = story.codex.length;
        const pinned = story.codex.filter((e) => e.pinned);
        dataSummary = total ? `${total} entries (${pinned.length} pinned)` : '0 entries';
        if (enabled && pinned.length) {
          const text = pinned.map((e) => `### ${e.title}\n${e.content}`).join('\n\n');
          promptTokens = approxTokens(text);
        }
        break;
      }
      case 'dynamicCast': {
        const permanent = story.cast.filter((c) => profileMode(c) === 'permanent');
        dataSummary = `${story.cast.length} ${story.cast.length === 1 ? 'character' : 'characters'} · ${permanent.length} permanent`;
        if (report) promptTokens = report.fixedTokens + report.historyTokens + report.newTokens + report.temporaryTokens;
        break;
      }
      case 'sheets': {
        const list = story.sheets?.list ?? [];
        const freq = story.sheets?.settings.updates ?? 'every';
        dataSummary = list.length ? `${list.length} sheets · ${freq}` : 'No sheets yet';
        if (enabled) {
          const base = approxTokens(story.prompts.sheets) + approxTokens(NARRATOR_SHEET_FORMAT);
          const selected = preview?.ok ? preview.sceneSheets : selectSceneSheets(story, '', fallback?.active, history);
          promptTokens = base + approxTokens(selected?.text ?? '');
          const own = tools.filter(forSheets);
          if (own.length) promptTokens += approxTokens(JSON.stringify(own) + (resolved.narratorTools ? '' : toolInstructions(own)));
        }
        break;
      }
      case 'menus': {
        const m = story.play?.menus;
        const customCount = m?.custom?.length ?? 0;
        dataSummary = customCount ? `Built-in + ${customCount} custom` : 'Built-in templates';
        if (enabled && m?.enabled) {
          promptTokens = approxTokens(narrationMenus(story.prompts.menus, m));
        }
        break;
      }
      case 'theatre': {
        const bgs = story.backgrounds.length;
        const fgs = story.foregrounds.length;
        dataSummary = bgs + fgs ? `${bgs} bg · ${fgs} fg` : 'Simple fallback scene';
        // Media picker runs as a separate lightweight call; 0 narration prompt tokens.
        promptTokens = 0;
        break;
      }
      case 'notes': {
        dataSummary = enabled ? 'Hidden plan active' : 'Off';
        if (enabled) {
          promptTokens = approxTokens(story.prompts.notes) + 90;
        }
        break;
      }
      case 'functions': {
        const rules = story.localRules ?? [];
        dataSummary = rules.length ? `${rules.length} narrative rules` : 'Ready for local rules';
        if (enabled) promptTokens = approxTokens(rules.filter((r) => !r.keywords?.length).map((r) => r.text).join('\n'));
        break;
      }
      case 'narratorTools': {
        const available = tools.filter(t => !forSheets(t));
        dataSummary = resolved.codex ? 'Dice · Codex lookup & LIVE edits' : 'Dice only · Codex off';
        if (enabled) promptTokens = approxTokens(JSON.stringify(available) + toolInstructions(available) + codexDirectory(story, ''));
        break;
      }
      case 'impersonate': {
        dataSummary = enabled ? 'Button visible in composer' : 'Hidden from composer';
        promptTokens = 0;
        break;
      }
    }

    return { id, enabled, promptTokens, dataSummary };
  });

  const totalTokens = items.reduce((sum, x) => sum + x.promptTokens, 0);
  const activeCount = items.filter((x) => x.enabled).length;
  return { items, totalTokens, activeCount };
}

/** Validates and normalizes `story.packs` read from disk or an import payload. */
export function parseStoryPacks(raw: unknown): StoryPacks | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: StoryPacks = {};
  let count = 0;
  for (const id of EXPANSION_PACK_IDS) {
    if (typeof obj[id] === 'boolean') {
      out[id] = obj[id] as boolean;
      count++;
    }
  }
  return count > 0 ? out : undefined;
}
