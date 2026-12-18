import type { PlaySettings, PlayStyle } from './types.ts';
import { parseResponseLength } from './defaults.ts';

/** How the user likes to roleplay: viewpoint, tense, who plays the protagonist, and reply length. */
export const DEFAULT_PLAY_STYLE: PlayStyle = { perspective: 'second', tense: 'present', protagonistControl: 'directed', responseLength: 'medium' };

export interface PlayPreset {
  id: string;
  label: string;
  summary: string;
  style: PlayStyle;
}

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

export function styleOf(play: Pick<PlaySettings, 'perspective' | 'protagonistControl' | 'responseLength' | 'tense' | 'language'>): PlayStyle {
  const language = cleanLanguage(play.language);
  return { perspective: play.perspective, tense: play.tense ?? 'present', protagonistControl: play.protagonistControl, responseLength: play.responseLength, ...(language ? { language } : {}) };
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
  return {
    perspective: pick(r.perspective, ['first', 'second', 'third'], fallback.perspective),
    tense: pick(r.tense, ['present', 'past'], fallback.tense),
    protagonistControl: pick(r.protagonistControl, ['directed', 'free', 'player', 'own'], fallback.protagonistControl),
    responseLength: parseResponseLength(r.responseLength) ?? fallback.responseLength,
    ...((r.language !== undefined ? cleanLanguage(r.language) : fallback.language) ? { language: r.language !== undefined ? cleanLanguage(r.language) : fallback.language } : {}),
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
