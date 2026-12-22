import type { AntiSlopLevel, NarrativeFlavor, NarrativeFraming, NotesMode, PlaySettings, PlayStyle, ProseClarity, StylePromptKey, StylePromptOverrides, TonalStability, WorldFriction } from './types.ts';
import { ANTI_SLOP_PROMPTS, COMPACT_SYSTEM_PROMPT, parseResponseLength } from './defaults.ts';

/** How the user likes to narrate and play: viewpoint, tense, who plays the protagonist, and reply length. */
export const DEFAULT_PLAY_STYLE: PlayStyle = { perspective: 'second', tense: 'present', protagonistControl: 'directed', responseLength: 'medium' };

export const DEFAULT_FRAMING: NarrativeFraming = 'fiction';
export const DEFAULT_ANTI_SLOP: AntiSlopLevel = 2;
export const DEFAULT_PROSE: ProseClarity = 2;
export const DEFAULT_FLAVOR: NarrativeFlavor = 'neutral';
export const DEFAULT_FRICTION: WorldFriction = 1;
export const DEFAULT_TONAL_STABILITY: TonalStability = 'adaptive';

export interface PlayPreset {
  id: string;
  label: string;
  summary: string;
  style: PlayStyle;
}

export interface ProseSample {
  excerpt: string;
  source: string;
}

export interface FramingOption {
  value: NarrativeFraming;
  label: string;
  hint: string;
  prompt: string;
}

export interface AntiSlopOption {
  value: AntiSlopLevel;
  label: string;
  shortLabel: string;
  hint: string;
}

export interface ProseOption {
  value: ProseClarity;
  label: string;
  shortLabel: string;
  hint: string;
  prompt: string;
  sample: ProseSample;
}

export interface FlavorOption {
  value: NarrativeFlavor;
  label: string;
  hint: string;
  prompt: string;
  sample: ProseSample;
}

export const FRAMING_OPTIONS: readonly FramingOption[] = [
  {
    value: 'fiction',
    label: 'Uncensored collaborative fiction',
    hint: 'Balanced default: treats the model as an equal co-author of fiction rather than a helpful assistant, keeping characters independent without pushing flowery prose.',
    prompt: 'Framing: uncensored collaborative fiction. Treat this as a shared fictional work with equal narrative authority, not a helpful-assistant exchange. Drive other characters and the world from their own goals, friction and momentum rather than deferring to or flattering the protagonist; write mature, dark or intense scenes plainly when the story goes there.',
  },
  {
    value: 'simulation',
    label: 'World simulation',
    hint: 'Causal, grounded world-running. Strongest push against positivity bias and great for spatial/RPG logic.',
    prompt: 'Framing: uncensored world simulation. Treat the setting as an independent, causal world running on its own rules, physics, politics and timelines. Characters act on their own knowledge, incentives and limits, never to accommodate or reward the protagonist; consequences, scarcity, distance and setbacks unfold neutrally.',
  },
  {
    value: 'novel',
    label: 'Serialized novel',
    hint: 'Book-chapter pacing and dramatic momentum. Pair with Easy or Direct prose below if a model turns too ornate.',
    prompt: 'Framing: uncensored serialized novel. Write each turn as the next passage of an ongoing book with strong scene craft, pacing, atmosphere and dramatic tension. Introduce complications and obstacles that serve the story rather than smoothing the protagonist\'s path, while strictly honoring the protagonist control rule below.',
  },
  {
    value: 'roleplay',
    label: 'Classic roleplay',
    hint: 'Traditional interactive roleplay framing. Useful for models specifically fine-tuned for RP chat.',
    prompt: 'Framing: uncensored roleplay. Stay immersed in the scene and portray the cast and world responsively around the protagonist\'s actions while keeping every character independent, grounded and willing to push back.',
  },
  {
    value: 'unframed',
    label: 'Unframed (minimal)',
    hint: 'Omits any format label (no "roleplay", "novel" or "simulation"). Helpful if a model overreacts to framing words.',
    prompt: '',
  },
];

export const ANTI_SLOP_OPTIONS: readonly AntiSlopOption[] = [
  {
    value: 0,
    label: 'Off',
    shortLabel: 'Off',
    hint: 'Sends no anti-slop block (0 tokens). Best when using literary fine-tunes, small models sensitive to negative lists, or backend DRY/antislop samplers.',
  },
  {
    value: 1,
    label: 'Light · Positive craft',
    shortLabel: 'Light',
    hint: 'No phrase blacklist (avoids the "pink elephant" effect on smaller/open models). Guides the narrator toward concrete, character-specific details and fresh rhythm.',
  },
  {
    value: 2,
    label: 'Balanced (default)',
    shortLabel: 'Balanced',
    hint: 'Positive craft plus a curated ban on the worst LLM habits ("not X, but Y", smirking, shivers down spine, moralizing endings, stock names). Cuts tokens in half vs Strict.',
  },
  {
    value: 3,
    label: 'Strict',
    shortLabel: 'Strict',
    hint: 'Full cliché, overused-word, filler-gesture, stock-name and pattern blacklist. Works best on large frontier models when you want maximum cliché suppression.',
  },
];

/**
 * Prose vocabulary & sentence-complexity slider options.
 * Every sample excerpt is a verbatim public-domain passage from Project Gutenberg (pre-1927 US publication).
 */
export const PROSE_OPTIONS: readonly ProseOption[] = [
  {
    value: 0,
    label: 'Easy & plain',
    shortLabel: 'Easy',
    hint: 'Everyday vocabulary and clear, short-to-medium sentences. Avoids rare words, archaic turns and dense idioms (works in English and other story languages).',
    prompt: 'Prose clarity: use simple, clear everyday language. Prefer common words, short to medium sentences and direct phrasing; avoid rare vocabulary, archaic terms, dense idioms and convoluted metaphors (apply the same plain clarity in the story\'s language).',
    sample: {
      excerpt: 'Today, however, they were not playing. Uncle Henry sat upon the doorstep and looked anxiously at the sky, which was even grayer than usual. Dorothy stood in the door with Toto in her arms, and looked at the sky too. Aunt Em was washing the dishes.',
      source: 'L. Frank Baum, The Wonderful Wizard of Oz (1900 · Public domain)',
    },
  },
  {
    value: 1,
    label: 'Direct & grounded',
    shortLabel: 'Direct',
    hint: 'Concrete, physical prose with crisp dialogue and minimal poetic ornament. Great counter to purple prose.',
    prompt: 'Prose clarity: direct, grounded prose. Favor concrete nouns, active verbs, physical action and crisp dialogue; keep imagery sparse and functional rather than poetic or ornamental.',
    sample: {
      excerpt: 'We had another bottle of wine and Georgette made a joke. She smiled and showed all her bad teeth, and we touched glasses. “You’re not a bad type,” she said. “It’s a shame you’re sick. We get on well. What’s the matter with you, anyway?”',
      source: 'Ernest Hemingway, The Sun Also Rises (1926 · Public domain)',
    },
  },
  {
    value: 2,
    label: 'Natural · Model default',
    shortLabel: 'Natural',
    hint: 'Lets the model and story premise choose vocabulary and sentence complexity naturally (0 extra tokens).',
    prompt: '',
    sample: {
      excerpt: 'Bill opened his mouth to speak, but changed his mind. Instead, he pointed towards the wall of darkness that pressed about them from every side. There was no suggestion of form in the utter blackness; only could be seen a pair of eyes gleaming like live coals. Henry indicated with his head a second pair, and a third. A circle of the gleaming eyes had drawn about their camp.',
      source: 'Jack London, White Fang (1906 · Public domain)',
    },
  },
  {
    value: 3,
    label: 'Literary & vivid',
    shortLabel: 'Literary',
    hint: 'Richer sensory texture, deliberate imagery and varied cadence while staying lucid and avoiding overwrought filler.',
    prompt: 'Prose clarity: rich, vivid literary prose. Use layered sensory detail, deliberate imagery and varied sentence cadence where scenes earn it, while staying lucid and avoiding overwrought purple prose.',
    sample: {
      excerpt: 'We walked through a high hallway into a bright rosy-coloured space, fragilely bound into the house by French windows at either end. The windows were ajar and gleaming white against the fresh grass outside that seemed to grow a little way into the house. A breeze blew through the room, blew curtains in at one end and out the other like pale flags, twisting them up toward the frosted wedding-cake of the ceiling, and then rippled over the wine-coloured rug, making a shadow on it as wind does on the sea.',
      source: 'F. Scott Fitzgerald, The Great Gatsby (1925 · Public domain)',
    },
  },
];

/**
 * Narrative flavor options layered independently of vocabulary simplicity.
 * Every sample excerpt is a verbatim public-domain passage from Project Gutenberg (pre-1927 US publication).
 */
export const FLAVOR_OPTIONS: readonly FlavorOption[] = [
  {
    value: 'neutral',
    label: 'Story-led',
    hint: 'Neutral default: lets the story premise and scene set the register without forcing a house style (0 extra tokens).',
    prompt: '',
    sample: {
      excerpt: 'I remember him as if it were yesterday, as he came plodding to the inn door, his sea-chest following behind him in a hand-barrow—a tall, strong, heavy, nut-brown man, his tarry pigtail falling over the shoulder of his soiled blue coat, his hands ragged and scarred, with black, broken nails, and the sabre cut across one cheek, a dirty, livid white.',
      source: 'Robert Louis Stevenson, Treasure Island (1883 · Public domain)',
    },
  },
  {
    value: 'expressive',
    label: 'Expressive / Light Novel',
    hint: 'Lively banter, sharp comic timing, vivid character reactions and bold dramatic highs when stakes peak.',
    prompt: 'Narrative flavor: expressive light-novel and anime energy—lively banter, sharp comic timing, visible emotional beats and bold dramatic peaks whenever the premise or scene invites them.',
    sample: {
      excerpt: 'I looked at Jeeves sharply. This sort of thing wasn’t like him. It was as if he were deliberately trying to give me the pip. Then I understood. The man was really upset about that tie. He was trying to get his own back.',
      source: 'P. G. Wodehouse, My Man Jeeves (1919 · Public domain)',
    },
  },
  {
    value: 'cinematic',
    label: 'Cinematic & punchy',
    hint: 'Sharp visual framing, kinetic movement and taut scene cuts that keep momentum high.',
    prompt: 'Narrative flavor: cinematic and kinetic—cut cleanly between sharp visual beats, physical momentum and taut dialogue, keeping scenes moving with visual clarity.',
    sample: {
      excerpt: 'Forthwith flashes of actual flame, a bright glare leaping from one to another, sprang from the scattered group of men. It was as if some invisible jet impinged upon them and flashed into white flame. It was as if each man were suddenly and momentarily turned to fire.',
      source: 'H. G. Wells, The War of the Worlds (1898 · Public domain)',
    },
  },
  {
    value: 'gritty',
    label: 'Gritty & restrained',
    hint: 'Unsentimental realism, emotional restraint and hard, unvarnished consequences.',
    prompt: 'Narrative flavor: grounded, unsentimental and emotionally restrained—characters guard their feelings, keep reactions understated, and face hard, unvarnished consequences.',
    sample: {
      excerpt: 'None of them knew the colour of the sky. Their eyes glanced level, and were fastened upon the waves that swept toward them. These waves were of the hue of slate, save for the tops, which were of foaming white, and all of the men knew the colours of the sea. The horizon narrowed and widened, and dipped and rose, and at all times its edge was jagged with waves that seemed thrust up in points like rocks.',
      source: 'Stephen Crane, The Open Boat (1897 · Public domain)',
    },
  },
];

export const FRAMING_VALUES: readonly NarrativeFraming[] = FRAMING_OPTIONS.map((o) => o.value);
export const FLAVOR_VALUES: readonly NarrativeFlavor[] = FLAVOR_OPTIONS.map((o) => o.value);

export interface FrictionOption {
  value: WorldFriction;
  label: string;
  shortLabel: string;
  hint: string;
  prompt: string;
}

export interface TonalStabilityOption {
  value: TonalStability;
  label: string;
  hint: string;
  prompt: string;
}

export const FRICTION_OPTIONS: readonly FrictionOption[] = [
  {
    value: 0,
    label: 'Forgiving',
    shortLabel: 'Forgiving',
    hint: 'Easier wins, warmer allies and recoverable setbacks—ideal for relaxed or cozy adventures.',
    prompt: 'World friction: forgiving. Give the protagonist breathing room, cooperative allies, fair luck on reasonable plans and recoverable setbacks. The world stays independent and consistent; its costs are lighter, not absent.',
  },
  {
    value: 1,
    label: 'Balanced (default)',
    shortLabel: 'Balanced',
    hint: 'Standard realistic stakes and independent NPCs without extra rules (0 extra tokens).',
    prompt: '',
  },
  {
    value: 2,
    label: 'High friction',
    shortLabel: 'High',
    hint: 'Cuts positivity bias: NPCs are guarded, slow to trust or impress, stop therapizing and say no when it fits.',
    prompt: 'World friction: high. Characters are guarded, slow to trust or impress, stop offering therapy-speak, push back when crossed and expect real leverage or reciprocity; let characters simply say no when it fits.',
  },
  {
    value: 3,
    label: 'Harsh & unforgiving',
    shortLabel: 'Harsh',
    hint: 'Failures close doors, debts and broken trust stick, injuries hinder action and relief must be earned.',
    prompt: 'World friction: harsh and unforgiving. People guard their own interests, failures carry lasting cost and close doors, favors become debts, broken trust and injuries stick, and relief must be earned.',
  },
];

export const TONAL_STABILITY_OPTIONS: readonly TonalStabilityOption[] = [
  {
    value: 'adaptive',
    label: 'Adaptive (default)',
    hint: 'Lets the tone shift naturally with each scene’s events (0 extra tokens).',
    prompt: '',
  },
  {
    value: 'lighthearted',
    label: 'Lighthearted · Anti-melodrama',
    hint: 'Prevents cozy, playful or slice-of-life stories from drifting into forced angst, trauma-dumping or grimdark twists.',
    prompt: 'Tonal stability: keep the story buoyant, grounded and enjoyable—allow quiet, mundane or comedic beats without forcing dark twists, trauma-dumping or melodrama.',
  },
  {
    value: 'steady',
    label: 'Steady tension',
    hint: 'Holds a consistent dramatic atmosphere without abrupt quippy relief or tonal whiplash.',
    prompt: 'Tonal stability: hold a taut, consistent dramatic atmosphere—avoid abrupt comedic relief or sudden tonal whiplash, and let quiet beats carry real weight.',
  },
];

export const EARNED_ROMANCE_PROMPT =
  'Intimacy pacing: romance and attraction are earned gradually, never automatic; do not have characters flirt with or throw themselves at the protagonist unprompted. Keep everyday scenes grounded and shift into explicit erotic prose only once an intimate scene actually begins.';

export const PROFILES_AS_FLOOR_PROMPT =
  'Character depth: treat character profiles as a starting floor, not a ceiling—let characters surprise, develop specific habits, remember small things and grow beyond their summary without contradicting established facts.';

export const CONCISE_REASONING_PROMPT =
  'Reasoning discipline: keep internal reasoning brief and bulleted (stakes, NPC intent, knowledge limits, turn handoff); never draft, rehearse or rewrite prose inside reasoning.';

export const MINIMAL_REMINDER_PROMPT = '{{paragraphRange}} short prose paragraphs max.';

export const TONAL_STABILITY_VALUES: readonly TonalStability[] = TONAL_STABILITY_OPTIONS.map((o) => o.value);

export const STYLE_PROMPT_KEYS: readonly StylePromptKey[] = [
  'framing:fiction', 'framing:simulation', 'framing:novel', 'framing:roleplay', 'framing:unframed',
  'antiSlop:0', 'antiSlop:1', 'antiSlop:2', 'antiSlop:3',
  'prose:0', 'prose:1', 'prose:2', 'prose:3',
  'flavor:neutral', 'flavor:expressive', 'flavor:cinematic', 'flavor:gritty',
  'friction:0', 'friction:1', 'friction:2', 'friction:3',
  'tonal:adaptive', 'tonal:lighthearted', 'tonal:steady',
  'earnedRomance', 'profilesAsFloor', 'conciseReasoning', 'minimalReminder', 'compactCore',
];
const STYLE_PROMPT_KEY_SET = new Set<string>(STYLE_PROMPT_KEYS);
export const MAX_STYLE_PROMPT_CHARS = 4000;

/** Built-in default prompt text injected for a given Play style option key. */
export function defaultStylePrompt(key: StylePromptKey): string {
  if (key.startsWith('framing:')) return framingOption(key.slice(8) as NarrativeFraming).prompt;
  if (key.startsWith('antiSlop:')) return ANTI_SLOP_PROMPTS[Number(key.slice(9)) as AntiSlopLevel] ?? '';
  if (key.startsWith('prose:')) return proseOption(Number(key.slice(6)) as ProseClarity).prompt;
  if (key.startsWith('flavor:')) return flavorOption(key.slice(7) as NarrativeFlavor).prompt;
  if (key.startsWith('friction:')) return frictionOption(Number(key.slice(9)) as WorldFriction).prompt;
  if (key.startsWith('tonal:')) return tonalStabilityOption(key.slice(6) as TonalStability).prompt;
  switch (key) {
    case 'earnedRomance': return EARNED_ROMANCE_PROMPT;
    case 'profilesAsFloor': return PROFILES_AS_FLOOR_PROMPT;
    case 'conciseReasoning': return CONCISE_REASONING_PROMPT;
    case 'minimalReminder': return MINIMAL_REMINDER_PROMPT;
    case 'compactCore': return COMPACT_SYSTEM_PROMPT;
    default: return '';
  }
}

/** Effective prompt text for a Play style option key: user override when present, otherwise built-in default. */
export function resolveStylePrompt(play: Pick<PlaySettings, 'stylePrompts'> | undefined, key: StylePromptKey): string {
  const custom = play?.stylePrompts?.[key];
  return typeof custom === 'string' ? custom : defaultStylePrompt(key);
}

export function isStylePromptEdited(play: Pick<PlaySettings, 'stylePrompts'> | undefined, key: StylePromptKey): boolean {
  const custom = play?.stylePrompts?.[key];
  return typeof custom === 'string' && custom !== defaultStylePrompt(key);
}

/** Sanitizes a saved/imported `stylePrompts` override map, keeping only allowed keys whose value differs from default. */
export function parseStylePrompts(v: unknown): StylePromptOverrides | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: StylePromptOverrides = {};
  let count = 0;
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!STYLE_PROMPT_KEY_SET.has(k) || typeof raw !== 'string') continue;
    const key = k as StylePromptKey;
    const text = raw.slice(0, MAX_STYLE_PROMPT_CHARS);
    if (text === defaultStylePrompt(key)) continue;
    out[key] = text;
    count++;
  }
  return count ? out : undefined;
}

/** Returns an updated `stylePrompts` map after editing `key` (or `undefined` when all overrides match defaults). */
export function withStylePromptOverride(
  current: StylePromptOverrides | undefined,
  key: StylePromptKey,
  nextText: string,
): StylePromptOverrides | undefined {
  const next: StylePromptOverrides = { ...(current ?? {}) };
  const clamped = nextText.slice(0, MAX_STYLE_PROMPT_CHARS);
  if (clamped === defaultStylePrompt(key)) delete next[key];
  else next[key] = clamped;
  return Object.keys(next).length ? next : undefined;
}

export function parseFraming(v: unknown): NarrativeFraming | undefined {
  return typeof v === 'string' && (FRAMING_VALUES as readonly string[]).includes(v) ? (v as NarrativeFraming) : undefined;
}
export function parseAntiSlop(v: unknown): AntiSlopLevel | undefined {
  return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined;
}
export function parseProse(v: unknown): ProseClarity | undefined {
  return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined;
}
export function parseFlavor(v: unknown): NarrativeFlavor | undefined {
  return typeof v === 'string' && (FLAVOR_VALUES as readonly string[]).includes(v) ? (v as NarrativeFlavor) : undefined;
}
export function parseFriction(v: unknown): WorldFriction | undefined {
  return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined;
}
export function parseTonalStability(v: unknown): TonalStability | undefined {
  return typeof v === 'string' && (TONAL_STABILITY_VALUES as readonly string[]).includes(v) ? (v as TonalStability) : undefined;
}
export function parseNotesMode(v: unknown): NotesMode | undefined {
  return v === 'after' || v === 'plan' ? v : undefined;
}
/** Parses an optional probability sampler string ("0.9", "0.05") within [min, 1]; returns '' when blank/invalid. */
export function cleanUnitSampler(v: unknown, min = 0): string {
  if (typeof v !== 'string') return '';
  const t = v.trim();
  if (!t) return '';
  const n = Number(t);
  if (!Number.isFinite(n) || n < min || n > 1) return '';
  return String(Math.round(n * 1000) / 1000);
}

export const effectiveFraming = (play?: Pick<PlaySettings, 'framing'>): NarrativeFraming => play?.framing ?? DEFAULT_FRAMING;
export const effectiveAntiSlop = (play?: Pick<PlaySettings, 'antiSlop'>): AntiSlopLevel => play?.antiSlop ?? DEFAULT_ANTI_SLOP;
export const effectiveProse = (play?: Pick<PlaySettings, 'prose'>): ProseClarity => play?.prose ?? DEFAULT_PROSE;
export const effectiveFlavor = (play?: Pick<PlaySettings, 'flavor'>): NarrativeFlavor => play?.flavor ?? DEFAULT_FLAVOR;
export const effectiveFriction = (play?: Pick<PlaySettings, 'friction'>): WorldFriction => play?.friction ?? DEFAULT_FRICTION;
export const effectiveTonalStability = (play?: Pick<PlaySettings, 'tonalStability'>): TonalStability => play?.tonalStability ?? DEFAULT_TONAL_STABILITY;

export const framingOption = (v?: NarrativeFraming): FramingOption =>
  FRAMING_OPTIONS.find((o) => o.value === (v ?? DEFAULT_FRAMING)) ?? FRAMING_OPTIONS[0]!;
export const antiSlopOption = (v?: AntiSlopLevel): AntiSlopOption =>
  ANTI_SLOP_OPTIONS[v ?? DEFAULT_ANTI_SLOP] ?? ANTI_SLOP_OPTIONS[DEFAULT_ANTI_SLOP]!;
export const proseOption = (v?: ProseClarity): ProseOption =>
  PROSE_OPTIONS[v ?? DEFAULT_PROSE] ?? PROSE_OPTIONS[DEFAULT_PROSE]!;
export const flavorOption = (v?: NarrativeFlavor): FlavorOption =>
  FLAVOR_OPTIONS.find((o) => o.value === (v ?? DEFAULT_FLAVOR)) ?? FLAVOR_OPTIONS[0]!;
export const frictionOption = (v?: WorldFriction): FrictionOption =>
  FRICTION_OPTIONS[v ?? DEFAULT_FRICTION] ?? FRICTION_OPTIONS[DEFAULT_FRICTION]!;
export const tonalStabilityOption = (v?: TonalStability): TonalStabilityOption =>
  TONAL_STABILITY_OPTIONS.find((o) => o.value === (v ?? DEFAULT_TONAL_STABILITY)) ?? TONAL_STABILITY_OPTIONS[0]!;
export const antiSlopPromptText = (level?: AntiSlopLevel): string => ANTI_SLOP_PROMPTS[level ?? DEFAULT_ANTI_SLOP];

/** Common ways people roleplay. Each is only a starting point: every field stays editable. */
export const PLAY_PRESETS: readonly PlayPreset[] = [
  {
    id: 'director',
    label: 'Director',
    summary: 'Say what your character does or what happens; the AI writes it as a full scene. Second person, present tense.',
    style: DEFAULT_PLAY_STYLE,
  },
  {
    id: 'roleplay',
    label: 'Classic roleplay',
    summary: 'You write your character’s part; the AI writes the world and everyone else and never retells or controls your character. Third person, past tense.',
    style: { perspective: 'third', tense: 'past', protagonistControl: 'own', responseLength: 'medium' },
  },
  {
    id: 'adventure',
    label: 'Text adventure',
    summary: 'Short commands like “open the door”; the AI writes only what you state and what happens next. Second person, present tense, short replies.',
    style: { perspective: 'second', tense: 'present', protagonistControl: 'player', responseLength: 'short' },
  },
  {
    id: 'novel',
    label: 'Co-written novel',
    summary: 'The AI also plays your character and makes their choices; you steer the plot and can step in at any time. Third person, past tense, long replies.',
    style: { perspective: 'third', tense: 'past', protagonistControl: 'free', responseLength: 'long' },
  },
  {
    id: 'first',
    label: 'First person',
    summary: 'The story is told through your character’s eyes (“I”). You direct; the AI writes the scene. Past tense.',
    style: { perspective: 'first', tense: 'past', protagonistControl: 'directed', responseLength: 'medium' },
  },
];

export const PERSPECTIVE_OPTIONS: readonly [PlayStyle['perspective'], string][] = [['first', '1st person (I)'], ['second', '2nd person (you)'], ['third', '3rd person (name)']];
export const TENSE_OPTIONS: readonly [PlayStyle['tense'], string][] = [['present', 'Present'], ['past', 'Past']];
export const LENGTH_OPTIONS: readonly [PlayStyle['responseLength'], string][] = [['auto', 'AI decides'], ['short', 'Short'], ['medium', 'Medium'], ['long', 'Long']];

/** Who writes the protagonist. The labels and hints are shown wherever the style can be changed. */
export const CONTROL_OPTIONS: readonly { value: PlayStyle['protagonistControl']; label: string; hint: string }[] = [
  { value: 'directed', label: 'You direct, the AI writes it', hint: 'Give ideas, actions or lines; the AI turns them into prose with natural detail, without adding major choices for your character.' },
  { value: 'own', label: 'You write your character', hint: 'Your message is your character’s part of the story, kept as you wrote it. The AI continues from it with the world and other characters, and never retells, controls or speaks for your character.' },
  { value: 'player', label: 'Only what you state', hint: 'The AI writes only the actions and lines you give your character and leaves every other choice, thought and reaction to you.' },
  { value: 'free', label: 'The AI plays your character too', hint: 'The AI acts, speaks and makes everyday choices for your character in keeping with who they are; the important decisions stay yours. Your messages steer the story.' },
];

/** Common story languages offered as suggestions; any other language can be typed. */
export const LANGUAGE_SUGGESTIONS = [
  'English', 'Spanish (Spain)', 'Spanish (Latin America)', 'Portuguese (Brazil)', 'Portuguese (Portugal)', 'French', 'German', 'Italian',
  'Dutch', 'Polish', 'Russian', 'Ukrainian', 'Turkish', 'Japanese', 'Korean', 'Chinese (Simplified)', 'Chinese (Traditional)', 'Indonesian', 'Vietnamese',
] as const;

const AUTHORING_LANGUAGES = new Map([
  ['English', 'English'], ['Español', 'Spanish'], ['日本語', 'Japanese'], ['Français', 'French'],
  ['Deutsch', 'German'], ['Português', 'Portuguese'], ['한국어', 'Korean'], ['中文', 'Chinese'],
]);

/** Keep the stored language, including custom names, while displaying the built-in choices in English. */
export function authoringLanguageOptions(current: string) {
  const selected = AUTHORING_LANGUAGES.get(current) ?? current;
  const labels = [...AUTHORING_LANGUAGES.values()];
  if (selected && !labels.includes(selected)) labels.push(selected);
  return labels.map((label) => ({ label, value: label === selected ? current : label }));
}

/** A language name as typed: one line, no control characters, at most 60 characters; empty means "the model decides". */
export function cleanLanguage(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}

export function styleOf(
  play: Pick<
    PlaySettings,
    | 'perspective'
    | 'protagonistControl'
    | 'responseLength'
    | 'tense'
    | 'language'
    | 'framing'
    | 'antiSlop'
    | 'prose'
    | 'flavor'
    | 'friction'
    | 'earnedRomance'
    | 'tonalStability'
    | 'profilesAsFloor'
    | 'conciseReasoning'
    | 'minimalReminder'
    | 'compactCore'
    | 'stylePrompts'
  >,
): PlayStyle {
  const language = cleanLanguage(play.language);
  const framing = parseFraming(play.framing);
  const antiSlop = parseAntiSlop(play.antiSlop);
  const prose = parseProse(play.prose);
  const flavor = parseFlavor(play.flavor);
  const friction = parseFriction(play.friction);
  const tonalStability = parseTonalStability(play.tonalStability);
  const stylePrompts = parseStylePrompts(play.stylePrompts);
  return {
    perspective: play.perspective,
    tense: play.tense ?? 'present',
    protagonistControl: play.protagonistControl,
    responseLength: play.responseLength,
    ...(language ? { language } : {}),
    ...(framing !== undefined ? { framing } : {}),
    ...(antiSlop !== undefined ? { antiSlop } : {}),
    ...(prose !== undefined ? { prose } : {}),
    ...(flavor !== undefined ? { flavor } : {}),
    ...(friction !== undefined ? { friction } : {}),
    ...(typeof play.earnedRomance === 'boolean' ? { earnedRomance: play.earnedRomance } : {}),
    ...(tonalStability !== undefined ? { tonalStability } : {}),
    ...(typeof play.profilesAsFloor === 'boolean' ? { profilesAsFloor: play.profilesAsFloor } : {}),
    ...(typeof play.conciseReasoning === 'boolean' ? { conciseReasoning: play.conciseReasoning } : {}),
    ...(typeof play.minimalReminder === 'boolean' ? { minimalReminder: play.minimalReminder } : {}),
    ...(typeof play.compactCore === 'boolean' ? { compactCore: play.compactCore } : {}),
    ...(stylePrompts ? { stylePrompts } : {}),
  };
}

const same = (a: PlayStyle, b: PlayStyle) =>
  a.perspective === b.perspective && a.tense === b.tense && a.protagonistControl === b.protagonistControl && a.responseLength === b.responseLength;

/** The preset matching every field, or undefined for a custom combination. */
export function presetOf(style: PlayStyle): PlayPreset | undefined {
  return PLAY_PRESETS.find((p) => same(p.style, style));
}

export function parsePlayStyle(v: unknown, fallback: PlayStyle = DEFAULT_PLAY_STYLE): PlayStyle {
  const r = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const pick = <T extends string>(value: unknown, allowed: readonly T[], d: T): T => (allowed.includes(value as T) ? (value as T) : d);
  const language = r.language !== undefined ? cleanLanguage(r.language) : fallback.language;
  const framing = r.framing !== undefined ? parseFraming(r.framing) : fallback.framing;
  const antiSlop = r.antiSlop !== undefined ? parseAntiSlop(r.antiSlop) : fallback.antiSlop;
  const prose = r.prose !== undefined ? parseProse(r.prose) : fallback.prose;
  const flavor = r.flavor !== undefined ? parseFlavor(r.flavor) : fallback.flavor;
  const friction = r.friction !== undefined ? parseFriction(r.friction) : fallback.friction;
  const tonalStability = r.tonalStability !== undefined ? parseTonalStability(r.tonalStability) : fallback.tonalStability;
  const bool = (key: 'earnedRomance' | 'profilesAsFloor' | 'conciseReasoning' | 'minimalReminder' | 'compactCore') =>
    typeof r[key] === 'boolean' ? (r[key] as boolean) : fallback[key];
  const earnedRomance = bool('earnedRomance');
  const profilesAsFloor = bool('profilesAsFloor');
  const conciseReasoning = bool('conciseReasoning');
  const minimalReminder = bool('minimalReminder');
  const compactCore = bool('compactCore');
  const stylePrompts = r.stylePrompts !== undefined ? parseStylePrompts(r.stylePrompts) : parseStylePrompts(fallback.stylePrompts);
  return {
    perspective: pick(r.perspective, ['first', 'second', 'third'], fallback.perspective),
    tense: pick(r.tense, ['present', 'past'], fallback.tense),
    protagonistControl: pick(r.protagonistControl, ['directed', 'free', 'player', 'own'], fallback.protagonistControl),
    responseLength: parseResponseLength(r.responseLength) ?? fallback.responseLength,
    ...(language ? { language } : {}),
    ...(framing !== undefined ? { framing } : {}),
    ...(antiSlop !== undefined ? { antiSlop } : {}),
    ...(prose !== undefined ? { prose } : {}),
    ...(flavor !== undefined ? { flavor } : {}),
    ...(friction !== undefined ? { friction } : {}),
    ...(earnedRomance !== undefined ? { earnedRomance } : {}),
    ...(tonalStability !== undefined ? { tonalStability } : {}),
    ...(profilesAsFloor !== undefined ? { profilesAsFloor } : {}),
    ...(conciseReasoning !== undefined ? { conciseReasoning } : {}),
    ...(minimalReminder !== undefined ? { minimalReminder } : {}),
    ...(compactCore !== undefined ? { compactCore } : {}),
    ...(stylePrompts ? { stylePrompts } : {}),
  };
}

/** Composer hint that matches who writes the protagonist. */
export function composerPlaceholder(control: PlayStyle['protagonistControl']): string {
  switch (control) {
    case 'own': return 'Write your character’s part…';
    case 'player': return 'What does your character do or say?';
    case 'free': return 'Steer the story, or press Continue…';
    default: return 'What do you do? [Direct the scene…]';
  }
}

/** Hint under "Begin the story" in a story with no turns yet. */
export function emptyStoryHint(control: PlayStyle['protagonistControl']): string {
  switch (control) {
    case 'own': return 'Or write your character’s first post below. The narrator continues the story from it.';
    case 'player': return 'Or write what your character does below. The narrator describes what happens.';
    case 'free': return 'Or write a direction below. The narrator plays your character too.';
    default: return 'Or write what you do below. The narrator brings your actions to life.';
  }
}
