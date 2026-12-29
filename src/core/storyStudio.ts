import type {
  AuthoredOpening,
  CharacterContext,
  ChatBody,
  CodexCategory,
  CodexEntry,
  DynamicCastSettings,
  GenerateErr,
  LocalRule,
  Mechanics,
  PlayStyle,
  Scenery,
  SceneTime,
  Settings,
  SheetOptions,
  Story,
  StoryPacks,
  SheetFrequency,
} from './types.ts';
import type { ClientResult } from '../api.ts';
import { CODEX_CATEGORIES, EXPANSION_PACK_IDS } from './types.ts';
import { DEFAULT_PROMPTS, defaultMemory, defaultPlay } from './defaults.ts';
import { defaultRpg, MAX_CAST, newCharacter, uniqueSlug } from './factory.ts';
import { newId } from './ids.ts';
import { splitThinking } from './notes.ts';
import { DEFAULT_PLAY_STYLE } from './playStyle.ts';
import { defaultStorySheets, migrateLegacyMechanics, sheetContent } from './sheets.ts';
import { toggleStoryPack } from './packs.ts';
import { providerParameter } from './providers.ts';
import { noModelReason, settingsOnConnection } from './modelChoice.ts';
import { parseCharacterOptions, parseStoryContext, type StorageLike } from './storage.ts';
import { writeNames } from './storyUpdate.ts';
import { normalizeUsage } from './usage.ts';

export type StudioMechanicsPack = 'none' | 'sheets_only' | 'rpg_affinity' | 'investigation';

export interface StudioConcept {
  idea: string;
  genre: string;
  tone: string;
  language: string;
  openingCount: 1 | 2 | 3;
  playStyle: PlayStyle;
  mechanicsPack: StudioMechanicsPack;
  sheetsEnabled?: boolean;
  menusEnabled?: boolean;
}

export interface StudioCharacterDraft {
  name: string;
  role: string;
  appearance: string;
  personality: string;
  notes: string;
  present?: boolean;
  context?: CharacterContext;
  sheet?: string;
  sheetOptions?: SheetOptions;
  isPlayer: boolean;
  hue: number;
  /** Present when linked from Character Library so unlinking never deletes a manually authored character with the same name. */
  sourceCharId?: string;
}

export interface StudioCodexDraft {
  title: string;
  category: CodexCategory;
  description: string;
  content: string;
  pinned: boolean;
  writable?: boolean;
  callWhen?: string;
  keywords: string[];
}

export interface StudioOpeningDraft {
  title: string;
  narration: string;
}

export interface StudioArtPrompts {
  cover: string;
  backgrounds: string[];
  foregrounds: string[];
}

export interface StudioDraft {
  title: string;
  premise: string;
  narratorPrompt: string;
  scenery: Scenery;
  time: SceneTime;
  playStyle: PlayStyle;
  mechanicsPack: StudioMechanicsPack;
  sheetsEnabled?: boolean;
  /** Who keeps the sheets up to date. Without it, the Sheet AI reads every reply. */
  sheetUpdates?: SheetFrequency;
  menusEnabled?: boolean;
  /** Optional per-story Expansion Pack toggles chosen during creation. */
  packs?: StoryPacks;
  dynamicCast?: DynamicCastSettings;
  narratorGuide?: boolean;
  localRules?: LocalRule[];
  /** Optional legacy custom mechanics object (automatically converted to text sheets when creating). */
  customMechanics?: Mechanics;
  cast: StudioCharacterDraft[];
  codex: StudioCodexDraft[];
  openings: StudioOpeningDraft[];
  artPrompts: StudioArtPrompts;
}

export interface StudioBlueprint {
  id: string;
  label: string;
  tag: string;
  summary: string;
  draft: StudioDraft;
}

export const STUDIO_BLUEPRINTS: readonly StudioBlueprint[] = [
  {
    id: 'isekai-rift',
    label: 'Chronicles of the Rift',
    tag: 'Isekai Fantasy',
    summary: 'Summoned to a fractured sky-citadel with 2 playable openings, vivid cast, keyword lorebook, and optional RPG + Affinity sheets.',
    draft: {
      title: 'Chronicles of the Rift',
      premise: 'You awaken on the rain-slicked flagstones of Astral Harbor, a floating border citadel perched at the edge of the Rift. You remember your former life, yet an arcane brand glows faintly on your wrist — the mark of an Unbound, someone the Guilds hunt and the rebels court. With only your wits and a strange resonance to the Rift, you must decide who to trust before the Eclipse Bell rings.',
      narratorPrompt: '',
      scenery: 'harbor',
      time: 'dusk',
      playStyle: DEFAULT_PLAY_STYLE,
      mechanicsPack: 'none',
      cast: [
        { name: 'Protagonist', role: 'Unbound traveler', appearance: 'Travel-worn clothes from another world, faint violet Rift mark on the left wrist.', personality: 'Adaptable, observant, quick to weigh risk.', notes: 'Newly arrived in Astral Harbor.', isPlayer: true, hue: 265 },
        { name: 'Lyra Vance', role: 'Guild Quartermaster & Arcanist', appearance: 'Silver-streaked bob hair, slate-blue coat pinned with brass astrolabes, ink-stained gloves.', personality: 'Sharp-tongued, pragmatic, secretly protective of outsiders.', notes: 'Controls the harbor manifests; owes a favor to the Lantern Rebels.', isPlayer: false, hue: 205 },
        { name: 'Kaelen Thorne', role: 'Exiled Blade of the Spire', appearance: 'Tall, weathered scarf over a chipped pauldrons, amber eyes that never miss an exit.', personality: 'Dry humor, fiercely loyal once earned, cynical toward nobles.', notes: 'Knows the lower aqueducts and black-market relic dealers.', isPlayer: false, hue: 32 },
      ],
      codex: [
        { title: 'The Unbound Brand', category: 'lore', description: 'Why outsiders bear the glowing Rift mark', content: 'Those pulled through a Rift tear awaken with a violet sigil on the wrist. The Citadel Spire registers Unbound as property of the Crown, while free captains treat them as lucky omens.', pinned: true, keywords: ['brand', 'unbound', 'sigil', 'mark'] },
        { title: 'Lantern Rebels', category: 'faction', description: 'Underground network beneath Astral Harbor', content: 'Smugglers, former scribes, and disillusioned guards who hide Unbound arrivals in the cistern tunnels beneath the lower docks. Their sign is a shuttered brass lantern.', pinned: false, keywords: ['lantern', 'rebels', 'cistern', 'underground'] },
        { title: 'The Eclipse Bell', category: 'event', description: 'Monthly surge of Rift energy', content: 'Every thirty nights the Rift widens and the great bronze bell tolls across the citadel. Unbound brands flare brightly during the chime, making concealment nearly impossible.', pinned: false, keywords: ['eclipse', 'bell', 'chime', 'surge'] },
      ],
      openings: [
        {
          title: 'Rain at the Lower Docks',
          narration: 'Lantern light trembles across wet basalt as the ferry horn fades into the mist below Astral Harbor. Your left wrist still burns where the pale violet sigil settled minutes ago.\n\nFrom the shadow of a customs arch, a woman in a slate-blue coat snaps her ledger shut and eyes your strange clothes. "Either you fell off an airship," Lyra says, adjusting her brass astrolabe, "or the Rift just spit out another headache. Come out of the rain before the Spire patrol notices that glow."',
        },
        {
          title: 'The Back-Alley Relic Shop',
          narration: 'The bell above the door jingles as you stumble out of the sudden storm into a cramped shop smelling of ozone and cedar. Behind the counter, a scarred swordsman lowers a chipped whetstone.\n\n"Door\'s locked in five minutes," Kaelen says without looking up—then freezes as violet light from your wrist reflects off his blade. He exhales slowly and reaches for the iron bolt. "Right. Stay away from the window, friend. We need to talk."',
        },
      ],
      artPrompts: {
        cover: 'Anime light novel cover illustration, floating fantasy harbor city at dusk, glowing violet arcane rift in the sky, atmospheric lantern reflections on wet stone, 2:3 vertical composition',
        backgrounds: [
          'Fantasy harbor docks at twilight, brass lanterns glowing in mist, stone arches and moored airships, painterly anime visual novel background, 2:3',
          'Cozy cluttered arcane relic shop interior at night, glowing runes, brass instruments, warm candlelight, anime VN background, 2:3',
        ],
        foregrounds: [
          'Anime visual novel sprite of Lyra, sharp-eyed female arcanist in slate-blue coat with brass astrolabe, sly half-smile, clean transparent background',
          'Anime visual novel sprite of Kaelen, weathered male swordsman with dark scarf and amber eyes, relaxed guarded stance, clean transparent background',
        ],
      },
    },
  },
  {
    id: 'neon-rain',
    label: 'Neon Rain Protocol',
    tag: 'Cyberpunk Noir',
    summary: 'High-stakes corporate conspiracy in a rain-drenched megacity with 2 openings, keyword dossiers, and optional Clues/Clocks tracker.',
    draft: {
      title: 'Neon Rain Protocol',
      premise: 'In Sector 9 of New Kurogane, memories can be leased, edited, or stolen. You are an independent fixer who just inherited an encrypted memory shard from a vanished courier—and three syndicates want it before dawn. Navigate neon-lit backstreets, treacherous allies, and buried corporate secrets.',
      narratorPrompt: '',
      scenery: 'rooftops',
      time: 'night',
      playStyle: { perspective: 'second', tense: 'present', protagonistControl: 'directed', responseLength: 'medium' },
      mechanicsPack: 'none',
      cast: [
        { name: 'Vex', role: 'Freelance Fixer', appearance: 'Matte-black rain jacket, subtle optical glint, worn datapad clipped to belt.', personality: 'Cool under fire, skeptical, keeps receipts.', notes: 'Carrying the locked Zero-Key memory shard.', isPlayer: true, hue: 190 },
        { name: 'Sora Takahashi', role: 'Rogue Netrunner', appearance: 'Cropped cyan hair, oversized bomber jacket covered in signal patches, glowing holographic visor.', personality: 'Fast-talking, playful, allergic to corporate authority.', notes: 'Can crack low-tier ICE, owes you from the Harbor job.', isPlayer: false, hue: 172 },
        { name: 'Director Vale', role: 'Helios Corp Auditor', appearance: 'Immaculate charcoal suit, silver monocle display, calm expression.', personality: 'Polite, clinical, always two steps ahead.', notes: 'Believes the shard belongs to Helios Vault 4.', isPlayer: false, hue: 340 },
      ],
      codex: [
        { title: 'Zero-Key Shard', category: 'item', description: 'Encrypted memory drive in your pocket', content: 'A palm-sized obsidian wafer stamped with a crossed-out Helios logo. Requires a biometric handshake or a cold-room deck to read without frying its neural sectors.', pinned: true, keywords: ['shard', 'zero-key', 'wafer', 'drive'] },
        { title: 'Helios Vault 4', category: 'location', description: 'Black-site memory archive', content: 'Sub-level facility under the central transit hub where erased executive memories are stored off-grid.', pinned: false, keywords: ['helios', 'vault', 'archive', 'sub-level'] },
      ],
      openings: [
        {
          title: 'Noodle Stand Under the Monorail',
          narration: 'Pink neon bleeds down the plastic tarp of the street stall as a maglev train rattles overhead. Steam curls from your untouched bowl while the obsidian shard sits heavy in your jacket pocket.\n\nSora slides onto the stool beside you, shaking rain from her cyan hair. "Tell me you didn\'t actually take the courier\'s package," she mutters, glancing at a patrolling Helios drone. "Because every scanner in Sector 9 just lit up like New Year\'s."',
        },
        {
          title: 'The Penthouse Summons',
          narration: 'Rain hammers the floor-to-ceiling glass forty stories above the sprawl. Director Vale stands with hands folded behind his back, gazing out at the smog-veiled skyline.\n\n"You have something that was never meant to leave Vault 4," Vale says mildly without turning. "Place it on the glass table, and we can discuss a generous finder\'s fee—or we can see how fast you run in wet weather."',
        },
      ],
      artPrompts: {
        cover: 'Cyberpunk noir visual novel cover, rain-soaked neon street in futuristic Tokyo, glowing cyan and magenta reflections, moody atmosphere, 2:3',
        backgrounds: [
          'Cyberpunk night street noodle stall under elevated monorail, glowing neon kanji, heavy rain reflections, anime background art, 2:3',
          'Sleek dark corporate penthouse overlooking neon megacity in rain, floor to ceiling windows, anime VN background, 2:3',
        ],
        foregrounds: [
          'Anime VN sprite of Sora, energetic female netrunner with cyan short hair and tech bomber jacket, cheeky grin, transparent background',
          'Anime VN sprite of Director Vale, refined suit, silver digital monocle, composed cold smile, transparent background',
        ],
      },
    },
  },
  {
    id: 'harbor-inn',
    label: 'Lanterns of the Harbor Inn',
    tag: 'Slice of Life · Romance',
    summary: 'Warm, character-driven storytelling with zero functions overhead: slow-burn dialogue, expressive cast, and cozy coastal mystery.',
    draft: {
      title: 'Lanterns of the Harbor Inn',
      premise: 'You inherit a weathered cliffside inn overlooking a quiet coastal town where ferries bring eccentric travelers, old friends, and unspoken histories. No world-ending prophecies—just warm kitchens, salty sea air, lively banter, and relationships that deepen one evening at a time.',
      narratorPrompt: '',
      scenery: 'hall',
      time: 'dawn',
      playStyle: { perspective: 'second', tense: 'present', protagonistControl: 'directed', responseLength: 'medium' },
      mechanicsPack: 'none',
      cast: [
        { name: 'You', role: 'New Innkeeper', appearance: 'Rolled-up sleeves, ring of brass room keys at your hip.', personality: 'Warm, curious, trying to keep the old place standing.', notes: 'Just reopened the Lantern Inn for the autumn season.', isPlayer: true, hue: 40 },
        { name: 'Hana Mori', role: 'Local Baker & Childhood Friend', appearance: 'Flour-dusted apron, chestnut hair tied loosely with a ribbon, bright expressive eyes.', personality: 'Teasing, big-hearted, stubborn when she cares about someone.', notes: 'Delivers fresh bread every morning and secretly refuses to let the inn fail.', isPlayer: false, hue: 22 },
        { name: 'Julian Reid', role: 'Travel Writer (Room 4)', appearance: 'Rumpled linen shirt, round glasses, leather notebook always tucked under one arm.', personality: 'Gentle wit, observant, hides a quiet homesickness.', notes: 'Booked for a week, already extended twice.', isPlayer: false, hue: 220 },
      ],
      codex: [
        { title: 'The Lantern Inn', category: 'location', description: 'Cliffside guesthouse above Saltwind Bay', content: 'A creaky three-story timber inn with six guest rooms, a wrap-around porch overlooking the lighthouse, and a hearth that smells permanently of cedar and cinnamon.', pinned: true, keywords: ['inn', 'porch', 'lighthouse', 'bay'] },
      ],
      openings: [
        {
          title: 'First Morning Bread Delivery',
          narration: 'Early sunlight spills across the timber floorboards of the dining hall, catching dust motes above the freshly wiped tables. Before you can even flip the "Open" sign, the side door bursts inward with a warm rush of cardamom and sea breeze.\n\nHana balances a wicker basket on one hip and grins over a stack of golden loaves. "Don\'t tell me you burned the coffee on day one," she teases, setting the basket down with a flourish. "Come on—Room 4 is already awake, and I brought backup."',
        },
        {
          title: 'Evening on the Porch',
          narration: 'The lighthouse beam sweeps slowly over Saltwind Bay as dusk settles into lavender. A teacup clinks softly near the railing where Julian sits scribbling in his weathered notebook.\n\nHe looks up as the screen door creaks shut behind you, pushing his glasses up his nose with an easy smile. "Tell me the truth," he says, gesturing toward the empty chair beside him. "Does this town charm everyone into missing their ferry, or am I just weak-willed?"',
        },
      ],
      artPrompts: {
        cover: 'Warm Studio Ghibli and anime visual novel cover, cozy coastal timber inn at golden hour overlooking a lighthouse bay, warm lantern glow, 2:3',
        backgrounds: [
          'Warm wooden inn dining room in golden morning sunlight, coastal windows, tea cups and fresh bread, cozy anime visual novel background, 2:3',
          'Wooden porch overlooking a twilight harbor and lighthouse, warm hanging lanterns, painterly anime background, 2:3',
        ],
        foregrounds: [
          'Anime VN sprite of Hana, cheerful young baker in flour-dusted apron, warm teasing smile, holding bread basket, transparent background',
          'Anime VN sprite of Julian, gentle travel writer with round glasses and leather notebook, soft smile, transparent background',
        ],
      },
    },
  },
];

/** As many as the creator has room for. */
export const MAX_DRAFT_OPENINGS = 6;
/** Room for a whole story and for the thinking before it. */
const DRAFT_OUTPUT_TOKENS = 16_000;
export const hitOutputLimit = (finishReason: string | null): boolean => /^(?:length|max_tokens)$/i.test(finishReason ?? '');

/** Builds one clean, structured ChatBody asking the user's configured model to draft a full playable story. */
export function buildStudioRequest(concept: StudioConcept, settings: Settings): { ok: true; body: ChatBody } | { ok: false; reason: string } {
  const defaults = settingsOnConnection(settings);
  const model = defaults.model.trim();
  if (!model) return { ok: false, reason: noModelReason(settings) };
  const idea = concept.idea.trim();
  if (!idea) return { ok: false, reason: 'Describe your story idea first.' };
  const routing = providerParameter(defaults.provider, model, settings.baseUrl);
  if (!routing.ok) return routing;

  const system = [
    'You are SillyNexus Story Studio, a game and visual-novel narrative designer.',
    'Design a rich, immediately playable interactive story from the user\'s concept and return ONLY a single valid JSON object (no markdown fences, no commentary).',
    'Required JSON shape:',
    '{',
    '  "title": "Short evocative title (max 80 chars)",',
    '  "premise": "Rich persistent setup: setting, protagonist hook, stakes, tone (2-4 paragraphs)",',
    '  "narratorPrompt": "Optional voice, tone and pacing only. Do not repeat play mode, field selection, menus, sheet or function instructions; the app supplies them.",',
    '  "scenery": "harbor | woods | rooftops | hall",',
    '  "time": "dusk | night | dawn | storm",',
    '  "cast": [',
    '    { "name": "string", "role": "short public role", "appearance": "vivid visual traits", "personality": "voice, flaws, motives", "notes": "relationships", "context": { "summary": "short public identity", "aliases": [], "keywords": [], "fields": [{ "label": "Dialogue example", "text": "voice sample, not an event", "mode": "active" }] }, "sheet": "optional starting sheet as text", "isPlayer": true/false, "hue": 0..359 }',
    '  ],',
    '  "codex": [',
    '    { "title": "string", "category": "lore|character|location|faction|item|event|rule|quest|creature|ability", "description": "short summary", "content": "concise factual entry", "pinned": true/false, "keywords": ["word1", "word2"] }',
    '  ],',
    '  "openings": [',
    '    { "title": "Short opening title", "narration": "2-4 vivid paragraphs setting the scene and ending on an answerable beat (never an options menu)" }',
    '  ],',
    '  "artPrompts": {',
    '    "cover": "image generation prompt for 2:3 story cover",',
    '    "backgrounds": ["prompt 1", "prompt 2"],',
    '    "foregrounds": ["transparent sprite prompt for character 1", "transparent sprite prompt for character 2"]',
    '  }',
    '}',
    'Rules: include exactly 1 cast member with isPlayer=true and 2-4 distinct NPCs. Pin only 1-2 essential codex entries and put keywords on the rest so they activate dynamically. Write all story content in the requested language.',
    'Dynamic Cast defaults to permanent for the protagonist and auto for others. Names, aliases and keywords in visible text can load details. Keep secrets out of the permanent identity and do not duplicate profiles in pinned lore. Put current values in sheet, never in profile fields.',
  ].join('\n');

  const user = [
    `Language: ${concept.language.trim() || 'the language the user concept is written in'}`,
    `Genre: ${concept.genre || 'Any fitting the idea'}`,
    `Tone: ${concept.tone || 'Expressive anime / light-novel feel'}`,
    `Play style: perspective=${concept.playStyle.perspective}, tense=${concept.playStyle.tense}, protagonistControl=${concept.playStyle.protagonistControl}, length=${concept.playStyle.responseLength}`,
    `Number of selectable openings to write: ${concept.openingCount}`,
    concept.mechanicsPack !== 'none' ? `Include world details/rules suitable for optional RPG mechanics (${concept.mechanicsPack}).` : 'Pure narrative roleplay (no forced RPG numbers).',
    '',
    'User concept:',
    idea,
  ].join('\n');

  const body: ChatBody = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    max_tokens: DRAFT_OUTPUT_TOKENS,
    ...routing.params,
    ...(settings.includeUsage ? { include_usage: true } : {}),
  };
  return { ok: true, body };
}

function extractJsonObject(raw: string): unknown {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(cleaned); } catch { /* scan for outer braces */ }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return JSON.parse(cleaned.slice(start, end + 1));
  }
  throw new Error('Could not find a JSON object in the model response.');
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const txt = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function parseStudioDraft(raw: string, concept: StudioConcept): { ok: true; draft: StudioDraft } | { ok: false; message: string } {
  let parsed: unknown;
  try { parsed = extractJsonObject(raw); } catch {
    return { ok: false, message: 'The model did not return valid JSON. Try generating again or pick a model with stronger structured output.' };
  }
  if (!isObj(parsed)) return { ok: false, message: 'The model response was not a JSON object.' };

  const title = txt(parsed.title, 200) || 'Untitled Story';
  const premise = txt(parsed.premise, 20000);
  if (!premise) return { ok: false, message: 'The generated draft had an empty premise. Try again.' };

  const scenery: Scenery = (['harbor', 'woods', 'rooftops', 'hall'] as const).find((s) => s === parsed.scenery) ?? 'harbor';
  const time: SceneTime = (['dusk', 'night', 'dawn', 'storm'] as const).find((t) => t === parsed.time) ?? 'dusk';

  const cast: StudioCharacterDraft[] = [];
  let hasPlayer = false;
  if (Array.isArray(parsed.cast)) {
    for (const rawC of parsed.cast.slice(0, MAX_CAST)) {
      if (!isObj(rawC)) continue;
      const name = txt(rawC.name, 120);
      if (!name) continue;
      const isPlayer = rawC.isPlayer === true && !hasPlayer;
      if (isPlayer) hasPlayer = true;
      const hue = typeof rawC.hue === 'number' && Number.isFinite(rawC.hue) ? ((Math.round(rawC.hue) % 360) + 360) % 360 : (cast.length * 73 + 25) % 360;
      cast.push({
        name,
        ...(typeof rawC.present === 'boolean' ? { present: rawC.present } : {}),
        ...parseCharacterOptions(rawC),
        role: txt(rawC.role, 200),
        appearance: txt(rawC.appearance, 2000),
        personality: txt(rawC.personality, 2000),
        notes: txt(rawC.notes, 4000),
        ...(typeof rawC.sheet === 'string' && rawC.sheet.trim() ? { sheet: rawC.sheet.trim() } : {}),
        isPlayer,
        hue,
      });
    }
  }
  if (!hasPlayer && cast.length) cast[0]!.isPlayer = true;

  const codex: StudioCodexDraft[] = [];
  if (Array.isArray(parsed.codex)) {
    for (const rawE of parsed.codex.slice(0, 40)) {
      if (!isObj(rawE)) continue;
      const eTitle = txt(rawE.title, 160);
      const content = txt(rawE.content, 20000);
      if (!eTitle || !content) continue;
      const category = CODEX_CATEGORIES.find((c) => c === rawE.category) ?? 'lore';
      const keywords = Array.isArray(rawE.keywords)
        ? [...new Set(rawE.keywords.filter((k): k is string => typeof k === 'string' && !!k.trim()).map((k) => k.trim().slice(0, 60)))].slice(0, 15)
        : [];
      codex.push({
        title: eTitle,
        category,
        description: txt(rawE.description, 240),
        content,
        pinned: rawE.pinned === true,
        ...(typeof rawE.writable === 'boolean' ? { writable: rawE.writable } : {}),
        ...(txt(rawE.callWhen, 240) ? { callWhen: txt(rawE.callWhen, 240) } : {}),
        keywords,
      });
    }
  }

  const openings: StudioOpeningDraft[] = [];
  if (Array.isArray(parsed.openings)) {
    for (const rawO of parsed.openings.slice(0, MAX_DRAFT_OPENINGS)) {
      if (!isObj(rawO)) continue;
      const narration = txt(rawO.narration, 100000);
      if (!narration) continue;
      openings.push({ title: txt(rawO.title, 80) || `Opening ${openings.length + 1}`, narration });
    }
  }

  const artObj = isObj(parsed.artPrompts) ? parsed.artPrompts : {};
  const artPrompts: StudioArtPrompts = {
    cover: txt(artObj.cover, 1000),
    backgrounds: Array.isArray(artObj.backgrounds) ? artObj.backgrounds.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 1000)).slice(0, 6) : [],
    foregrounds: Array.isArray(artObj.foregrounds) ? artObj.foregrounds.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 1000)).slice(0, 6) : [],
  };

  const language = concept.language.trim() || concept.playStyle.language;
  return {
    ok: true,
    draft: {
      title,
      premise,
      narratorPrompt: txt(parsed.narratorPrompt, 10000),
      scenery,
      time,
      playStyle: { ...concept.playStyle, ...(language ? { language } : {}) },
      mechanicsPack: concept.mechanicsPack,
      ...(concept.sheetsEnabled !== undefined ? { sheetsEnabled: concept.sheetsEnabled } : {}),
      ...(concept.menusEnabled !== undefined ? { menusEnabled: concept.menusEnabled } : {}),
      ...parseStoryContext(parsed),
      cast,
      codex,
      openings,
      artPrompts,
    },
  };
}

export type StudioAnswer =
  | { ok: true; draft: StudioDraft; costUsd: number | null }
  /** `text` is what the model wrote. It has been paid for, so the player gets it even when it is not a draft. */
  | { ok: false; message: string; aborted?: boolean; text?: string; costUsd?: number | null };

const DRAFT_CUT = 'The model reached its output limit before the draft was complete. Thinking counts too. Ask for a shorter story, or choose another model.';
/** The provider said no to the size of the answer before writing any of it, so nothing was billed. */
const refusedSize = (e: GenerateErr['error']): boolean =>
  (e.upstreamStatus ?? 0) >= 400 && /max_(?:completion_)?tokens|output token|context length|spending limit/i.test(`${e.message} ${e.detail ?? ''}`);

/** Asks for a whole draft in one request. */
export async function requestStudioDraft(concept: StudioConcept, settings: Settings, generate: (body: ChatBody) => Promise<ClientResult>): Promise<StudioAnswer> {
  const built = buildStudioRequest(concept, settings);
  if (!built.ok) return { ok: false, message: built.reason };
  let res = await generate(built.body);
  if (!('aborted' in res) && !res.ok && refusedSize(res.error)) {
    // Too much for this model, or for what the key has left. Without a number, the server asks for what fits.
    const { max_tokens: _limit, ...body } = built.body;
    res = await generate(body);
  }
  if ('aborted' in res) return { ok: false, aborted: true, message: 'Stopped.' };
  if (!res.ok) return { ok: false, message: res.error.code === 'length' ? DRAFT_CUT : [res.error.message, res.error.detail].filter(Boolean).join(' — ') };
  const costUsd = normalizeUsage(res.usage, res.providerExtras)?.costUsd ?? null;
  const text = splitThinking(res.content).text.trim();
  const parsed = parseStudioDraft(text, concept);
  if (parsed.ok) return { ...parsed, costUsd };
  return { ok: false, message: hitOutputLimit(res.finishReason) ? DRAFT_CUT : parsed.message, ...(text ? { text } : {}), costUsd };
}

/** Something was written that a template or a generated draft would replace. */
export const draftHasText = (d: StudioDraft): boolean => !!d.cast.length || !!d.codex.length || !!d.localRules?.length
  || [d.title, d.premise, d.narratorPrompt, ...d.openings.map((o) => o.narration)].some((t) => t.trim());

/** What is being written in Create Storyline. That screen goes away when a story opens, so its text waits outside it. */
export interface KeptStoryline {
  draft: StudioDraft;
  idea: string;
  genre: string;
  tone: string;
  /** How many images were added. They are too large to keep. */
  images: number;
}

const KEPT_KEY = 'sillynexus.storylineDraft.v1';
let onlyHere: KeptStoryline | null = null;

/** `inBrowser`: the text may stay in this browser, readable, and come back after a reload. False when it did not fit there. */
export function keepStoryline(kept: KeptStoryline | null, inBrowser: boolean, storage?: StorageLike): boolean {
  onlyHere = inBrowser ? null : kept;
  try {
    const store = storage ?? localStorage;
    // An older text must not come back as the last one when this one does not fit.
    store.removeItem(KEPT_KEY);
    if (kept && inBrowser) store.setItem(KEPT_KEY, JSON.stringify(kept));
    return true;
  } catch {
    onlyHere = kept;
    return !kept || !inBrowser;
  }
}

/** Null too when the stored copy is damaged: it must never stop the screen from opening. */
export function keptStoryline(storage?: StorageLike): KeptStoryline | null {
  if (onlyHere) return onlyHere;
  const texts = (v: unknown, ...keys: string[]): v is Record<string, unknown> => isObj(v) && keys.every((k) => typeof v[k] === 'string');
  const rows = (v: unknown, ...keys: string[]) => Array.isArray(v) && v.every((x) => texts(x, ...keys));
  try {
    const kept: unknown = JSON.parse((storage ?? localStorage).getItem(KEPT_KEY) ?? 'null');
    if (!texts(kept, 'idea', 'genre', 'tone') || !texts(kept.draft, 'title', 'premise', 'narratorPrompt')) return null;
    const d = kept.draft;
    if (!isObj(d.playStyle) || !texts(d.artPrompts, 'cover') || !rows(d.cast, 'name', 'role', 'appearance', 'personality', 'notes')
      || !rows(d.codex, 'title', 'description', 'content') || !rows(d.openings, 'title', 'narration')) return null;
    const draft = d as unknown as StudioDraft;
    buildStoryFromStudio(draft);
    return { draft, idea: txt(kept.idea, 20000), genre: txt(kept.genre, 200), tone: txt(kept.tone, 200), images: typeof kept.images === 'number' ? kept.images : 0 };
  } catch { return null; }
}

export interface StudioMediaBundle {
  cover?: { id: string; type: string; bytes: Uint8Array };
  backgrounds: Array<{ label: string; id: string; type: string; bytes: Uint8Array }>;
  foregrounds: Array<{ label: string; character?: string; id: string; type: string; bytes: Uint8Array }>;
}

/** Converts a reviewed StudioDraft (+ optional uploaded/generated art) into a full playable Story object. */
export function buildStoryFromStudio(
  draft: StudioDraft,
  opts: { endpoint?: string; mediaPicker?: boolean; media?: StudioMediaBundle } = {},
): Story {
  const now = Date.now();
  const cast = draft.cast.map((c) => newCharacter({
    name: c.name.trim() || 'Unnamed',
    role: c.role.trim(),
    appearance: c.appearance.trim(),
    personality: c.personality.trim(),
    notes: c.notes.trim(),
    ...(c.context ? { context: structuredClone(c.context) } : {}),
    isPlayer: c.isPlayer,
    present: c.present ?? (c.isPlayer || draft.packs?.dynamicCast === false),
    hue: c.hue,
  }));

  const codex: CodexEntry[] = [];
  for (const e of draft.codex) {
    const title = e.title.trim() || (e.content.trim() || e.description.trim() ? 'Untitled' : '');
    if (!title) continue;
    codex.push({
      id: newId('x'),
      slug: uniqueSlug(codex, title),
      title: title.slice(0, 200),
      description: e.description.trim().slice(0, 240),
      content: e.content.trim(),
      category: e.category,
      writable: e.writable === true,
      origin: 'author',
      pinned: e.pinned,
      revealed: true,
      ...(e.callWhen?.trim() ? { callWhen: e.callWhen.trim().slice(0, 240) } : {}),
      ...(e.keywords.length ? { keywords: e.keywords } : {}),
    });
  }

  const openings: AuthoredOpening[] | undefined = draft.openings.length
    ? draft.openings.map((o, i) => ({
        id: newId('op'),
        title: o.title.trim().slice(0, 80) || `Opening ${i + 1}`,
        narration: o.narration.trim(),
      }))
    : undefined;

  const media = opts.media;
  const backgrounds = (media?.backgrounds ?? []).map((b) => ({ label: b.label, media: b.id }));
  const foregrounds = (media?.foregrounds ?? []).map((f) => ({ label: f.label, media: f.id, ...(f.character ? { character: f.character } : {}) }));

  const wantSheets = draft.packs?.sheets ?? (draft.sheetsEnabled !== false && (
    draft.sheetsEnabled === true
    || draft.mechanicsPack !== 'none'
    || draft.cast.some((c) => !!c.sheet?.trim())
    || !!draft.customMechanics
  ));

  let baseStory: Story = {
    id: newId('s'),
    title: draft.title.trim() || 'Untitled Story',
    engine: 'api',
    premise: draft.premise.trim(),
    prompts: {
      ...DEFAULT_PROMPTS,
      ...(draft.narratorPrompt.trim() ? { narrator: `${DEFAULT_PROMPTS.narrator}\n\n${draft.narratorPrompt.trim()}` } : {}),
    },
    packs: { dynamicCast: draft.packs?.dynamicCast ?? true },
    narratorGuide: draft.narratorGuide ?? true,
    ...(draft.dynamicCast ? { dynamicCast: { ...draft.dynamicCast } } : {}),
    ...(draft.localRules ? { localRules: structuredClone(draft.localRules) } : {}),
    scene: {
      time: draft.time,
      scenery: draft.scenery,
      ...(backgrounds[0] ? { background: backgrounds[0].label } : {}),
      ...(foregrounds[0] ? { foreground: foregrounds[0].label } : {}),
    },
    cast,
    turns: [],
    codex,
    rpg: defaultRpg(false),
    chapters: [],
    memory: { ...defaultMemory(), auto: true, suggestCodex: true },
    play: {
      ...defaultPlay(opts.mediaPicker ?? (backgrounds.length > 0 || foregrounds.length > 0), opts.endpoint),
      ...draft.playStyle,
      notes: true,
      menus: { enabled: draft.menusEnabled !== false },
    },
    backgrounds,
    foregrounds,
    ...(media?.cover ? { cover: media.cover.id } : {}),
    ...(openings ? { openings } : {}),
    createdAt: now,
    updatedAt: now,
  };

  if (draft.customMechanics) {
    baseStory = migrateLegacyMechanics({ ...baseStory, mechanics: structuredClone(draft.customMechanics) }, opts.endpoint);
    baseStory.mechanics = undefined;
  }
  if (baseStory.sheets || wantSheets || draft.cast.some((c) => c.sheet?.trim())) {
    const st = baseStory.sheets ?? defaultStorySheets(wantSheets, opts.endpoint);
    if (draft.sheetsEnabled === false) st.settings.enabled = false;
    if (draft.sheetUpdates) st.settings.updates = draft.sheetUpdates;
    cast.forEach((c, idx) => {
      const authoredSheet = draft.cast[idx]?.sheet?.trim();
      const options = structuredClone(draft.cast[idx]?.sheetOptions ?? {});
      const converted = st.list.find((sh) => sh.castId === c.id);
      if (converted) {
        Object.assign(converted, options);
        if (authoredSheet) Object.assign(converted, sheetContent(authoredSheet));
        return;
      }
      if (!authoredSheet && (draft.customMechanics || !wantSheets || (!c.isPlayer && draft.mechanicsPack === 'none'))) return;
      st.list.push({
        id: newId('sh'),
        name: c.name,
        aliases: [],
        castId: c.id,
        ...(c.isPlayer ? { isProtagonist: true } : {}),
        ...sheetContent(authoredSheet || (c.isPlayer ? 'Vitals:\nHP: 20/20\n\nMoney:\nGold: 15\n\nInventory:\n- Pack' : 'Vitals:\nHP: 15/15')),
        status: c.isPlayer || c.present ? 'active' : 'waiting',
        send: 'auto',
        aiUpdates: true,
        ...options,
        origin: authoredSheet ? 'imported' : 'user',
        updatedAt: now,
      });
    });
    baseStory.sheets = st;
  }

  if (draft.packs) {
    for (const id of EXPANSION_PACK_IDS) {
      if (typeof draft.packs[id] === 'boolean') {
        baseStory = toggleStoryPack(baseStory, id, draft.packs[id]!, opts.endpoint);
      }
    }
  }

  // The story shows its premise and openings at once, with the protagonist this draft has.
  return writeNames(baseStory);
}
